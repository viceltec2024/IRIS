/**
 * E1 · Comprobaciones estáticas: ninguna lectura de las tablas del SOC sin
 * filtro por organización, sin atajos por ADMIN global y sin cambios en la
 * cadena de auditoría.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = path => readFileSync(join(root, path), "utf8");

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(join(root, dir))) {
    const path = join(dir, name);
    if (statSync(join(root, path)).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

const TENANT_TABLES = ["devices", "securityAlerts", "remediationPlans", "trustedApplications", "responseActions", "incidentStates"];
// Excepciones justificadas:
// - check-in: autenticado por token/código del propio dispositivo; solo consulta SU dispositivo y sus hijos.
// - iris-platform-access: implementa los filtros y la reclamación (filas sin organización del propio usuario).
const ALLOWED = new Set(["app/api/agent/check-in/route.ts", "lib/iris-platform-access.ts"]);

test("toda lectura de tablas del SOC en app/ y lib/ usa un filtro *Scope() por organización", () => {
  const offenders = [];
  for (const file of [...sourceFiles("app"), ...sourceFiles("lib")]) {
    const rel = relative(root, join(root, file)).replaceAll("\\", "/");
    if (ALLOWED.has(rel)) continue;
    const lines = read(file).split("\n");
    lines.forEach((line, index) => {
      for (const table of TENANT_TABLES) {
        if (line.includes(`.from(${table})`) && !/Scope\(/.test(line)) offenders.push(`${rel}:${index + 1}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

test("sin atajos por ADMIN global en el acceso a datos del SOC", () => {
  for (const file of ["app/api/security-state/route.ts", "lib/iris-ask.ts", "lib/iris-dashboard-bootstrap.ts", "lib/iris-agent.ts"]) {
    assert.doesNotMatch(read(file), /role\s*[!=]==\s*"ADMIN"/, file);
  }
});

test("security-state: contexto de organización, límites, matriz por acción y escritura con organization_id", () => {
  const route = read("app/api/security-state/route.ts");
  assert.match(route, /resolveSocContext/);
  assert.equal((route.match(/enforceRateLimit\(`security-state:/g) || []).length, 4, "GET, POST, DELETE y PATCH");
  for (const action of ["application.trust", "device.rotate_code", "device.enroll", "device.delete", "remediation.approve", "alert.update", "incident.decide"]) {
    assert.match(route, new RegExp(`assertTenantAction\\(soc, "${action.replace(".", "\\.")}"`), action);
  }
  assert.match(route, /insert\(devices\)\.values\(\{[^}]*organizationId: orgId/);
  assert.match(route, /breakGlassOrg/);
});

test("check-in: las alertas nuevas heredan la organización de su dispositivo", () => {
  const route = read("app/api/agent/check-in/route.ts");
  assert.match(route, /insert\(securityAlerts\)\.values\(\{[^\n]*organizationId: device\.organizationId \}\)/);
});

test("filtros por organización: forma exacta (organización o legado del propio usuario)", () => {
  const access = read("lib/iris-platform-access.ts");
  for (const [fn, table, owner] of [
    ["deviceScope", "devices", "ownerEmail"],
    ["alertScope", "securityAlerts", "ownerEmail"],
    ["remediationScope", "remediationPlans", "ownerEmail"],
    ["responseActionScope", "responseActions", "actorEmail"],
    ["incidentStateScope", "incidentStates", "updatedBy"],
  ]) {
    const pattern = new RegExp(`function ${fn}\\(ctx: TenantContext\\): SQL \\{\\s*return or\\(eq\\(${table}\\.organizationId, ctx\\.organizationId\\), and\\(isNull\\(${table}\\.organizationId\\), eq\\(${table}\\.${owner}, normalizeEmail\\(ctx\\.email\\)\\)\\)\\)!;`);
    assert.match(access, pattern, fn);
  }
  assert.match(access, /mode === "break_glass" && action !== "soc\.view"/, "break-glass solo lectura en el servidor");
});

test("cadena de auditoría intacta: logAudit y auditEventHash idénticos a main (8df86ae)", () => {
  const src = read("lib/authz.ts");
  const start = src.indexOf("const AUDIT_APPEND_ATTEMPTS");
  const marker = 'return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");\n}\n';
  const end = src.indexOf(marker) + marker.length;
  const hash = createHash("sha256").update(src.slice(start, end)).digest("hex");
  assert.equal(hash, "db2d0f2e2fceb214ccd7d3d2a36afd009d0024a07df256cc1b3dd877d472aa75");
});

test("auditoría: OWNER/ADMIN ven su organización; la administración de plataforma no ve eventos de clientes", () => {
  const authz = read("lib/authz.ts");
  assert.match(authz, /listRecentAudit\(actorEmail: string, scope: \{ organizationId: string; orgRole: string \}/);
  assert.doesNotMatch(authz, /if \(role === "ADMIN"\) return db\.select\(\)\.from\(auditEvents\)\.orderBy/);
  assert.match(authz, /where\(isNull\(auditEvents\.organizationId\)\)/);
});
