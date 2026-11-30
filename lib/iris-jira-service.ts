/**
 * IRIS Jira Integration — servicio de la Fase 1 (solo lectura).
 *
 * Toda la lógica de permisos, vinculación por organización, auditoría,
 * caché y control de secretos vive aquí, con dependencias inyectadas
 * (fetch, auditoría, caché). La ruta /api/iris-jira solo conecta las
 * implementaciones reales; los tests usan dobles en memoria.
 */

import {
  JIRA_PHASE,
  JIRA_CACHE_VERSION,
  JiraRequestError,
  assertNoJiraSecrets,
  buildJiraCoreBrief,
  decideJiraPermission,
  jiraErrorMessage,
  jiraSecretValues,
  parseJiraCache,
  publicJiraConnection,
  isJiraWriteAction,
  isOrgRole,
  readJiraConfig,
  redactJiraSecrets,
  summarizeJira,
  type JiraCache,
  type JiraConfigResult,
  type JiraEnv,
} from "./iris-jira-core.ts";
import { createJiraReadClient, fetchAllowedIssues, type JiraFetch } from "./iris-jira-client.ts";
import { canAdminOrg } from "./iris-tenant-core.ts";

export type JiraAuditOutcome = "SUCCESS" | "DENIED";

export type JiraAuditFn = (
  actorEmail: string,
  action: string,
  resource: string,
  outcome: JiraAuditOutcome,
  metadata: Record<string, unknown>,
  organizationId: string,
) => Promise<void>;

export type JiraCacheStore = {
  load(organizationId: string): Promise<{ value: string; updatedAt: string | null }>;
  save(organizationId: string, value: string, expectedUpdatedAt: string | null, actorEmail: string): Promise<{ ok: boolean }>;
};

export type JiraServiceDeps = {
  env: JiraEnv;
  fetchImpl: JiraFetch;
  audit: JiraAuditFn;
  cache: JiraCacheStore;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
};

export type JiraActor = {
  email: string;
  organizationId: string;
  role: string;
  organizationStatus?: string;
};

export type JiraServiceResult = { httpStatus: number; body: Record<string, unknown> };

const RESOURCE = "jira_integration";

function secretsFor(result: JiraConfigResult) {
  return result.status === "ready" ? jiraSecretValues(result.config) : [];
}

/**
 * Envoltorio de auditoría: redacta y verifica los metadatos antes de
 * escribirlos. Si aun así detecta material secreto, registra solo el motivo.
 */
function safeAudit(deps: JiraServiceDeps, secrets: string[]) {
  return async (actor: JiraActor, action: string, outcome: JiraAuditOutcome, metadata: Record<string, unknown>) => {
    let clean: Record<string, unknown>;
    try {
      clean = JSON.parse(redactJiraSecrets(JSON.stringify({ phase: JIRA_PHASE, ...metadata }), secrets)) as Record<string, unknown>;
      assertNoJiraSecrets(clean, secrets, "audit");
    } catch {
      clean = { phase: JIRA_PHASE, metadataRedacted: true };
    }
    await deps.audit(actor.email, action, RESOURCE, outcome, clean, actor.organizationId);
  };
}

/** Última barrera antes de responder: nunca sale un secreto al cliente. */
function finalize(result: JiraServiceResult, secrets: string[]): JiraServiceResult {
  try {
    assertNoJiraSecrets(result.body, secrets, "response");
    return result;
  } catch {
    return { httpStatus: 500, body: { status: "error", error: "Respuesta retenida por seguridad." } };
  }
}

function permissionsFor(role: string) {
  return {
    canRead: decideJiraPermission(role, "read").allowed,
    canSync: decideJiraPermission(role, "sync").allowed,
    canPropose: false,
    canApproveWrites: false,
    canWrite: false,
  };
}

function canSeeConfigDetails(role: string) {
  return isOrgRole(role) && canAdminOrg(role);
}

function dashboardBody(input: {
  config: Extract<JiraConfigResult, { status: "ready" }>;
  actor: JiraActor;
  cache: JiraCache | null;
  now: Date;
  language: "es" | "en";
}) {
  const dashboard = summarizeJira(input.cache?.issues || [], {
    now: input.now,
    syncedAt: input.cache?.syncedAt || null,
    projectKeys: input.config.config.projectKeys,
    truncated: input.cache?.truncated,
    timeZone: input.config.config.timeZone,
  });
  return {
    status: "ready",
    phase: JIRA_PHASE,
    readOnly: true,
    writeEnabled: false,
    connection: publicJiraConnection(input.config, { linkedToThisOrg: true, canSeeConfigDetails: canSeeConfigDetails(input.actor.role) }),
    permissions: permissionsFor(input.actor.role),
    dashboard,
    coreBrief: buildJiraCoreBrief(dashboard, input.language),
  };
}

