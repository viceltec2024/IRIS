// E1 · Verificación de migraciones en el D1 de Miniflare (workerd), no en node:sqlite.
// Aplica drizzle/ en orden del journal (como Sites y db:local), siembra datos
// legados antes de 0013, verifica conservación, backfill y aislamiento, y prueba
// la propuesta de triggers (scripts/e1/0014…proposed.sql) SIN añadirla a drizzle/.
// Uso (CI): node scripts/verify-d1-migrations.mjs artifacts/d1-verify.json
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outFile = process.argv[2] || path.join(root, "artifacts", "d1-verify.json");
const split = sql => sql.split("--> statement-breakpoint").map(part => part.trim()).filter(Boolean);
const report = { startedAt: new Date().toISOString(), runtime: "miniflare-d1 (workerd)", steps: [], checks: [], triggers: [], ok: true };

function check(name, pass, detail = "") {
  report.checks.push({ name, pass, detail });
  if (!pass) report.ok = false;
}

const mf = new Miniflare({
  modules: true,
  script: "export default { fetch() { return new Response('ok'); } };",
  d1Databases: ["DB"],
});

try {
  const db = await mf.getD1Database("DB");
  const run = sql => db.prepare(sql).run();
  const all = async (sql, ...params) => (await db.prepare(sql).bind(...params).all()).results;
  const journal = JSON.parse(await readFile(path.join(root, "drizzle", "meta", "_journal.json"), "utf8"));

  for (const entry of journal.entries) {
    if (entry.tag === "0013_e1_tenant_isolation") {
      // Datos legados antes de E1.
      for (const sql of [
        "INSERT INTO users (email, role, status) VALUES ('owner@iris.local','ADMIN','ACTIVE')",
        "INSERT INTO organizations (id, slug, name, created_by) VALUES ('org-a','a','A','a@a.com'),('org-b','b','B','b@b.com')",
        "INSERT INTO organization_members (id, organization_id, user_email, role) VALUES ('m1','org-a','a@a.com','OWNER'),('m2','org-b','b@b.com','OWNER'),('m3','org-a','multi@x.com','ADMIN'),('m4','org-b','multi@x.com','VIEWER')",
        "INSERT INTO devices (id, owner_email, name, platform, enrollment_code) VALUES ('dev-a','a@a.com','A','macOS','E-A'),('dev-b','b@b.com','B','macOS','E-B'),('dev-m','multi@x.com','M','macOS','E-M')",
        "INSERT INTO security_alerts (id, device_id, owner_email, fingerprint, code, severity) VALUES ('al-a','dev-a','a@a.com','fa','X','LOW'),('al-b','dev-b','b@b.com','fb','X','LOW'),('al-m','dev-m','multi@x.com','fm','X','LOW')",
      ]) await run(sql);
      report.before = await all("SELECT (SELECT COUNT(*) FROM devices) d, (SELECT COUNT(*) FROM security_alerts) a, (SELECT COUNT(*) FROM organizations) o, (SELECT COUNT(*) FROM users) u");
    }
    const sql = await readFile(path.join(root, "drizzle", `${entry.tag}.sql`), "utf8");
    let applied = 0;
    try {
      for (const statement of split(sql)) { await run(statement); applied += 1; }
      report.steps.push({ tag: entry.tag, statements: applied, ok: true });
    } catch (error) {
      report.steps.push({ tag: entry.tag, statements: applied, ok: false, error: String(error?.message || error) });
      report.ok = false;
      throw error;
    }
  }

  const after = await all("SELECT (SELECT COUNT(*) FROM devices) d, (SELECT COUNT(*) FROM security_alerts) a, (SELECT COUNT(*) FROM organizations) o, (SELECT COUNT(*) FROM users) u");
  check("conservación de filas (devices, alerts, organizations, users)", JSON.stringify(after) === JSON.stringify(report.before), JSON.stringify({ before: report.before, after }));
  const orgOf = async id => (await all("SELECT organization_id o FROM devices WHERE id = ?", id))[0]?.o ?? null;
  check("backfill inequívoco dev-a → org-a", (await orgOf("dev-a")) === "org-a");
  check("backfill inequívoco dev-b → org-b", (await orgOf("dev-b")) === "org-b");
  check("multiempresa queda pendiente (NULL)", (await orgOf("dev-m")) === null);
  const scoped = await all("SELECT id FROM devices WHERE organization_id = ? OR (organization_id IS NULL AND owner_email = ?)", "org-a", "a@a.com");
  check("aislamiento: org-a solo ve sus filas", JSON.stringify(scoped.map(r => r.id)) === JSON.stringify(["dev-a"]), JSON.stringify(scoped));
  const roles = await all("SELECT user_email, role FROM platform_roles");
  check("ADMIN activo → PLATFORM_OWNER", roles.length === 1 && roles[0].role === "PLATFORM_OWNER", JSON.stringify(roles));
  let selfApproval = "accepted";
  try { await run("INSERT INTO platform_access_grants (id, organization_id, platform_actor_email, reason, status, approved_by, approved_at, expires_at) VALUES ('g','org-a','ops@iris','Investigación del incidente IR-77 del cliente','APPROVED','ops@iris','2026-11-30T12:00:00Z','2026-11-30T13:00:00Z')"); } catch (error) { selfApproval = String(error?.message || error); }
  check("CHECK: break-glass autoaprobado rechazado", /CHECK/i.test(selfApproval), selfApproval);

  // Propuesta de triggers: ¿los acepta el D1 de workerd, sentencia por sentencia?
  const proposal = await readFile(path.join(root, "scripts", "e1", "0014_e1_integrity_triggers.proposed.sql"), "utf8");
  for (const statement of split(proposal)) {
    const name = /CREATE TRIGGER `([^`]+)`/.exec(statement)?.[1] || "unknown";
    try { await run(statement); report.triggers.push({ name, accepted: true }); }
    catch (error) { report.triggers.push({ name, accepted: false, error: String(error?.message || error) }); }
  }
  if (report.triggers.every(item => item.accepted)) {
    let moved = "accepted";
    try { await run("UPDATE devices SET organization_id = 'org-b' WHERE id = 'dev-a'"); } catch (error) { moved = String(error?.message || error); }
    report.triggerBehaviour = { moveDeviceBetweenOrgs: moved };
  }
} catch (error) {
  report.ok = false;
  report.fatal = String(error?.message || error);
} finally {
  await mf.dispose();
  report.finishedAt = new Date().toISOString();
  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
process.exit(report.ok ? 0 : 1);
