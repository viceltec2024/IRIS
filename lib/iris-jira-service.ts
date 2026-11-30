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
  readJiraConfig,
  redactJiraSecrets,
  summarizeJira,
  type JiraCache,
  type JiraConfigResult,
  type JiraEnv,
} from "./iris-jira-core.ts";
import { createJiraReadClient, fetchAllowedIssues, type JiraFetch } from "./iris-jira-client.ts";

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

function dashboardBody(input: {
  config: JiraConfigResult;
  actor: JiraActor;
  cache: JiraCache | null;
  now: Date;
  language: "es" | "en";
}) {
  const projectKeys = input.config.status === "ready" ? input.config.config.projectKeys : [];
  const dashboard = summarizeJira(input.cache?.issues || [], {
    now: input.now,
    syncedAt: input.cache?.syncedAt || null,
    projectKeys,
    truncated: input.cache?.truncated,
  });
  return {
    status: "ready",
    phase: JIRA_PHASE,
    readOnly: true,
    writeEnabled: false,
    connection: publicJiraConnection(input.config, true),
    permissions: permissionsFor(input.actor.role),
    dashboard,
    coreBrief: buildJiraCoreBrief(dashboard, input.language),
  };
}

function notReadyBody(config: JiraConfigResult, actor: JiraActor, language: "es" | "en", status: "pending" | "not_linked") {
  const es = language === "es";
  return {
    status,
    phase: JIRA_PHASE,
    readOnly: true,
    writeEnabled: false,
    connection: publicJiraConnection(config, false),
    permissions: { ...permissionsFor(actor.role), canSync: false },
    message: status === "pending"
      ? (es
        ? "Conexión con Jira pendiente: faltan o no son válidas algunas variables del backend. No se asume ningún valor."
        : "Jira connection pending: some backend variables are missing or invalid. No value is assumed.")
      : (es
        ? "Jira no está vinculado a esta organización de IRIS."
        : "Jira is not linked to this IRIS organization."),
  };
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
  if (config.status === "pending") {
    await audit(actor, "JIRA_DASHBOARD_VIEWED", "SUCCESS", { status: "pending", missing: config.missing, invalid: config.invalid });
    return finalize({ httpStatus: 200, body: notReadyBody(config, actor, language, "pending") }, secrets);
  }
  if (config.config.organizationId !== actor.organizationId) {
    await audit(actor, "JIRA_DASHBOARD_VIEWED", "DENIED", { reason: "org_not_linked" });
    return finalize({ httpStatus: 200, body: notReadyBody(config, actor, language, "not_linked") }, secrets);
  }

  const stored = await deps.cache.load(actor.organizationId);
  const cache = parseJiraCache(stored.value, actor.organizationId, config.config.projectKeys);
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
  if (config.status === "pending") {
    await audit(actor, "JIRA_SYNC", "DENIED", { reason: "config_pending", missing: config.missing, invalid: config.invalid });
    return finalize({ httpStatus: 409, body: notReadyBody(config, actor, language, "pending") }, secrets);
  }
  if (config.config.organizationId !== actor.organizationId) {
    await audit(actor, "JIRA_SYNC", "DENIED", { reason: "org_not_linked" });
    return finalize({ httpStatus: 403, body: notReadyBody(config, actor, language, "not_linked") }, secrets);
  }

  const client = createJiraReadClient({ config: config.config, fetchImpl: deps.fetchImpl, sleep: deps.sleep });
  let fetched;
  try {
    fetched = await fetchAllowedIssues(client, config.config);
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
  assertNoJiraSecrets(serialized, secrets, "cache");

  let saved = false;
  for (let attempt = 0; attempt < 3 && !saved; attempt += 1) {
    const current = await deps.cache.load(actor.organizationId);
    saved = (await deps.cache.save(actor.organizationId, serialized, current.updatedAt, actor.email)).ok;
  }
  if (!saved) {
    await audit(actor, "JIRA_SYNC", "DENIED", { reason: "cache_conflict" });
    return finalize({ httpStatus: 409, body: { status: "error", error: es ? "Otra sincronización estaba en curso. Inténtalo de nuevo." : "Another sync was running. Try again." } }, secrets);
  }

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
