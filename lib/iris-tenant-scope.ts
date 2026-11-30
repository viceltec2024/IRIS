/**
 * IRIS E1 · Aislamiento multiempresa — núcleo puro (sin DB / Next).
 *
 * Decisiones aprobadas por el propietario (30 nov 2026):
 * - Asignación automática solo cuando la organización es inequívoca; lo
 *   ambiguo (organization_id NULL) lo reclama y confirma un OWNER o ADMIN.
 * - El ADMIN global no tiene acceso ordinario a datos de clientes. El acceso
 *   excepcional es break-glass: aprobado por el OWNER de la organización
 *   cliente, máximo 4 horas, solo lectura, motivo obligatorio, auditado y con
 *   revocación automática al caducar.
 * - Roles de plataforma (PLATFORM_OWNER / PLATFORM_SUPPORT) separados de los
 *   roles de cada organización (OWNER / ADMIN / OPERATOR / VIEWER).
 */

import { ORG_ROLES, type OrgRole } from "./iris-tenant-core.ts";

export const PLATFORM_ROLES = ["PLATFORM_OWNER", "PLATFORM_SUPPORT"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export function isPlatformRole(value: unknown): value is PlatformRole {
  return typeof value === "string" && (PLATFORM_ROLES as readonly string[]).includes(value);
}

function isOrgRole(value: unknown): value is OrgRole {
  return typeof value === "string" && (ORG_ROLES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Matriz de permisos del dominio SOC / Core (E1)
// ---------------------------------------------------------------------------

export const TENANT_ACTIONS = [
  "soc.view",
  "device.enroll",
  "device.rotate_code",
  "device.delete",
  "application.trust",
  "alert.update",
  "remediation.approve",
  "incident.decide",
  "legacy.claim",
  "audit.view_org",
  "audit.view_own",
  "breakglass.approve",
] as const;
export type TenantAction = (typeof TENANT_ACTIONS)[number];

const MATRIX: Record<TenantAction, readonly OrgRole[]> = {
  "soc.view": ["OWNER", "ADMIN", "OPERATOR", "VIEWER"],
  "device.enroll": ["OWNER", "ADMIN", "OPERATOR"],
  "device.rotate_code": ["OWNER", "ADMIN", "OPERATOR"],
  "device.delete": ["OWNER", "ADMIN"],
  "application.trust": ["OWNER", "ADMIN"],
  "alert.update": ["OWNER", "ADMIN", "OPERATOR"],
  "remediation.approve": ["OWNER", "ADMIN"],
  "incident.decide": ["OWNER", "ADMIN"],
  "legacy.claim": ["OWNER", "ADMIN"],
  "audit.view_org": ["OWNER", "ADMIN"],
  "audit.view_own": ["OWNER", "ADMIN", "OPERATOR", "VIEWER"],
  "breakglass.approve": ["OWNER"],
};

export type TenantDecision = { allowed: boolean; reason: string };

/** Decide una acción por rol de organización. Los roles de plataforma nunca dan acceso a datos. */
export function decideTenantAction(orgRole: unknown, action: TenantAction): TenantDecision {
  if (!isOrgRole(orgRole)) return { allowed: false, reason: "invalid_org_role" };
  if (!(TENANT_ACTIONS as readonly string[]).includes(action)) return { allowed: false, reason: "unknown_action" };
  return MATRIX[action].includes(orgRole)
    ? { allowed: true, reason: "role_allowed" }
    : { allowed: false, reason: `role_${orgRole.toLowerCase()}_cannot_${action.replace(".", "_")}` };
}

export function tenantMatrix() {
  return Object.fromEntries(TENANT_ACTIONS.map(action => [action, [...MATRIX[action]]]));
}

// ---------------------------------------------------------------------------
// Visibilidad de filas
// ---------------------------------------------------------------------------

export type TenantContext = { organizationId: string; email: string };

export type ScopedRow = {
  organizationId: string | null;
  /** Propietario legado (owner_email / actor_email / updated_by según la tabla). */
  legacyOwnerEmail?: string | null;
};

/**
 * Una fila es visible para el contexto si pertenece a su organización o, como
 * fallback temporal de legado, si no tiene organización y su propietario es
 * el propio usuario. Nunca por ser ADMIN global.
 */
export function rowVisible(row: ScopedRow, ctx: TenantContext) {
  if (!ctx.organizationId || !ctx.email) return false;
  if (row.organizationId) return row.organizationId === ctx.organizationId;
  return Boolean(row.legacyOwnerEmail) && normalizeEmail(row.legacyOwnerEmail as string) === normalizeEmail(ctx.email);
}

export function isLegacyRow(row: ScopedRow) {
  return !row.organizationId;
}

export function normalizeEmail(value: string) {
  return String(value || "").trim().toLowerCase();
}

/** Filtra en memoria (segunda barrera tras la consulta con filtro en SQL). */
export function onlyVisible<T extends { organizationId: string | null }>(rows: readonly T[], ctx: TenantContext, ownerOf: (row: T) => string | null | undefined) {
  return rows.filter(row => rowVisible({ organizationId: row.organizationId, legacyOwnerEmail: ownerOf(row) }, ctx));
}

// ---------------------------------------------------------------------------
// Reclamación de filas legadas
// ---------------------------------------------------------------------------

export function decideLegacyClaim(input: {
  orgRole: unknown;
  row: { organizationId: string | null; ownerEmail: string };
  ctx: TenantContext;
}): TenantDecision {
  const role = decideTenantAction(input.orgRole, "legacy.claim");
  if (!role.allowed) return role;
  if (input.row.organizationId) return { allowed: false, reason: "already_assigned" };
  if (normalizeEmail(input.row.ownerEmail) !== normalizeEmail(input.ctx.email)) return { allowed: false, reason: "not_owner_of_legacy_row" };
  return { allowed: true, reason: "claimable" };
}

// ---------------------------------------------------------------------------
// Break-glass
// ---------------------------------------------------------------------------

export const BREAK_GLASS_MAX_HOURS = 4;
export const BREAK_GLASS_MIN_REASON = 20;
export const BREAK_GLASS_MAX_REASON = 500;

export type GrantStatus = "REQUESTED" | "APPROVED" | "DENIED" | "REVOKED";

export type GrantRow = {
  id: string;
  organizationId: string;
  platformActorEmail: string;
  scope: "read";
  reason: string;
  status: GrantStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
};

export function validateGrantRequest(input: { platformRole: unknown; organizationId: unknown; reason: unknown; ticket?: unknown }): TenantDecision {
  if (!isPlatformRole(input.platformRole)) return { allowed: false, reason: "not_platform_role" };
  if (typeof input.organizationId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(input.organizationId)) return { allowed: false, reason: "invalid_organization" };
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < BREAK_GLASS_MIN_REASON) return { allowed: false, reason: "reason_too_short" };
  if (reason.length > BREAK_GLASS_MAX_REASON) return { allowed: false, reason: "reason_too_long" };
  if (input.ticket !== undefined && input.ticket !== null && (typeof input.ticket !== "string" || input.ticket.length > 80)) return { allowed: false, reason: "invalid_ticket" };
  return { allowed: true, reason: "valid_request" };
}

/** Aprobación: solo el OWNER de la organización afectada, nunca el propio solicitante, máximo 4 h. */
export function decideGrantApproval(input: {
  grant: Pick<GrantRow, "organizationId" | "platformActorEmail" | "status">;
  approverEmail: string;
  approverOrgRole: unknown;
  approverOrganizationId: string;
  hours: unknown;
}): TenantDecision & { hours?: number } {
  if (input.grant.status !== "REQUESTED") return { allowed: false, reason: "not_pending" };
  if (input.approverOrganizationId !== input.grant.organizationId) return { allowed: false, reason: "wrong_organization" };
  const role = decideTenantAction(input.approverOrgRole, "breakglass.approve");
  if (!role.allowed) return role;
  if (normalizeEmail(input.approverEmail) === normalizeEmail(input.grant.platformActorEmail)) return { allowed: false, reason: "self_approval" };
  const hours = typeof input.hours === "number" && Number.isFinite(input.hours) ? input.hours : BREAK_GLASS_MAX_HOURS;
  if (hours <= 0 || hours > BREAK_GLASS_MAX_HOURS) return { allowed: false, reason: "invalid_duration" };
  return { allowed: true, reason: "approved", hours };
}

export function grantExpiry(approvedAt: Date, hours: number) {
  const bounded = Math.min(Math.max(hours, 0), BREAK_GLASS_MAX_HOURS);
  return new Date(approvedAt.getTime() + bounded * 60 * 60 * 1000);
}

/** Vigente = aprobado, no revocado y no caducado. Caducar es la revocación automática. */
export function isGrantActive(grant: Pick<GrantRow, "status" | "expiresAt" | "revokedAt" | "approvedAt">, now: Date) {
  if (grant.status !== "APPROVED" || grant.revokedAt || !grant.expiresAt || !grant.approvedAt) return false;
  const expires = Date.parse(grant.expiresAt);
  const approved = Date.parse(grant.approvedAt);
  if (!Number.isFinite(expires) || !Number.isFinite(approved)) return false;
  if (expires - approved > BREAK_GLASS_MAX_HOURS * 60 * 60 * 1000) return false;
  return now.getTime() < expires;
}

export function grantEffectiveStatus(grant: Pick<GrantRow, "status" | "expiresAt" | "revokedAt" | "approvedAt">, now: Date): GrantStatus | "EXPIRED" {
  if (grant.status === "APPROVED" && !isGrantActive(grant, now) && !grant.revokedAt) return "EXPIRED";
  return grant.status;
}

/** Un grant solo permite lectura del SOC de su organización. Ninguna acción de escritura. */
export function grantAllows(action: TenantAction | "write") {
  return action === "soc.view";
}

export function decideGrantRevocation(input: {
  grant: Pick<GrantRow, "organizationId" | "platformActorEmail" | "status">;
  actorEmail: string;
  actorOrgRole?: unknown;
  actorOrganizationId?: string;
}): TenantDecision {
  if (input.grant.status !== "APPROVED" && input.grant.status !== "REQUESTED") return { allowed: false, reason: "not_revocable" };
  if (normalizeEmail(input.actorEmail) === normalizeEmail(input.grant.platformActorEmail)) return { allowed: true, reason: "requester_withdraws" };
  if (input.actorOrganizationId === input.grant.organizationId && decideTenantAction(input.actorOrgRole, "breakglass.approve").allowed) {
    return { allowed: true, reason: "owner_revokes" };
  }
  return { allowed: false, reason: "not_allowed" };
}
