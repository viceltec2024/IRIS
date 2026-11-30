import assert from "node:assert/strict";
import test from "node:test";
import {
  BREAK_GLASS_MAX_HOURS,
  decideGrantApproval,
  decideGrantRevocation,
  decideLegacyClaim,
  decideTenantAction,
  grantAllows,
  grantEffectiveStatus,
  grantExpiry,
  isGrantActive,
  isPlatformRole,
  onlyVisible,
  rowVisible,
  tenantMatrix,
  validateGrantRequest,
} from "../lib/iris-tenant-scope.ts";

const A = { organizationId: "org-a", email: "alice@a.com" };

test("matriz E1: exactamente la aprobada por el propietario", () => {
  assert.deepEqual(tenantMatrix(), {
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
  });
});

test("matriz E1: los roles de plataforma y roles inventados no dan acceso a datos", () => {
  for (const role of ["PLATFORM_OWNER", "PLATFORM_SUPPORT", "ADMIN_GLOBAL", "", null, undefined]) {
    assert.equal(decideTenantAction(role, "soc.view").allowed, false, String(role));
  }
  assert.equal(decideTenantAction("VIEWER", "device.delete").allowed, false);
  assert.equal(decideTenantAction("OPERATOR", "remediation.approve").allowed, false);
  assert.equal(decideTenantAction("ADMIN", "breakglass.approve").allowed, false, "solo el OWNER aprueba break-glass");
  assert.equal(decideTenantAction("OWNER", "breakglass.approve").allowed, true);
  assert.equal(isPlatformRole("PLATFORM_OWNER"), true);
  assert.equal(isPlatformRole("OWNER"), false);
});

test("visibilidad: su organización; legado solo para su propietario; nunca otra organización", () => {
  assert.equal(rowVisible({ organizationId: "org-a", legacyOwnerEmail: "x@b.com" }, A), true);
  assert.equal(rowVisible({ organizationId: "org-b", legacyOwnerEmail: "alice@a.com" }, A), false, "aunque el propietario sea el mismo usuario");
  assert.equal(rowVisible({ organizationId: null, legacyOwnerEmail: "ALICE@a.com" }, A), true);
  assert.equal(rowVisible({ organizationId: null, legacyOwnerEmail: "bob@b.com" }, A), false);
  assert.equal(rowVisible({ organizationId: null, legacyOwnerEmail: null }, A), false);
  assert.equal(rowVisible({ organizationId: "org-a" }, { organizationId: "", email: "alice@a.com" }), false);
  const rows = [
    { id: 1, organizationId: "org-a", owner: "z@z.com" },
    { id: 2, organizationId: "org-b", owner: "alice@a.com" },
    { id: 3, organizationId: null, owner: "alice@a.com" },
    { id: 4, organizationId: null, owner: "bob@b.com" },
  ];
  assert.deepEqual(onlyVisible(rows, A, row => row.owner).map(row => row.id), [1, 3]);
});

test("reclamación: solo OWNER/ADMIN, solo filas sin organización y del propio usuario", () => {
  const legacy = { organizationId: null, ownerEmail: "alice@a.com" };
  assert.equal(decideLegacyClaim({ orgRole: "OWNER", row: legacy, ctx: A }).allowed, true);
  assert.equal(decideLegacyClaim({ orgRole: "ADMIN", row: legacy, ctx: A }).allowed, true);
  assert.equal(decideLegacyClaim({ orgRole: "OPERATOR", row: legacy, ctx: A }).allowed, false);
  assert.equal(decideLegacyClaim({ orgRole: "OWNER", row: { organizationId: "org-b", ownerEmail: "alice@a.com" }, ctx: A }).reason, "already_assigned");
  assert.equal(decideLegacyClaim({ orgRole: "OWNER", row: { organizationId: null, ownerEmail: "bob@b.com" }, ctx: A }).reason, "not_owner_of_legacy_row");
});

test("break-glass: solicitud solo de roles de plataforma, con motivo de 20+ caracteres", () => {
  const ok = { platformRole: "PLATFORM_SUPPORT", organizationId: "org-a", reason: "Investigación del incidente IR-77 solicitada por el cliente" };
  assert.equal(validateGrantRequest(ok).allowed, true);
  assert.equal(validateGrantRequest({ ...ok, platformRole: null }).reason, "not_platform_role");
  assert.equal(validateGrantRequest({ ...ok, platformRole: "OWNER" }).reason, "not_platform_role");
  assert.equal(validateGrantRequest({ ...ok, reason: "corto" }).reason, "reason_too_short");
  assert.equal(validateGrantRequest({ ...ok, reason: "x".repeat(501) }).reason, "reason_too_long");
  assert.equal(validateGrantRequest({ ...ok, organizationId: "org-a; DROP" }).reason, "invalid_organization");
});

