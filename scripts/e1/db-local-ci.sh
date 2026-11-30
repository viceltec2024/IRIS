#!/usr/bin/env bash
# E1 · Ejecuta `npm run db:local` como en local: arranca el servidor de
# desarrollo (Miniflare), aplica las migraciones con el script oficial y vuelca
# el esquema resultante. Salida en artifacts/db-local.txt.
set -uo pipefail
mkdir -p artifacts
out=artifacts/db-local.txt
: > "$out"
export IRIS_DEV_SKIP_STEPUP=1 IRIS_DEV_EMAIL=owner@iris.local IRIS_OWNER_EMAIL=owner@iris.local
( npm run dev > artifacts/dev-server.log 2>&1 & echo $! > artifacts/dev.pid )
echo "== npm run db:local" >> "$out"
SITES_DEV_READY_TIMEOUT_MS=180000 timeout 240 npm run db:local >> "$out" 2>&1
status=$?
echo "exit=$status" >> "$out"
echo "== esquema en el D1 local de Miniflare" >> "$out"
node --experimental-sqlite -e '
  const { DatabaseSync } = require("node:sqlite");
  const fs = require("node:fs");
  const dir = ".wrangler/state/v3/d1/miniflare-D1DatabaseObject";
  const file = fs.existsSync(dir) ? fs.readdirSync(dir).find(f => f.endsWith(".sqlite")) : null;
  if (!file) { console.log("sin archivo D1 local"); process.exit(0); }
  const db = new DatabaseSync(`${dir}/${file}`, { readOnly: true });
  const q = s => db.prepare(s).all();
  console.log("migraciones:", q("SELECT tag FROM _local_migrations ORDER BY rowid").map(r => r.tag).join(", "));
  for (const t of ["devices","security_alerts","remediation_plans","trusted_applications","response_actions","incident_states"]) {
    console.log(t, "organization_id:", q(`PRAGMA table_info(${t})`).some(c => c.name === "organization_id"));
  }
  console.log("tablas nuevas:", q("SELECT name FROM sqlite_master WHERE type=\"table\" AND name LIKE \"platform_%\"").map(r => r.name).join(", "));
' >> "$out" 2>&1
kill "$(cat artifacts/dev.pid)" 2>/dev/null || true
cat "$out"
exit $status
