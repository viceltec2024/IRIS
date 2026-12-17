// Validador local de Solana con los mismos programas que devnet.
// El Token-2022 que trae solana-test-validator es viejo y no tiene el
// programa "record" que spl-token usa para guardar la prueba de rango; por
// eso se copian (una vez) desde devnet a ~/.iris-security/programas.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RECORD_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, keysHome } from "./core.mjs";
import { ensureDir, ensureKeypair, exec } from "./runner.mjs";

export const LOCAL_PORTS = Object.freeze({ rpc: 18899, faucet: 19900, gossip: 18001, dynamic: "18002-18030" });
export const PROGRAMS = Object.freeze([
  { id: TOKEN_2022_PROGRAM_ID, file: "token-2022.so" },
  { id: RECORD_PROGRAM_ID, file: "spl-record.so" },
]);

export function validatorArgs(programDir, ledgerDir, { reset = true } = {}) {
  const args = [
    ...(reset ? ["--reset"] : []), "--quiet",
    "--ledger", ledgerDir,
    "--rpc-port", String(LOCAL_PORTS.rpc),
    "--faucet-port", String(LOCAL_PORTS.faucet),
    "--gossip-port", String(LOCAL_PORTS.gossip),
    "--dynamic-port-range", LOCAL_PORTS.dynamic,
    "--bind-address", "127.0.0.1",
  ];
  for (const p of PROGRAMS) args.push("--upgradeable-program", p.id, path.join(programDir, p.file), "none");
  return args;
}

export async function ensurePrograms() {
  const dir = ensureDir(process.env.IRIS_SECURITY_PROGRAMS || path.join(keysHome(), "programas"));
  // `program dump` exige un firmante por defecto aunque solo lea; usamos uno de prueba.
  const reader = await ensureKeypair("local", "lector");
  for (const p of PROGRAMS) {
    const file = path.join(dir, p.file);
    if (fs.existsSync(file) && fs.statSync(file).size > 0) continue;
    await exec("solana", ["-u", "https://api.devnet.solana.com", "-k", reader.path, "program", "dump", p.id, file]);
  }
  return dir;
}

async function healthy(url) {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }) });
    return (await r.json()).result === "ok";
  } catch {
    return false;
  }
}

async function waitForRpc(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await healthy(url)) return true;
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error("El validador local no respondió a tiempo.");
}

export async function startLocalValidator({ timeoutMs = 60_000, reset = true } = {}) {
  const url = `http://127.0.0.1:${LOCAL_PORTS.rpc}`;
  if (await healthy(url)) {
    // Ya hay uno corriendo: lo reutilizamos solo si no pidieron reiniciar.
    if (!reset) return { url, stop: () => {}, pid: null, reused: true };
    throw new Error(`Ya hay un validador en ${url}. Páralo antes de crear un token nuevo.`);
  }
  const programDir = await ensurePrograms();
  const ledger = ensureDir(path.join(keysHome(), "ledger"));
  const bin = path.join(os.homedir(), ".local/share/solana/install/active_release/bin");
  const child = spawn("solana-test-validator", validatorArgs(programDir, ledger, { reset }), {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH || ""}` },
    stdio: "ignore",
  });
  await waitForRpc(url, timeoutMs);
  return { url, stop: () => child.kill("SIGTERM"), pid: child.pid };
}
