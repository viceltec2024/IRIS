/**
 * E1 · Integración sobre las migraciones REALES del repositorio (0000…0013),
 * aplicadas en orden del journal y separadas por statement-breakpoint, igual
 * que scripts/apply-local-d1-migrations.mjs. Base SQLite en memoria con
 * foreign_keys=ON (como D1). Sin red ni dependencias.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { onlyVisible } from "../lib/iris-tenant-scope.ts";

const root = new URL("../", import.meta.url);
const journal = JSON.parse(readFileSync(new URL("drizzle/meta/_journal.json", root), "utf8"));
const split = sql => sql.split("--> statement-breakpoint").map(part => part.trim()).filter(Boolean);

function applyMigrations(db, { upTo } = {}) {
  for (const entry of journal.entries) {
    if (upTo && entry.tag === upTo) break;
    const sql = readFileSync(new URL(`drizzle/${entry.tag}.sql`, root), "utf8");
    db.exec("BEGIN;");
    for (const statement of split(sql)) db.exec(statement);
    db.exec("COMMIT;");
  }
}

function seedLegacy(db) {
  db.exec(`
    INSERT INTO users (email, role, status) VALUES ('owner@iris.local','ADMIN','ACTIVE'),('a@a.com','USER','ACTIVE'),('ex-admin@iris.local','ADMIN','SUSPENDED');
    INSERT INTO organizations (id, slug, name, created_by) VALUES ('org-a','a','A','a@a.com'),('org-b','b','B','b@b.com');
    INSERT INTO organization_members (id, organization_id, user_email, role) VALUES
      ('m1','org-a','a@a.com','OWNER'),('m2','org-b','b@b.com','OWNER'),('m3','org-a','multi@x.com','ADMIN'),('m4','org-b','multi@x.com','VIEWER');
  `);
  const owners = ["a@a.com", "b@b.com", "multi@x.com", "nobody@x.com"];
  for (let i = 0; i < 12; i += 1) {
    const owner = owners[i % owners.length];
    db.prepare("INSERT INTO devices (id, owner_email, name, platform, enrollment_code, telemetry) VALUES (?,?,?,?,?,?)").run(`dev-${i}`, owner, `Mac ${i}`, "macOS", `E-${i}`, "{}");
    db.prepare("INSERT INTO security_alerts (id, device_id, owner_email, fingerprint, code, severity) VALUES (?,?,?,?,?,?)").run(`al-${i}`, `dev-${i}`, owner, `fp-${i}`, "FIREWALL_DISABLED", "MEDIUM");
    db.prepare("INSERT INTO remediation_plans (id, alert_id, device_id, owner_email, action_code, approved_by) VALUES (?,?,?,?,?,?)").run(`rp-${i}`, `al-${i}`, `dev-${i}`, owner, "FIREWALL_DISABLED", owner);
    db.prepare("INSERT INTO trusted_applications (id, device_id, app_name, approved_by) VALUES (?,?,?,?)").run(`ta-${i}`, `dev-${i}`, "Slack", owner);
    db.prepare("INSERT INTO incident_states (incident_id, status, updated_by) VALUES (?,?,?)").run(`al-${i}`, "Investigating", owner);
    db.prepare("INSERT INTO incident_states (incident_id, status, updated_by) VALUES (?,?,?)").run(`device:dev-${i}`, "Contained", owner);
    db.prepare("INSERT INTO response_actions (incident_id, actor_email, action, outcome) VALUES (?,?,?,?)").run(`al-${i}`, owner, "DISPATCH_AGENT_COMMANDS", "COMPLETED");
  }
  db.prepare("INSERT INTO response_actions (incident_id, actor_email, action, outcome) VALUES (?,?,?,?)").run("purchase:p1", "a@a.com", "APPROVE_PURCHASE", "COMPLETED");
  db.prepare("INSERT INTO audit_events (actor_email, action, resource, outcome) VALUES (?,?,?,?)").run("a@a.com", "X", "r", "SUCCESS");
}

const TENANT_TABLES = ["devices", "security_alerts", "remediation_plans", "trusted_applications", "incident_states", "response_actions"];
const ALL_TABLES = [...TENANT_TABLES, "users", "organizations", "organization_members", "audit_events", "app_settings"];

function digest(db, table, exclude) {
  const rows = db.prepare(`SELECT * FROM ${table}`).all().map(row => {
    const copy = { ...row };
    for (const column of exclude) delete copy[column];
    return JSON.stringify(Object.keys(copy).sort().map(key => [key, copy[key]]));
  }).sort();
  return { count: rows.length, hash: createHash("sha256").update(rows.join("\n")).digest("hex") };
}

function migrated() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  applyMigrations(db, { upTo: "0013_e1_tenant_isolation" });
  seedLegacy(db);
  const before = Object.fromEntries(ALL_TABLES.map(table => [table, digest(db, table, [])]));
  const sql = readFileSync(new URL("drizzle/0013_e1_tenant_isolation.sql", root), "utf8");
  db.exec("BEGIN;");
  for (const statement of split(sql)) db.exec(statement);
  db.exec("COMMIT;");
  return { db, before };
}

// Misma condición que deviceScope/alertScope/… en lib/iris-platform-access.ts.
const SCOPE = (ownerColumn) => `(organization_id = ? OR (organization_id IS NULL AND ${ownerColumn} = ?))`;
const OWNER_COLUMN = { devices: "owner_email", security_alerts: "owner_email", remediation_plans: "owner_email", response_actions: "actor_email", incident_states: "updated_by" };

test("0013 se aplica sobre 0000…0012 reales y no pierde ni altera ninguna fila", () => {
  const { db, before } = migrated();
  for (const table of ALL_TABLES) {
    const after = digest(db, table, TENANT_TABLES.includes(table) ? ["organization_id"] : []);
    assert.deepEqual(after, before[table], table);
  }
});

test("0013 es la última entrada del journal y no contiene triggers ni operaciones destructivas", () => {
  assert.equal(journal.entries.at(-1).tag, "0013_e1_tenant_isolation");
  const sql = readFileSync(new URL("drizzle/0013_e1_tenant_isolation.sql", root), "utf8");
  assert.doesNotMatch(sql, /CREATE TRIGGER/i);
  assert.doesNotMatch(sql, /\b(DROP|DELETE FROM|RENAME|BEGIN TRANSACTION|PRAGMA)\b/i);
  assert.ok(sql.length < 100_000, "límite de sentencia de D1");
});

test("backfill: solo asignaciones inequívocas; hijos coherentes con su padre", () => {
  const { db } = migrated();
  const device = id => db.prepare("SELECT organization_id o FROM devices WHERE id = ?").get(id).o;
  assert.equal(device("dev-0"), "org-a", "a@a.com: una sola organización");
  assert.equal(device("dev-1"), "org-b", "b@b.com: una sola organización");
  assert.equal(device("dev-2"), null, "multiempresa → pendiente");
  assert.equal(device("dev-3"), null, "sin organización → pendiente");
  const wrong = db.prepare(`SELECT COUNT(*) c FROM devices d WHERE d.organization_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM organization_members m WHERE m.user_email = d.owner_email AND m.organization_id = d.organization_id AND m.status = 'ACTIVE')`).get().c;
  assert.equal(wrong, 0);
  const mismatch = db.prepare(`SELECT
    (SELECT COUNT(*) FROM security_alerts a JOIN devices d ON d.id = a.device_id WHERE a.organization_id IS NOT d.organization_id) +
    (SELECT COUNT(*) FROM remediation_plans p JOIN security_alerts a ON a.id = p.alert_id WHERE p.organization_id IS NOT a.organization_id) +
    (SELECT COUNT(*) FROM trusted_applications t JOIN devices d ON d.id = t.device_id WHERE t.organization_id IS NOT d.organization_id) +
    (SELECT COUNT(*) FROM incident_states s JOIN security_alerts a ON a.id = s.incident_id WHERE s.organization_id IS NOT a.organization_id) +
    (SELECT COUNT(*) FROM incident_states s JOIN devices d ON 'device:' || d.id = s.incident_id WHERE s.organization_id IS NOT d.organization_id) +
    (SELECT COUNT(*) FROM response_actions r JOIN security_alerts a ON a.id = r.incident_id WHERE r.organization_id IS NOT a.organization_id) c`).get().c;
  assert.equal(mismatch, 0);
  assert.equal(db.prepare("SELECT organization_id o FROM response_actions WHERE incident_id = 'purchase:p1'").get().o, null, "compras personales: sin organización");
});

test("aislamiento A↔B: ninguna consulta por organización devuelve filas de la otra", () => {
  const { db } = migrated();
  const actors = [
    { organizationId: "org-a", email: "a@a.com" },
    { organizationId: "org-b", email: "b@b.com" },
    { organizationId: "org-a", email: "multi@x.com" },
    { organizationId: "org-b", email: "multi@x.com" },
  ];
  for (const ctx of actors) {
    for (const [table, owner] of Object.entries(OWNER_COLUMN)) {
      const rows = db.prepare(`SELECT *, ${owner} AS legacy_owner FROM ${table} WHERE ${SCOPE(owner)}`).all(ctx.organizationId, ctx.email)
        .map(row => ({ ...row, organizationId: row.organization_id }));
      assert.ok(rows.every(row => row.organization_id === ctx.organizationId || (row.organization_id === null && row.legacy_owner === ctx.email)), `${table} ${ctx.email}@${ctx.organizationId}`);
      assert.equal(onlyVisible(rows, ctx, row => row.legacy_owner).length, rows.length, "la segunda barrera coincide con el filtro SQL");
      const foreign = rows.filter(row => row.organization_id && row.organization_id !== ctx.organizationId);
      assert.equal(foreign.length, 0);
    }
  }
  // El ADMIN global sin membresía en A/B opera en su propia organización personal
  // (requireOrgContext) y sin grant no ve ninguna fila de clientes: no hay atajo por rol.
  const adminRows = db.prepare(`SELECT COUNT(*) c FROM devices WHERE ${SCOPE("owner_email")}`).get("org-personal-owner", "owner@iris.local").c;
  assert.equal(adminRows, 0);
  // Los pendientes del usuario multiempresa los ve solo él, en cualquiera de sus organizaciones; nadie más.
  const multiPending = db.prepare(`SELECT COUNT(*) c FROM devices WHERE organization_id IS NULL AND ${SCOPE("owner_email")}`).get("org-a", "a@a.com").c;
  assert.equal(multiPending, 0, "a@a.com no ve pendientes ajenos");
});

test("reclamación: asigna solo filas pendientes del propio usuario y sus hijos; no mueve datos asignados", () => {
  const { db } = migrated();
  const claim = (orgId, email, ids) => {
    const placeholders = ids.map(() => "?").join(",");
    const claimed = db.prepare(`UPDATE devices SET organization_id = ? WHERE id IN (${placeholders}) AND organization_id IS NULL AND owner_email = ? RETURNING id`).all(orgId, ...ids, email).map(row => row.id);
    if (!claimed.length) return claimed;
    const list = claimed.map(() => "?").join(",");
    const alerts = db.prepare(`UPDATE security_alerts SET organization_id = ? WHERE device_id IN (${list}) AND organization_id IS NULL RETURNING id`).all(orgId, ...claimed).map(row => row.id);
    db.prepare(`UPDATE remediation_plans SET organization_id = ? WHERE device_id IN (${list}) AND organization_id IS NULL`).run(orgId, ...claimed);
    db.prepare(`UPDATE trusted_applications SET organization_id = ? WHERE device_id IN (${list}) AND organization_id IS NULL`).run(orgId, ...claimed);
    const incidents = [...alerts, ...claimed.map(id => `device:${id}`)];
    const incidentList = incidents.map(() => "?").join(",");
    db.prepare(`UPDATE incident_states SET organization_id = ? WHERE incident_id IN (${incidentList}) AND organization_id IS NULL`).run(orgId, ...incidents);
    db.prepare(`UPDATE response_actions SET organization_id = ? WHERE incident_id IN (${incidentList}) AND organization_id IS NULL`).run(orgId, ...incidents);
    return claimed;
  };
  assert.deepEqual(claim("org-a", "multi@x.com", ["dev-2", "dev-0", "dev-3"]), ["dev-2"], "solo su fila pendiente");
  assert.equal(db.prepare("SELECT organization_id o FROM devices WHERE id = 'dev-0'").get().o, "org-a", "una fila asignada no se mueve");
  assert.equal(db.prepare("SELECT organization_id o FROM security_alerts WHERE device_id = 'dev-2'").get().o, "org-a");
  assert.equal(db.prepare("SELECT organization_id o FROM incident_states WHERE incident_id = 'device:dev-2'").get().o, "org-a");
  assert.deepEqual(claim("org-b", "multi@x.com", ["dev-2"]), [], "irreversible: no se puede reclamar otra vez para otra organización");
});

test("break-glass: restricciones de base de datos (solo lectura, motivo, sin autoaprobación, caducidad coherente)", () => {
  const { db } = migrated();
  const insert = values => db.prepare(`INSERT INTO platform_access_grants (id, organization_id, platform_actor_email, scope, reason, status, approved_by, approved_at, expires_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(...values);
  const reason = "Investigación del incidente IR-77 solicitada por el cliente";
  assert.doesNotThrow(() => insert(["g1", "org-a", "ops@iris", "read", reason, "REQUESTED", null, null, null]));
  assert.throws(() => insert(["g2", "org-a", "ops@iris", "write", reason, "REQUESTED", null, null, null]), /CHECK/);
  assert.throws(() => insert(["g3", "org-a", "ops@iris", "read", "corto", "REQUESTED", null, null, null]), /CHECK/);
  assert.throws(() => insert(["g4", "org-a", "ops@iris", "read", reason, "APPROVED", "ops@iris", "2026-11-30T12:00:00Z", "2026-11-30T13:00:00Z"]), /CHECK/, "autoaprobación");
  assert.throws(() => insert(["g5", "org-a", "ops@iris", "read", reason, "APPROVED", "a@a.com", "2026-11-30T12:00:00Z", null]), /CHECK/, "aprobado sin caducidad");
  assert.throws(() => insert(["g6", "org-a", "ops@iris", "read", reason, "APPROVED", "a@a.com", "2026-11-30T12:00:00Z", "2026-11-30T11:00:00Z"]), /CHECK/, "caducidad anterior");
  assert.throws(() => insert(["g7", "org-a", "ops@iris", "read", reason, "GRANTED", null, null, null]), /CHECK/, "estado inventado");
  assert.doesNotThrow(() => insert(["g8", "org-a", "ops@iris", "read", reason, "APPROVED", "a@a.com", "2026-11-30T12:00:00Z", "2026-11-30T16:00:00Z"]));
});

test("roles de plataforma: los ADMIN activos pasan a PLATFORM_OWNER; los suspendidos no", () => {
  const { db } = migrated();
  const rows = db.prepare("SELECT user_email e, role r FROM platform_roles ORDER BY user_email").all().map(row => [row.e, row.r]);
  assert.deepEqual(rows, [["owner@iris.local", "PLATFORM_OWNER"]]);
  assert.throws(() => db.prepare("INSERT INTO platform_roles (user_email, role, granted_by) VALUES (?,?,?)").run("x@y.com", "OWNER", "t"), /CHECK/);
});

test("compatibilidad del código anterior tras la migración (base de la reversión R1)", () => {
  const { db } = migrated();
  assert.equal(db.prepare("SELECT COUNT(*) c FROM devices WHERE owner_email = ?").get("a@a.com").c, 3);
  assert.doesNotThrow(() => db.prepare("INSERT INTO devices (id, owner_email, name, platform, enrollment_code) VALUES ('old','a@a.com','Old','macOS','E-old')").run());
  assert.doesNotThrow(() => db.prepare("INSERT INTO security_alerts (id, device_id, owner_email, fingerprint, code, severity) VALUES ('old-al','old','a@a.com','fp-old','X','LOW')").run());
});