/** Respuesta mínima para una organización no vinculada: ningún dato de la configuración. */
function notLinkedBody(language: "es" | "en") {
  return {
    status: "not_linked",
    phase: JIRA_PHASE,
    readOnly: true,
    writeEnabled: false,
    message: language === "es"
      ? "Jira no está vinculado a esta organización de IRIS."
      : "Jira is not linked to this IRIS organization.",
  };
}

function pendingBody(config: Extract<JiraConfigResult, { status: "pending" }>, actor: JiraActor, language: "es" | "en") {
  return {
    status: "pending",
    phase: JIRA_PHASE,
    readOnly: true,
    writeEnabled: false,
    // Detalles (nombres de variables) solo para OWNER/ADMIN de la organización
    // a la que apunta JIRA_ORG_ID; si no hay vinculación, nadie los ve en la UI.
    connection: publicJiraConnection(config, {
      linkedToThisOrg: false,
      canSeeConfigDetails: canSeeConfigDetails(actor.role) && Boolean(config.organizationId) && config.organizationId === actor.organizationId,
    }),
    permissions: { ...permissionsFor(actor.role), canSync: false },
    message: language === "es"
      ? "Conexión con Jira pendiente: faltan o no son válidas algunas variables del backend. No se asume ningún valor."
      : "Jira connection pending: some backend variables are missing or invalid. No value is assumed.",
  };
}

/**
 * Estado de vinculación para este actor. Si JIRA_ORG_ID es válido y apunta a
 * otra organización, el actor está "no vinculado" aunque falten otras variables.
 */
function linkState(config: JiraConfigResult, actor: JiraActor): "ready" | "pending" | "not_linked" {
  if (config.status === "ready") return config.config.organizationId === actor.organizationId ? "ready" : "not_linked";
  // Sin JIRA_ORG_ID válido no hay organización vinculada: nadie ve "pendiente".
  if (!config.organizationId || config.organizationId !== actor.organizationId) return "not_linked";
  return "pending";
}

/** GET: panel Project Management y resumen para IRIS Core. */
export async function getJiraDashboardView(deps: JiraServiceDeps, actor: JiraActor, language: "es" | "en" = "es"): Promise<JiraServiceResult> {
  const config = readJiraConfig(deps.env);
  const secrets = secretsFor(config);
  const audit = safeAudit(deps, secrets);
  const now = deps.now ? deps.now() : new Date();

  const read = decideJiraPermission(actor.role, "read");
  if (!read.allowed) {
    await audit(actor, "JIRA_DASHBOARD_VIEWED", "DENIED", { reason: read.reason });
    return finalize({ httpStatus: 403, body: { status: "denied", error: "Sin permiso para ver proyectos." } }, secrets);
  }
  const state = linkState(config, actor);
  if (state === "not_linked") {
    await audit(actor, "JIRA_DASHBOARD_VIEWED", "DENIED", { reason: "org_not_linked" });
    return finalize({ httpStatus: 200, body: notLinkedBody(language) }, secrets);
  }
  if (config.status === "pending") {
    await audit(actor, "JIRA_DASHBOARD_VIEWED", "SUCCESS", { status: "pending", missing: config.missing, invalid: config.invalid });
    return finalize({ httpStatus: 200, body: pendingBody(config, actor, language) }, secrets);
  }

  const stored = await deps.cache.load(actor.organizationId);
  const cache = parseJiraCache(stored.value, actor.organizationId, config.config.projectKeys, config.config.siteUrl);
  await audit(actor, "JIRA_DASHBOARD_VIEWED", "SUCCESS", { issues: cache?.issues.length || 0, syncedAt: cache?.syncedAt || null });
  return finalize({ httpStatus: 200, body: dashboardBody({ config, actor, cache, now, language }) }, secrets);
}

