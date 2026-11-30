/**
 * IRIS E1 · Acceso de plataforma, filtros por organización, break-glass y
 * reclamación de datos legados (capa de datos D1 / Drizzle).
 * Las decisiones viven en iris-tenant-scope.ts (puro y probado).
 */

import { and, desc, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { getDb } from "../db";
import {
  devices,
  incidentStates,
  platformAccessGrants,
  platformRoles,
  remediationPlans,
  responseActions,
  securityAlerts,
  trustedApplications,
  users,
} from "../db/schema";
import { logAudit } from "./authz";
import { requireOrgContext } from "./iris-tenant";
import {
  decideGrantApproval,
  decideGrantRevocation,
  decideLegacyClaim,
  decideTenantAction,
  grantEffectiveStatus,
  grantExpiry,
  isGrantActive,
  isPlatformRole,
  normalizeEmail,
  validateGrantRequest,
  type PlatformRole,
  type TenantAction,
  type TenantContext,
} from "./iris-tenant-scope.ts";

// ---------------------------------------------------------------------------
// Roles de plataforma
// ---------------------------------------------------------------------------

/**
 * Rol de plataforma. Compatibilidad: un usuario global ADMIN (users.role)
 * equivale a PLATFORM_OWNER para operar la plataforma, pero NUNCA da acceso
 * ordinario a datos de clientes (eso exige break-glass).
 */
export async function getPlatformRole(email: string): Promise<PlatformRole | null> {
  const normalized = normalizeEmail(email);
  const db = getDb();
  const [row] = await db.select().from(platformRoles).where(eq(platformRoles.userEmail, normalized)).limit(1);
  if (row && isPlatformRole(row.role)) return row.role;
  const [user] = await db.select().from(users).where(eq(users.email, normalized)).limit(1);
  return user?.role === "ADMIN" && user.status === "ACTIVE" ? "PLATFORM_OWNER" : null;
}

// ---------------------------------------------------------------------------
// Filtros SQL por organización (primera barrera; la segunda es rowVisible)
// ---------------------------------------------------------------------------

export function deviceScope(ctx: TenantContext): SQL {
  return or(eq(devices.organizationId, ctx.organizationId), and(isNull(devices.organizationId), eq(devices.ownerEmail, normalizeEmail(ctx.email))))!;
}

export function alertScope(ctx: TenantContext): SQL {
  return or(eq(securityAlerts.organizationId, ctx.organizationId), and(isNull(securityAlerts.organizationId), eq(securityAlerts.ownerEmail, normalizeEmail(ctx.email))))!;
}

export function remediationScope(ctx: TenantContext): SQL {
  return or(eq(remediationPlans.organizationId, ctx.organizationId), and(isNull(remediationPlans.organizationId), eq(remediationPlans.ownerEmail, normalizeEmail(ctx.email))))!;
}

export function responseActionScope(ctx: TenantContext): SQL {
  return or(eq(responseActions.organizationId, ctx.organizationId), and(isNull(responseActions.organizationId), eq(responseActions.actorEmail, normalizeEmail(ctx.email))))!;
}

export function incidentStateScope(ctx: TenantContext): SQL {
  return or(eq(incidentStates.organizationId, ctx.organizationId), and(isNull(incidentStates.organizationId), eq(incidentStates.updatedBy, normalizeEmail(ctx.email))))!;
}

/** Aplicaciones de confianza: su organización, o legado solo de dispositivos ya visibles. */
export function trustedScope(ctx: TenantContext, visibleDeviceIds: string[]): SQL {
  return or(
    eq(trustedApplications.organizationId, ctx.organizationId),
    visibleDeviceIds.length ? and(isNull(trustedApplications.organizationId), inArray(trustedApplications.deviceId, visibleDeviceIds)) : undefined,
  )!;
}

// ---------------------------------------------------------------------------
// Contexto del SOC: miembro de la organización o break-glass (solo lectura)
// ---------------------------------------------------------------------------

export type SocContext = {
  ctx: TenantContext;
  orgRole: string;
  organizationStatus: string;
  mode: "member" | "break_glass";
  grantId: string | null;
};

export class TenantAccessError extends Error {
  status: number;
  constructor(message: string, status = 403) {
    super(message);
    this.name = "TenantAccessError";
    this.status = status;
  }
}

/**
 * Resuelve el contexto del SOC. Por defecto, la organización activa del
 * usuario. Con breakGlassOrganizationId, exige rol de plataforma y un grant
 * vigente aprobado por el OWNER de esa organización; registra el acceso en
 * la auditoría de la organización afectada. El modo break-glass es solo lectura.
 */
export async function resolveSocContext(email: string, options: { breakGlassOrganizationId?: string | null } = {}): Promise<SocContext> {
  const normalized = normalizeEmail(email);
  const target = options.breakGlassOrganizationId || null;
  if (target) {
    const platformRole = await getPlatformRole(normalized);
    if (!platformRole) {
      await logAudit(normalized, "BREAK_GLASS_ACCESS", target, "DENIED", { reason: "not_platform_role" }, target);
      throw new TenantAccessError("Acceso excepcional no autorizado.");
    }
    const grant = await activeGrant(normalized, target);
    if (!grant) {
      await logAudit(normalized, "BREAK_GLASS_ACCESS", target, "DENIED", { reason: "no_active_grant" }, target);
      throw new TenantAccessError("No hay un acceso excepcional vigente para esta organización.");
    }
    await logAudit(normalized, "BREAK_GLASS_ACCESS", target, "SUCCESS", { grantId: grant.id, scope: "read", expiresAt: grant.expiresAt }, target);
    return { ctx: { organizationId: target, email: normalized }, orgRole: "VIEWER", organizationStatus: "ACTIVE", mode: "break_glass", grantId: grant.id };
  }
  const org = await requireOrgContext(normalized);
  return {
    ctx: { organizationId: org.organization.id, email: normalized },
    orgRole: org.membership.role,
    organizationStatus: org.organization.status,
    mode: "member",
    grantId: null,
  };
}

/** Comprueba una acción en el servidor: rol de organización, organización activa y nunca escritura por break-glass. */
export async function assertTenantAction(soc: SocContext, action: TenantAction, resource: string) {
  if (soc.mode === "break_glass" && action !== "soc.view") {
    await logAudit(soc.ctx.email, "TENANT_ACTION", resource, "DENIED", { action, reason: "break_glass_read_only" }, soc.ctx.organizationId);
    throw new TenantAccessError("El acceso excepcional es solo de lectura.");
  }
  if (action !== "soc.view" && soc.organizationStatus !== "ACTIVE") {
    await logAudit(soc.ctx.email, "TENANT_ACTION", resource, "DENIED", { action, reason: "org_suspended" }, soc.ctx.organizationId);
    throw new TenantAccessError("La organización está suspendida.");
  }
  const decision = decideTenantAction(soc.orgRole, action);
  if (!decision.allowed) {
    await logAudit(soc.ctx.email, "TENANT_ACTION", resource, "DENIED", { action, reason: decision.reason }, soc.ctx.organizationId);
    throw new TenantAccessError("Tu rol no permite esta acción.");
  }
}

// ---------------------------------------------------------------------------
// Break-glass: solicitar, aprobar, denegar, revocar, listar
// ---------------------------------------------------------------------------

async function activeGrant(actorEmail: string, organizationId: string) {
  const rows = await getDb()
    .select()
    .from(platformAccessGrants)
    .where(and(eq(platformAccessGrants.platformActorEmail, actorEmail), eq(platformAccessGrants.organizationId, organizationId), eq(platformAccessGrants.status, "APPROVED")))
    .orderBy(desc(platformAccessGrants.createdAt))
    .limit(5);
  const now = new Date();
  return rows.find(row => isGrantActive(row, now)) || null;
}

export async function requestBreakGlass(input: { actorEmail: string; organizationId: string; reason: string; ticket?: string | null }) {
  const actor = normalizeEmail(input.actorEmail);
  const platformRole = await getPlatformRole(actor);
  const decision = validateGrantRequest({ platformRole, organizationId: input.organizationId, reason: input.reason, ticket: input.ticket ?? undefined });
  if (!decision.allowed) {
    await logAudit(actor, "BREAK_GLASS_REQUESTED", input.organizationId || "unknown", "DENIED", { reason: decision.reason }, input.organizationId || null);
    throw new TenantAccessError(decision.reason === "not_platform_role" ? "Solo roles de plataforma pueden solicitar acceso excepcional." : "Solicitud inválida.", decision.reason === "not_platform_role" ? 403 : 400);
  }
  const [created] = await getDb().insert(platformAccessGrants).values({
    id: crypto.randomUUID(),
    organizationId: input.organizationId,
    platformActorEmail: actor,
    scope: "read",
    reason: input.reason.trim(),
    ticket: input.ticket ? String(input.ticket).slice(0, 80) : null,
    status: "REQUESTED",
  }).returning();
  // Se registra en la auditoría de la organización afectada: el cliente lo ve.
  await logAudit(actor, "BREAK_GLASS_REQUESTED", created.id, "SUCCESS", { platformRole, scope: "read" }, input.organizationId);
  return created;
}

export async function decideBreakGlass(input: { grantId: string; approverEmail: string; decision: "approve" | "deny"; hours?: number }) {
  const approver = normalizeEmail(input.approverEmail);
  const db = getDb();
  const [grant] = await db.select().from(platformAccessGrants).where(eq(platformAccessGrants.id, input.grantId)).limit(1);
  if (!grant) throw new TenantAccessError("Solicitud no encontrada.", 404);
  const org = await requireOrgContext(approver, { preferredOrgId: grant.organizationId });
  if (org.organization.id !== grant.organizationId) {
    await logAudit(approver, "BREAK_GLASS_DECIDED", grant.id, "DENIED", { reason: "wrong_organization" }, grant.organizationId);
    throw new TenantAccessError("Solicitud no encontrada.", 404);
  }
  const decision = decideGrantApproval({
    grant,
    approverEmail: approver,
    approverOrgRole: org.membership.role,
    approverOrganizationId: org.organization.id,
    hours: input.hours,
  });
  if (!decision.allowed) {
    await logAudit(approver, "BREAK_GLASS_DECIDED", grant.id, "DENIED", { reason: decision.reason }, grant.organizationId);
    throw new TenantAccessError("No puedes decidir esta solicitud.");
  }
  if (input.decision === "deny") {
    const [denied] = await db.update(platformAccessGrants).set({ status: "DENIED", revokedBy: approver, revokedAt: new Date().toISOString() })
      .where(and(eq(platformAccessGrants.id, grant.id), eq(platformAccessGrants.status, "REQUESTED"))).returning();
    await logAudit(approver, "BREAK_GLASS_DENIED", grant.id, "SUCCESS", {}, grant.organizationId);
    return denied;
  }
  const approvedAt = new Date();
  const expiresAt = grantExpiry(approvedAt, decision.hours as number);
  const [approved] = await db.update(platformAccessGrants).set({
    status: "APPROVED",
    approvedBy: approver,
    approvedAt: approvedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  }).where(and(eq(platformAccessGrants.id, grant.id), eq(platformAccessGrants.status, "REQUESTED"))).returning();
  if (!approved) throw new TenantAccessError("La solicitud ya fue decidida.", 409);
  await logAudit(approver, "BREAK_GLASS_APPROVED", grant.id, "SUCCESS", { hours: decision.hours, expiresAt: approved.expiresAt, scope: "read" }, grant.organizationId);
  return approved;
}

export async function revokeBreakGlass(input: { grantId: string; actorEmail: string }) {
  const actor = normalizeEmail(input.actorEmail);
  const db = getDb();
  const [grant] = await db.select().from(platformAccessGrants).where(eq(platformAccessGrants.id, input.grantId)).limit(1);
  if (!grant) throw new TenantAccessError("Solicitud no encontrada.", 404);
  let orgRole: string | undefined;
  let orgId: string | undefined;
  if (normalizeEmail(grant.platformActorEmail) !== actor) {
    const org = await requireOrgContext(actor, { preferredOrgId: grant.organizationId });
    orgRole = org.membership.role;
    orgId = org.organization.id;
  }
  const decision = decideGrantRevocation({ grant, actorEmail: actor, actorOrgRole: orgRole, actorOrganizationId: orgId });
  if (!decision.allowed) {
    await logAudit(actor, "BREAK_GLASS_REVOKED", grant.id, "DENIED", { reason: decision.reason }, grant.organizationId);
    throw new TenantAccessError("No puedes revocar esta solicitud.");
  }
  const [revoked] = await db.update(platformAccessGrants).set({ status: "REVOKED", revokedBy: actor, revokedAt: new Date().toISOString() })
    .where(eq(platformAccessGrants.id, grant.id)).returning();
  await logAudit(actor, "BREAK_GLASS_REVOKED", grant.id, "SUCCESS", { by: decision.reason }, grant.organizationId);
  return revoked;
}

export async function listGrantsForOrganization(organizationId: string) {
  const rows = await getDb().select().from(platformAccessGrants).where(eq(platformAccessGrants.organizationId, organizationId)).orderBy(desc(platformAccessGrants.createdAt)).limit(50);
  const now = new Date();
  return rows.map(row => ({ ...row, effectiveStatus: grantEffectiveStatus(row, now) }));
}

export async function listGrantsForActor(actorEmail: string) {
  const rows = await getDb().select().from(platformAccessGrants).where(eq(platformAccessGrants.platformActorEmail, normalizeEmail(actorEmail))).orderBy(desc(platformAccessGrants.createdAt)).limit(50);
  const now = new Date();
  return rows.map(row => ({ ...row, effectiveStatus: grantEffectiveStatus(row, now) }));
}

// ---------------------------------------------------------------------------
// Datos legados (organization_id NULL): listar y reclamar
// ---------------------------------------------------------------------------

export async function listLegacyDevices(email: string) {
  return getDb().select({ id: devices.id, name: devices.name, platform: devices.platform, createdAt: devices.createdAt })
    .from(devices)
    .where(and(isNull(devices.organizationId), eq(devices.ownerEmail, normalizeEmail(email))))
    .orderBy(desc(devices.createdAt))
    .limit(200);
}

/**
 * Reclama dispositivos legados del propio usuario para su organización
 * activa, junto con sus alertas, planes, aplicaciones, incidentes y acciones
 * que sigan sin organización. Solo OWNER/ADMIN. Irreversible y auditado.
 */
export async function claimLegacyDevices(input: { email: string; deviceIds: string[] }) {
  const email = normalizeEmail(input.email);
  const org = await requireOrgContext(email, { mutate: true });
  const ctx = { organizationId: org.organization.id, email };
  const ids = [...new Set(input.deviceIds.map(String))].slice(0, 200);
  if (!ids.length) return { claimed: [] as string[] };
  const db = getDb();
  const candidates = await db.select().from(devices).where(inArray(devices.id, ids));
  const claimable: string[] = [];
  for (const device of candidates) {
    const decision = decideLegacyClaim({ orgRole: org.membership.role, row: { organizationId: device.organizationId, ownerEmail: device.ownerEmail }, ctx });
    if (decision.allowed) claimable.push(device.id);
    else await logAudit(email, "LEGACY_DATA_CLAIMED", device.id, "DENIED", { reason: decision.reason }, ctx.organizationId);
  }
  if (!claimable.length) return { claimed: [] as string[] };
  const updated = await db.update(devices).set({ organizationId: ctx.organizationId })
    .where(and(inArray(devices.id, claimable), isNull(devices.organizationId), eq(devices.ownerEmail, email)))
    .returning({ id: devices.id });
  const claimed = updated.map(row => row.id);
  if (claimed.length) {
    const alerts = await db.update(securityAlerts).set({ organizationId: ctx.organizationId })
      .where(and(inArray(securityAlerts.deviceId, claimed), isNull(securityAlerts.organizationId))).returning({ id: securityAlerts.id });
    const alertIds = alerts.map(row => row.id);
    await db.update(remediationPlans).set({ organizationId: ctx.organizationId }).where(and(inArray(remediationPlans.deviceId, claimed), isNull(remediationPlans.organizationId)));
    await db.update(trustedApplications).set({ organizationId: ctx.organizationId }).where(and(inArray(trustedApplications.deviceId, claimed), isNull(trustedApplications.organizationId)));
    const incidentIds = [...alertIds, ...claimed.map(id => `device:${id}`)];
    if (incidentIds.length) {
      await db.update(incidentStates).set({ organizationId: ctx.organizationId }).where(and(inArray(incidentStates.incidentId, incidentIds), isNull(incidentStates.organizationId)));
      await db.update(responseActions).set({ organizationId: ctx.organizationId }).where(and(inArray(responseActions.incidentId, incidentIds), isNull(responseActions.organizationId)));
    }
    await logAudit(email, "LEGACY_DATA_CLAIMED", ctx.organizationId, "SUCCESS", { devices: claimed.length, alerts: alertIds.length }, ctx.organizationId);
  }
  return { claimed };
}