test("break-glass: aprueba solo el OWNER de esa organización, nunca el solicitante, máximo 4 h", () => {
  const grant = { organizationId: "org-a", platformActorEmail: "ops@iris", status: "REQUESTED" };
  const base = { grant, approverEmail: "alice@a.com", approverOrgRole: "OWNER", approverOrganizationId: "org-a" };
  assert.deepEqual(decideGrantApproval({ ...base, hours: 2 }), { allowed: true, reason: "approved", hours: 2 });
  assert.equal(decideGrantApproval({ ...base, hours: undefined }).hours, BREAK_GLASS_MAX_HOURS);
  assert.equal(decideGrantApproval({ ...base, hours: 5 }).reason, "invalid_duration");
  assert.equal(decideGrantApproval({ ...base, hours: 0 }).reason, "invalid_duration");
  assert.equal(decideGrantApproval({ ...base, approverOrgRole: "ADMIN" }).allowed, false);
  assert.equal(decideGrantApproval({ ...base, approverOrganizationId: "org-b" }).reason, "wrong_organization");
  assert.equal(decideGrantApproval({ ...base, approverEmail: "OPS@iris" }).reason, "self_approval");
  assert.equal(decideGrantApproval({ ...base, grant: { ...grant, status: "APPROVED" } }).reason, "not_pending");
});

test("break-glass: caduca solo (revocación automática), y nunca dura más de 4 h", () => {
  const approvedAt = new Date("2026-11-30T12:00:00Z");
  const expires = grantExpiry(approvedAt, 9);
  assert.equal(expires.toISOString(), "2026-11-30T16:00:00.000Z", "se acota a 4 h");
  const grant = { status: "APPROVED", approvedAt: approvedAt.toISOString(), expiresAt: expires.toISOString(), revokedAt: null };
  assert.equal(isGrantActive(grant, new Date("2026-11-30T15:59:59Z")), true);
  assert.equal(isGrantActive(grant, new Date("2026-11-30T16:00:00Z")), false);
  assert.equal(grantEffectiveStatus(grant, new Date("2026-11-30T17:00:00Z")), "EXPIRED");
  assert.equal(isGrantActive({ ...grant, revokedAt: "2026-11-30T13:00:00Z" }, new Date("2026-11-30T13:30:00Z")), false);
  assert.equal(isGrantActive({ ...grant, expiresAt: "2026-11-30T20:00:00Z" }, new Date("2026-11-30T13:00:00Z")), false, "un grant manipulado a más de 4 h no es válido");
  assert.equal(isGrantActive({ ...grant, status: "REQUESTED" }, new Date("2026-11-30T13:00:00Z")), false);
});

test("break-glass: solo lectura del SOC", () => {
  assert.equal(grantAllows("soc.view"), true);
  for (const action of ["device.delete", "alert.update", "remediation.approve", "incident.decide", "legacy.claim", "write"]) assert.equal(grantAllows(action), false, action);
});

test("break-glass: revoca el solicitante o el OWNER de la organización", () => {
  const grant = { organizationId: "org-a", platformActorEmail: "ops@iris", status: "APPROVED" };
  assert.equal(decideGrantRevocation({ grant, actorEmail: "ops@iris" }).allowed, true);
  assert.equal(decideGrantRevocation({ grant, actorEmail: "alice@a.com", actorOrgRole: "OWNER", actorOrganizationId: "org-a" }).allowed, true);
  assert.equal(decideGrantRevocation({ grant, actorEmail: "admin@a.com", actorOrgRole: "ADMIN", actorOrganizationId: "org-a" }).allowed, false);
  assert.equal(decideGrantRevocation({ grant, actorEmail: "bob@b.com", actorOrgRole: "OWNER", actorOrganizationId: "org-b" }).allowed, false);
  assert.equal(decideGrantRevocation({ grant: { ...grant, status: "DENIED" }, actorEmail: "ops@iris" }).allowed, false);
});
