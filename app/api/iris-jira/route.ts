import { env } from "cloudflare:workers";
import { getChatGPTUser } from "../../chatgpt-auth";
import { logAudit, provisionIrisUser } from "../../../lib/authz";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { requireOrgContext } from "../../../lib/iris-tenant";
import { loadSettingCas, saveSettingCas } from "../../../lib/iris-settings-cas";
import { jiraCacheKey } from "../../../lib/iris-jira-core";
import type { JiraFetch } from "../../../lib/iris-jira-client";
import {
  getJiraDashboardView,
  handleJiraPostAction,
  type JiraActor,
  type JiraServiceDeps,
} from "../../../lib/iris-jira-service";

/**
 * IRIS Jira Integration — Fase 1 (solo lectura).
 * GET  → panel Project Management + resumen para IRIS Core.
 * POST { action: "sync" } → refresca la caché leyendo Jira (OWNER/ADMIN/OPERATOR).
 * Cualquier acción de escritura → 403 y auditoría JIRA_WRITE_DENIED.
 * Los secretos solo se leen de las variables del backend (cloudflare:workers env).
 */

export const dynamic = "force-dynamic";

function serviceDeps(): JiraServiceDeps {
  const bindings = env as unknown as Record<string, string | undefined>;
  return {
    env: bindings,
    fetchImpl: ((url, init) => fetch(url, init)) as JiraFetch,
    audit: (actorEmail, action, resource, outcome, metadata, organizationId) =>
      logAudit(actorEmail, action, resource, outcome, metadata, organizationId),
    cache: {
      async load(organizationId) {
        const loaded = await loadSettingCas(jiraCacheKey(organizationId));
        return { value: loaded.value, updatedAt: loaded.updatedAt };
      },
      async save(organizationId, value, expectedUpdatedAt, actorEmail) {
        const saved = await saveSettingCas({ key: jiraCacheKey(organizationId), value, actorEmail, expectedUpdatedAt });
        return { ok: saved.ok };
      },
    },
  };
}

async function currentActor(): Promise<{ actor: JiraActor } | { response: Response }> {
  const identity = await getChatGPTUser();
  if (!identity) return { response: Response.json({ error: "Tu sesión de IRIS expiró. Vuelve a iniciar sesión." }, { status: 401 }) };
  const user = await provisionIrisUser(identity);
  if (user.status !== "ACTIVE") return { response: Response.json({ error: "El acceso a IRIS está suspendido." }, { status: 403 }) };
  try {
    const ctx = await requireOrgContext(user.email);
    return {
      actor: {
        email: user.email,
        organizationId: ctx.organization.id,
        role: ctx.membership.role,
        organizationStatus: ctx.organization.status,
      },
    };
  } catch {
    return { response: Response.json({ error: "No tienes acceso a una organización activa." }, { status: 403 }) };
  }
}

function languageFrom(value: unknown): "es" | "en" {
  return value === "en" ? "en" : "es";
}

export async function GET(request: Request) {
  const current = await currentActor();
  if ("response" in current) return current.response;
  const { actor } = current;
  if (!(await enforceRateLimit(`iris-jira:view:${actor.email}`, 60, 60 * 1000))) {
    await logAudit(actor.email, "JIRA_DASHBOARD_VIEWED", "jira_integration", "DENIED", { reason: "rate_limited" }, actor.organizationId);
    return Response.json({ error: "Demasiadas consultas. Espera un momento." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const language = languageFrom(new URL(request.url).searchParams.get("language"));
  try {
    const result = await getJiraDashboardView(serviceDeps(), actor, language);
    return Response.json(result.body, { status: result.httpStatus, headers: { "Cache-Control": "no-store" } });
  } catch {
    await logAudit(actor.email, "JIRA_DASHBOARD_VIEWED", "jira_integration", "DENIED", { reason: "unexpected_error" }, actor.organizationId).catch(() => undefined);
    return Response.json({ status: "error", error: "No se pudo cargar Project Management." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const current = await currentActor();
  if ("response" in current) return current.response;
  const { actor } = current;

  try {
    let raw: unknown;
    try { raw = await request.json(); } catch { return Response.json({ error: "Solicitud inválida." }, { status: 400 }); }
    const result = await handleJiraPostAction(serviceDeps(), actor, raw, enforceRateLimit);
    return Response.json(result.body, { status: result.httpStatus, headers: { "Cache-Control": "no-store", ...(result.headers || {}) } });
  } catch {
    // Nunca un 500 sin auditar ni detalles internos en la respuesta.
    await logAudit(actor.email, "JIRA_SYNC", "jira_integration", "DENIED", { reason: "unexpected_error" }, actor.organizationId).catch(() => undefined);
    return Response.json({ status: "error", error: "No se pudo completar la operación con Jira." }, { status: 500 });
  }
}
