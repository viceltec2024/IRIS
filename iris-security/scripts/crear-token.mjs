#!/usr/bin/env node
// Uso: node iris-security/scripts/crear-token.mjs [--red local|devnet]
// Crea Iris Security (IRIS) y hace una transferencia confidencial de prueba.
import { createIrisSecurity } from "../lib/flow.mjs";
import { ensureKeypair, saveState, solana, splToken, statePath } from "../lib/runner.mjs";
import { startLocalValidator } from "../lib/validator.mjs";

const argv = process.argv.slice(2);
const i = argv.indexOf("--red");
const red = i >= 0 && argv[i + 1] ? argv[i + 1] : "local";
const mantener = argv.includes("--mantener-validador");

let validator = null;
// Si nos paran (Ctrl+C o kill), apagar también el validador que arrancamos.
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    if (validator) validator.stop();
    process.exit(130);
  });
}
try {
  if (red === "local") {
    console.log("Arrancando el validador local (127.0.0.1:18899)…");
    validator = await startLocalValidator();
  }
  const state = await createIrisSecurity(
    { splToken, solana, ensureKeypair, saveState },
    { cluster: red, log: (m) => console.log(m) },
  );
  console.log("\nListo ✔");
  console.log(`Mint:        ${state.mint}`);
  console.log(`Explorer:    ${state.links.mint}`);
  console.log(`Transferencia confidencial: ${state.signatures.confidentialTransfer}`);
  console.log(`Explorer:    ${state.links.confidentialTransfer}`);
  console.log(`Saldo cifrado de bob (descifrado con su llave): ${state.balances.bob.available}`);
  console.log(`Auditoría del mint: ${state.audit.ok ? "sin autoridades, suministro fijo" : "REVISAR"}`);
  console.log(`Estado público guardado en ${statePath(red)}`);
  if (validator && mantener) {
    console.log("\nEl validador local sigue corriendo (Ctrl+C para parar).");
    await new Promise(() => {});
  }
} catch (error) {
  console.error(`\n✖ ${error.message}`);
  process.exitCode = 1;
} finally {
  if (validator && !mantener) validator.stop();
}