/** POST action=sync: refresca la caché leyendo de Jira. Nunca escribe en Jira. */
export async function syncJiraForOrg(deps: JiraServiceDeps, actor: JiraActor, language: "es" | "en" = "es"): Promise<JiraServiceResult> {
  const config = readJiraConfig(deps.env);
  const secrets = secretsFor(config);
  const audit = safeAudit(deps, secrets);
  const now = deps.now ? deps.now() : new Date();
  const es = language === "es";

  const permission = decideJiraPermission(actor.role, "sync");
  if (!permission.allowed) {
    await audit(actor, "JIRA_SYNC", "DENIED", { reason: permission.reason });
    return finalize({ httpStatus: 403, body: { status: "denied", error: es ? "Tu rol no puede sincronizar Jira." : "Your role cannot sync Jira." } }, secrets);
  }
  if (actor.organizationStatus && actor.organizationStatus !== "ACTIVE") {
    await audit(actor, "JIRA_SYNC", "DENIED", { reason: "org_suspended" });
    return finalize({ httpStatus: 403, body: { status: "denied", error: es ? "La organización está suspendida." : "Organization is suspended." } }, secrets);
  }
  const state = linkState(config, actor);
  if (state === "not_linked") {
    await audit(actor, "JIRA_SYNC", "DENIED", { reason: "org_not_linked" });
    return finalize({ httpStatus: 403, body: notLinkedBody(language) }, secrets);
  }
  if (config.status === "pending") {
    await audit(actor, "JIRA_SYNC", "DENIED", { reason: "config_pending", missing: config.missing, invalid: config.invalid });
    return finalize({ httpStatus: 409, body: pendingBody(config, actor, language) }, secrets);
  }

  // Versión de la caché ANTES de descargar: si otra sincronización guarda
  // entretanto, el guardado de esta falla por CAS y no pisa datos más nuevos.
  const before = await deps.cache.load(actor.organizationId);

  const client = createJiraReadClient({ config: config.config, fetchImpl: deps.fetchImpl, sleep: deps.sleep });
  let fetched;
  try {
    fetched = await fetchAllowedIssues(client, config.config, { secrets });
  } catch (error) {
    const code = error instanceof JiraRequestError ? error.code : "upstream_error";
    const status = error instanceof JiraRequestError ? error.status : 0;
    await audit(actor, "JIRA_SYNC", "DENIED", { reason: code, upstreamStatus: status });
    return finalize({
      httpStatus: code === "rate_limited" ? 429 : 502,
      body: { status: "error", code, error: jiraErrorMessage(code, language) },
    }, secrets);
  }

  const cache: JiraCache = {
    version: JIRA_CACHE_VERSION,
    organizationId: actor.organizationId,
    syncedAt: now.toISOString(),
    syncedBy: actor.email,
    projectKeys: [...config.config.projectKeys],
    truncated: fetched.truncated,
    issues: fetched.issues,
  };
  const serialized = JSON.stringify(cache);
  try {
    // Se comprueba lo que viene de Jira (incidencias). syncedBy es el propio
    // usuario de IRIS: puede coincidir con el correo de la cuenta de servicio
    // y no es un dato filtrado desde Jira.
    assertNoJiraSecrets(JSON.stringify(cache.issues), secrets, "cache");
  } catch {
    // Última barrera: nunca se guarda una caché con material secreto. Se
    // audita y se responde de forma controlada (sin 500 genérico).
    await audit(actor, "JIRA_SYNC", "DENIED", { reason: "cache_secret_guard", issues: fetched.issues.length });
    return finalize({
      httpStatus: 422,
      body: { status: "error", code: "cache_secret_guard", error: es ? "IRIS retuvo la sincronización porque detectó material sensible en los datos de Jira." : "IRIS held the sync because it detected sensitive material in Jira data." },
    }, secrets);
  }

  let expected = before.updatedAt;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const saved = await deps.cache.save(actor.organizationId, serialized, expected, actor.email);
    if (saved.ok) {
      await audit(actor, "JIRA_SYNC", "SUCCESS", {
        issues: fetched.issues.length,
        projects: config.config.projectKeys.length,
        pages: fetched.pages,
        skippedOutsideAllowlist: fetched.skipped,
        guardianHeld: fetched.guardianHeld,
        truncated: fetched.truncated,
      });
      return finalize({ httpStatus: 200, body: dashboardBody({ config, actor, cache, now, language }) }, secrets);
    }
    // Conflicto: otra sincronización guardó entretanto. Se conserva la más reciente.
    const current = await deps.cache.load(actor.organizationId);
    const stored = parseJiraCache(current.value, actor.organizationId, config.config.projectKeys, config.config.siteUrl);
    if (stored && stored.syncedAt >= cache.syncedAt) {
      await audit(actor, "JIRA_SYNC", "DENIED", { reason: "cache_conflict", kept: "newer_stored" });
      return finalize({ httpStatus: 200, body: { ...dashboardBody({ config, actor, cache: stored, now, language }), keptNewerSync: true } }, secrets);
    }
    expected = current.updatedAt;
  }
  await audit(actor, "JIRA_SYNC", "DENIED", { reason: "cache_conflict" });
  return finalize({ httpStatus: 409, body: { status: "error", error: es ? "Otra sincronización estaba en curso. Inténtalo de nuevo." : "Another sync was running. Try again." } }, secrets);
}

