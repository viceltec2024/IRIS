import { getChatGPTUser } from "../../chatgpt-auth";
import { logAudit, provisionIrisUser } from "../../../lib/authz";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { requireOrgContext } from "../../../lib/iris-tenant";
import {
  TenantAccessError,
  decideBreakGlass,
  getPlatformRole,
  listGrantsForActor,
  listGrantsForOrganization,
  requestBreakGlass,
  revokeBreakGlass,
} from "../../../lib/iris-platform-access";
import { BREAK_GLASS_MAX_HOURS, decideTenantAction } from "../../../lib/iris-tenant-scope";

/**
 * E1 · Break-glass (acceso excepcional de la plataforma a una organización).
 * - Solo roles de plataforma solicitan.
 * - Solo el OWNER de la organización afectada aprueba o deniega (máximo 4 h, solo lectura).
 * - El solicitante o el OWNER revocan. Al caducar, el acceso termina solo.
 * - Todo se audita en la cadena de la organización afectada.
 */

export const dynamic = "force-dynamic";

async function currentUser() {
  const identity = await getChatGPTUser();
  if (!identity) return null;
  const user = await provisionIrisUser(identity);
  return user.status === "ACTIVE" ? user : null;
}

function errorResponse(error: unknown) {
  if (error instanceof TenantAccessError) return Response.json({ error: error.message }, { status: error.status });
  return Response.json({ error: "No se pudo completar la operación." }, { status: 500 });
}

export async function GET() {
  const user = await currentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const platformRole = await getPlatformRole(user.email);
    const org = await requireOrgContext(user.email);
    const canDecide = decideTenantAction(org.membership.role, "breakglass.approve").allowed;
    return Response.json({
      platformRole,
      maxHours: BREAK_GLASS_MAX_HOURS,
      // Solicitudes sobre MI organización (solo su OWNER las ve y decide).
      organizationGrants: canDecide ? await listGrantsForOrganization(org.organization.id) : [],
      // Mis propias solicitudes como operador de la plataforma.
      myRequests: platformRole ? await listGrantsForActor(user.email) : [],
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await enforceRateLimit(`iris-platform-access:${user.email}`, 20, 60 * 1000))) {
    await logAudit(user.email, "BREAK_GLASS_REQUESTED", "platform_access", "DENIED", { reason: "rate_limited" });
    return Response.json({ error: "Demasiadas solicitudes. Espera un minuto." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const raw = await request.json().catch(() => null) as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return Response.json({ error: "Solicitud inválida." }, { status: 400 });
  const body = raw as { action?: unknown; organizationId?: unknown; reason?: unknown; ticket?: unknown; grantId?: unknown; hours?: unknown };
  try {
    if (body.action === "request") {
      const grant = await requestBreakGlass({
        actorEmail: user.email,
        organizationId: String(body.organizationId || ""),
        reason: String(body.reason || ""),
        ticket: typeof body.ticket === "string" ? body.ticket : null,
      });
      return Response.json({ grant }, { status: 201 });
    }
    if ((body.action === "approve" || body.action === "deny") && typeof body.grantId === "string") {
      const grant = await decideBreakGlass({
        grantId: body.grantId,
        approverEmail: user.email,
        decision: body.action,
        hours: typeof body.hours === "number" ? body.hours : undefined,
      });
      return Response.json({ grant });
    }
    if (body.action === "revoke" && typeof body.grantId === "string") {
      const grant = await revokeBreakGlass({ grantId: body.grantId, actorEmail: user.email });
      return Response.json({ grant });
    }
    return Response.json({ error: "Acción no soportada." }, { status: 400 });
  } catch (error) {
    return errorResponse(error);
  }
}
