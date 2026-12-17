// Prueba de integración REAL contra solana-test-validator (127.0.0.1:18899).
// No corre en CI (no hay Solana CLI allí). Úsala con:
//   npm run iris-security:integracion
// Usa una carpeta temporal para las llaves, así no pisa tu estado.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const bin = path.join(os.homedir(), ".local/share/solana/install/active_release/bin");
let hasSolana = false;
try {
  execFileSync(path.join(bin, "solana-test-validator"), ["--version"], { stdio: "ignore" });
  hasSolana = true;
} catch {
  hasSolana = false;
}

test("crea Iris Security en un validador local y hace una transferencia confidencial", { skip: !hasSolana && "falta solana-test-validator", timeout: 300_000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "iris-security-it-"));
  process.env.IRIS_SECURITY_HOME = home;
  process.env.IRIS_SECURITY_PROGRAMS ||= path.join(os.homedir(), ".iris-security", "programas");
  const { startLocalValidator } = await import("../lib/validator.mjs");
  const { createIrisSecurity } = await import("../lib/flow.mjs");
  const { makeOps } = await import("../lib/ops.mjs");
  const runner = await import("../lib/runner.mjs");
  const v = await startLocalValidator();
  try {
    const deps = { splToken: runner.splToken, solana: runner.solana, ensureKeypair: runner.ensureKeypair, saveState: runner.saveState };
    const state = await createIrisSecurity(deps, { cluster: "local" });

    // El mint quedó sin ninguna autoridad y con el suministro completo.
    assert.equal(state.audit.ok, true);
    assert.equal(state.audit.mintAuthority, null);
    assert.equal(state.audit.freezeAuthority, null);
    assert.equal(state.audit.confidentialAuthority, null);
    assert.equal(state.audit.supply, "1000000000000000");
    assert.equal(state.audit.symbol, "IRIS");

    // Bob ve 1234.5 al descifrar; alice tiene 10000 - 1234.5 en su saldo cifrado.
    assert.equal(state.balances.bob.available, "1234.5");
    assert.equal(state.balances.alice.available, "8765.5");
    assert.match(state.signatures.confidentialTransfer, /^[1-9A-HJ-NP-Za-km-z]{64,90}$/);

    // El monto NO aparece en claro en la transacción de transferencia.
    const tx = JSON.parse(execFileSync(path.join(bin, "solana"), ["-u", v.url, "confirm", "-v", state.signatures.confidentialTransfer, "--output", "json"], { encoding: "utf8" }));
    const raw = JSON.stringify(tx);
    assert.ok(!raw.includes("1234500000"), "el monto en unidades mínimas no debe verse");
    assert.ok(!/"uiAmount(String)?":\s*"?1234\.5/.test(raw), "el monto no debe verse como transferencia pública");

    // Ida y vuelta desde las operaciones de la página.
    const ops = makeOps(deps, state);
    await ops.enviar("bob", "alice", "34.5");
    await ops.aplicar("alice");
    assert.equal((await ops.saldo("alice")).available, "8800");
    assert.equal((await ops.saldo("bob")).available, "1200");

    // Volver a emitir debe fallar: la autoridad de emisión ya no existe.
    const payer = (await runner.ensureKeypair("local", "autoridad")).path;
    await assert.rejects(runner.splToken(["-u", v.url, "--program-2022", "--fee-payer", payer, "mint", state.mint, "1", state.tokenAccounts.alice, "--mint-authority", payer]));

    // Las llaves quedaron con permisos 600 fuera del repo.
    for (const f of ["autoridad", "alice", "bob"]) {
      const st = fs.statSync(path.join(home, "local", `${f}.json`));
      assert.equal(st.mode & 0o777, 0o600);
    }
  } finally {
    v.stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