/** Cualquier intento de escritura en la Fase 1: se deniega y se audita. */
export async function denyJiraWrite(deps: JiraServiceDeps, actor: JiraActor, requestedAction: string, language: "es" | "en" = "es"): Promise<JiraServiceResult> {
  const config = readJiraConfig(deps.env);
  const secrets = secretsFor(config);
  const audit = safeAudit(deps, secrets);
  const decision = decideJiraPermission(actor.role, "write");
  await audit(actor, "JIRA_WRITE_DENIED", "DENIED", {
    requestedAction: String(requestedAction || "").slice(0, 40),
    reason: decision.allowed ? "write_disabled_phase1" : decision.reason,
  });
  return finalize({
    httpStatus: 403,
    body: {
      status: "denied",
      writeEnabled: false,
      error: language === "es"
        ? "La integración con Jira es de solo lectura en la Fase 1. No se crean, editan, eliminan ni mueven incidencias."
        : "The Jira integration is read-only in Phase 1. Issues are never created, edited, deleted, or transitioned.",
    },
  }, secrets);
}

export type JiraRateLimitFn = (key: string, limit: number, windowMs: number) => Promise<boolean>;

/**
 * Lógica del POST /api/iris-jira, sin dependencias de Workers, para poder
 * probar su comportamiento. Orden: validar cuerpo → escritura (limitada por
 * usuario, denegada y auditada) → sync (permiso ANTES del límite de la
 * organización, para que un rol sin permiso no agote el de los demás).
 */
export async function handleJiraPostAction(
  deps: JiraServiceDeps,
  actor: JiraActor,
  raw: unknown,
  rateLimit: JiraRateLimitFn,
): Promise<JiraServiceResult & { headers?: Record<string, string> }> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { httpStatus: 400, body: { error: "Solicitud inválida." } };
  }
  const body = raw as { action?: unknown; language?: unknown };
  const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";
  const language: "es" | "en" = body.language === "en" ? "en" : "es";

  // Toda acción distinta de "sync" se trata como escritura denegada y auditada
  // (también las que no están en la lista: move, bulk_delete, set_status…).
  if (action && action !== "sync") {
    if (!(await rateLimit(`iris-jira:write-denied:${actor.email}`, 10, 60 * 1000))) {
      if (await rateLimit(`iris-jira:write-denied-audit:${actor.email}`, 1, 60 * 1000)) {
        await deps.audit(actor.email, "JIRA_WRITE_DENIED", RESOURCE, "DENIED", { phase: JIRA_PHASE, reason: "rate_limited" }, actor.organizationId);
      }
      return { httpStatus: 429, body: { error: "Demasiadas solicitudes. Espera un minuto.", writeEnabled: false }, headers: { "Retry-After": "60" } };
    }
    return denyJiraWrite(deps, actor, isJiraWriteAction(action) ? action : `unknown:${action}`, language);
  }
  if (action !== "sync") return { httpStatus: 400, body: { error: "Acción no soportada." } };

  if (decideJiraPermission(actor.role, "sync").allowed) {
    if (!(await rateLimit(`iris-jira:sync:${actor.organizationId}`, 6, 60 * 1000))) {
      await deps.audit(actor.email, "JIRA_SYNC", RESOURCE, "DENIED", { phase: JIRA_PHASE, reason: "rate_limited" }, actor.organizationId);
      return { httpStatus: 429, body: { error: "Demasiadas sincronizaciones. Espera un minuto." }, headers: { "Retry-After": "60" } };
    }
  }
  return syncJiraForOrg(deps, actor, language);
}
