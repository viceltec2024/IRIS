import { getChatGPTUser } from "../../chatgpt-auth";
import { logAudit, provisionIrisUser } from "../../../lib/authz";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { requireOrgContext } from "../../../lib/iris-tenant";
import { TenantAccessError, claimLegacyDevices, listLegacyDevices } from "../../../lib/iris-platform-access";
import { decideTenantAction } from "../../../lib/iris-tenant-scope";

/**
 * E1 · Datos legados sin organización (el backfill no pudo asignarlos sin
 * ambigüedad). Cada usuario ve solo SUS filas pendientes; un OWNER/ADMIN las
 * reclama para su organización activa. Irreversible y auditado.
 */

export const dynamic = "force-dynamic";

async function currentUser() {
  const identity = await getChatGPTUser();
  if (!identity) return null;
  const user = await provisionIrisUser(identity);
  return user.status === "ACTIVE" ? user : null;
}

export async function GET() {
  const user = await currentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const org = await requireOrgContext(user.email);
    return Response.json({
      organizationId: org.organization.id,
      canClaim: decideTenantAction(org.membership.role, "legacy.claim").allowed,
      pendingDevices: await listLegacyDevices(user.email),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "No tienes acceso a una organización activa." }, { status: 403 });
  }
}

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await enforceRateLimit(`iris-tenant-claims:${user.email}`, 10, 60 * 1000))) {
    await logAudit(user.email, "LEGACY_DATA_CLAIMED", "tenant_claims", "DENIED", { reason: "rate_limited" });
    return Response.json({ error: "Demasiadas solicitudes. Espera un minuto." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const raw = await request.json().catch(() => null) as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return Response.json({ error: "Solicitud inválida." }, { status: 400 });
  const body = raw as { deviceIds?: unknown; confirm?: unknown };
  if (body.confirm !== true) return Response.json({ error: "Confirma la reclamación: es irreversible." }, { status: 400 });
  const deviceIds = Array.isArray(body.deviceIds) ? body.deviceIds.filter((id): id is string => typeof id === "string") : [];
  if (!deviceIds.length) return Response.json({ error: "Indica los dispositivos a reclamar." }, { status: 400 });
  try {
    const result = await claimLegacyDevices({ email: user.email, deviceIds });
    return Response.json(result);
  } catch (error) {
    const status = error instanceof TenantAccessError ? error.status : 403;
    return Response.json({ error: "No puedes reclamar estos datos." }, { status });
  }
}
