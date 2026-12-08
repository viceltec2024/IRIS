// Iris Security — ejecuta solana / spl-token sin shell (execFile) y maneja
// las llaves de prueba fuera del repositorio, con permisos 600.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { assertKeyOutsideRepo, clusterDir, redact } from "./core.mjs";

const run = promisify(execFile);
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function solanaEnv() {
  const bin = path.join(os.homedir(), ".local/share/solana/install/active_release/bin");
  return { ...process.env, PATH: `${bin}:${process.env.PATH || ""}`, NO_COLOR: "1" };
}

export async function exec(binary, args, { timeoutMs = 180_000 } = {}) {
  try {
    const { stdout, stderr } = await run(binary, args, { env: solanaEnv(), timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    return { stdout: String(stdout), stderr: String(stderr) };
  } catch (error) {
    const detail = redact(`${error.stdout || ""}\n${error.stderr || ""}`.trim()).slice(-1500);
    // Nombre del subcomando (create-token, transfer…), nunca una ruta de llave.
    const sub = args.find((a) => /^[a-z]+(-[a-z]+)*$/.test(a) && !["auto", "json", "none"].includes(a)) || "";
    const err = new Error(`${binary} ${sub} falló: ${detail || redact(error.message)}`);
    err.cause = error;
    throw err;
  }
}

export const splToken = (args, opts) => exec("spl-token", args, opts);
export const solana = (args, opts) => exec("solana", args, opts);

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  return dir;
}

// Crea (si no existe) un keypair de prueba y devuelve { path, pubkey }.
// La llave privada nunca se imprime ni se lee aquí: solo la ruta.
export async function ensureKeypair(clusterName, label) {
  if (!/^[a-z0-9-]{1,32}$/.test(label)) throw new Error("Nombre de llave inválido.");
  const dir = ensureDir(clusterDir(clusterName));
  const file = assertKeyOutsideRepo(path.join(dir, `${label}.json`), REPO_ROOT);
  if (!fs.existsSync(file)) {
    await exec("solana-keygen", ["new", "--no-bip39-passphrase", "--silent", "--outfile", file]);
  }
  fs.chmodSync(file, 0o600);
  const { stdout } = await exec("solana-keygen", ["pubkey", file]);
  return { path: file, pubkey: stdout.trim() };
}

export function statePath(clusterName) {
  return path.join(clusterDir(clusterName), "estado.json");
}

// El estado solo guarda datos públicos (direcciones y firmas).
export function saveState(clusterName, state) {
  ensureDir(clusterDir(clusterName));
  const file = statePath(clusterName);
  fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  return file;
}

export function loadState(clusterName) {
  const file = statePath(clusterName);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
