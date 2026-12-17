// Iris Security — funciones puras (sin red ni disco) para armar comandos de
// spl-token, validar entradas y leer su salida. Todo lo que toca la cadena
// pasa por aquí para poder probarlo sin un validador.
import os from "node:os";
import path from "node:path";

export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ZK_ELGAMAL_PROOF_PROGRAM_ID = "ZkE1Gama1Proof11111111111111111111111111111";
export const RECORD_PROGRAM_ID = "recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5";

export const TOKEN = Object.freeze({
  name: "Iris Security",
  symbol: "IRIS",
  // 6 decimales: las transferencias confidenciales cifran montos de hasta
  // 48 bits (2^48 unidades mínimas), es decir ~281 millones de IRIS por
  // operación con 6 decimales. Con 9 decimales serían solo ~281 mil.
  decimals: 6,
  supply: "1000000000",
  uri: "https://raw.githubusercontent.com/viceltec2024/IRIS/main/iris-security/metadata.json",
});

export const MAX_CONFIDENTIAL_UNITS = 2n ** 48n;

// Solo redes de prueba. Mainnet queda bloqueada a propósito.
export const CLUSTERS = Object.freeze({
  local: { url: "http://127.0.0.1:18899", explorer: "custom&customUrl=http%3A%2F%2F127.0.0.1%3A18899" },
  devnet: { url: "https://api.devnet.solana.com", explorer: "devnet" },
});

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

export function isPubkey(value) {
  return typeof value === "string" && BASE58.test(value.trim());
}

export function isSignature(value) {
  return typeof value === "string" && SIGNATURE.test(value.trim());
}

export function resolveCluster(name) {
  const key = String(name || "local").trim().toLowerCase();
  if (/main|beta|mainnet/.test(key)) {
    throw new Error("Iris Security es solo para devnet o un validador local. Mainnet está bloqueada.");
  }
  const cluster = CLUSTERS[key];
  if (!cluster) throw new Error(`Red desconocida: ${key}. Usa "local" o "devnet".`);
  return { name: key, ...cluster };
}

export function assertTestRpc(url) {
  let host;
  try {
    host = new URL(String(url)).hostname;
  } catch {
    throw new Error("URL de RPC inválida.");
  }
  const local = host === "127.0.0.1" || host === "localhost";
  if (!local && !/(^|\.)devnet\.|devnet/i.test(host)) {
    throw new Error("RPC bloqueado: Iris Security solo opera en devnet o en un validador local.");
  }
  return String(url);
}

export function keysHome(env = process.env) {
  return env.IRIS_SECURITY_HOME || path.join(os.homedir(), ".iris-security");
}

export function clusterDir(clusterName, env = process.env) {
  return path.join(keysHome(env), clusterName);
}

// Las llaves nunca pueden vivir dentro del repositorio (es público).
export function assertKeyOutsideRepo(keyPath, repoRoot) {
  const k = path.resolve(keyPath);
  const r = path.resolve(repoRoot);
  if (k === r || k.startsWith(r + path.sep)) {
    throw new Error("Las llaves no pueden guardarse dentro del repositorio público.");
  }
  return k;
}

// Convierte "1234.5" a unidades mínimas sin pasar por float.
export function toBaseUnits(amount, decimals = TOKEN.decimals) {
  const s = String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("Monto inválido: usa un número positivo, por ejemplo 12.5");
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) throw new Error(`Máximo ${decimals} decimales.`);
  const units = BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
  if (units <= 0n) throw new Error("El monto debe ser mayor que cero.");
  return units;
}

export function validateConfidentialAmount(amount, decimals = TOKEN.decimals) {
  const units = toBaseUnits(amount, decimals);
  if (units >= MAX_CONFIDENTIAL_UNITS) {
    throw new Error("Monto demasiado grande para una operación confidencial (límite de 48 bits).");
  }
  return String(amount).trim();
}

function common(rpcUrl, feePayer) {
  return ["-u", assertTestRpc(rpcUrl), "--program-2022", "--fee-payer", feePayer];
}

// Cada función devuelve el arreglo de argumentos para `spl-token`.
export const cmd = {
  createMint: (rpc, payer) => [
    ...common(rpc, payer), "create-token",
    "--mint-authority", payer,
    "--decimals", String(TOKEN.decimals),
    "--enable-confidential-transfers", "auto",
    "--enable-metadata",
    "--output", "json",
  ],
  initMetadata: (rpc, payer, mint) => [
    ...common(rpc, payer), "initialize-metadata", mint, TOKEN.name, TOKEN.symbol, TOKEN.uri,
    "--mint-authority", payer, "--update-authority", payer,
  ],
  createAccount: (rpc, payer, mint, ownerPubkey) => [
    ...common(rpc, payer), "create-account", mint, "--owner", ownerPubkey,
  ],
  configureConfidential: (rpc, payer, mint, ownerKeypair) => [
    ...common(rpc, payer), "configure-confidential-transfer-account", mint, "--owner", ownerKeypair,
  ],
  mintTo: (rpc, payer, mint, amount, tokenAccount) => [
    ...common(rpc, payer), "mint", mint, String(amount), tokenAccount, "--mint-authority", payer,
  ],
  revoke: (rpc, payer, mint, authorityType) => {
    if (!["mint", "confidential-transfer-mint", "metadata", "metadata-pointer"].includes(authorityType)) {
      throw new Error(`Autoridad no permitida: ${authorityType}`);
    }
    return [...common(rpc, payer), "authorize", mint, authorityType, "--disable", "--authority", payer];
  },
  deposit: (rpc, payer, mint, amount, ownerKeypair) => [
    ...common(rpc, payer), "deposit-confidential-tokens", mint, validateConfidentialAmount(amount), "--owner", ownerKeypair,
  ],
  applyPending: (rpc, payer, mint, ownerKeypair) => [
    ...common(rpc, payer), "apply-pending-balance", mint, "--owner", ownerKeypair,
  ],
  confidentialTransfer: (rpc, payer, mint, amount, recipientWallet, ownerKeypair) => {
    if (!isPubkey(recipientWallet)) throw new Error("Dirección de destino inválida.");
    return [
      ...common(rpc, payer), "transfer", mint, validateConfidentialAmount(amount), recipientWallet,
      // El destinatario no necesita SOL: su cuenta de token ya existe y la renta la pagó la autoridad.
      "--confidential", "--allow-unfunded-recipient", "--owner", ownerKeypair, "--output", "json",
    ];
  },
  withdraw: (rpc, payer, mint, amount, ownerKeypair) => [
    ...common(rpc, payer), "withdraw-confidential-tokens", mint, validateConfidentialAmount(amount), "--owner", ownerKeypair,
  ],
  balanceDecrypt: (rpc, mint, ownerKeypair) => [
    "-u", assertTestRpc(rpc), "--program-2022", "balance", mint, "--owner", ownerKeypair, "--decrypt",
  ],
  display: (rpc, mint) => ["-u", assertTestRpc(rpc), "--program-2022", "display", mint, "--output", "json"],
  ataAddress: (rpc, mint, ownerPubkey) => [
    "-u", assertTestRpc(rpc), "--program-2022", "address", "--token", mint, "--owner", ownerPubkey, "--verbose",
  ],
};

export function parseJsonOutput(stdout) {
  const start = stdout.indexOf("{");
  if (start < 0) throw new Error("spl-token no devolvió JSON.");
  return JSON.parse(stdout.slice(start));
}

export function parseCreateMint(stdout) {
  const out = parseJsonOutput(stdout).commandOutput || {};
  if (!isPubkey(out.address)) throw new Error("No se encontró la dirección del mint.");
  return { mint: out.address, signature: out.transactionData?.signature || null };
}

export function parseSignature(stdout) {
  const m = stdout.match(/Signature:\s*([1-9A-HJ-NP-Za-km-z]{64,90})/);
  return m ? m[1] : null;
}

// Salida de `transfer --confidential --output json`: lista de transacciones
// (pruebas de rango/igualdad/validez + la transferencia en sí).
export function parseConfidentialTransfer(stdout) {
  const data = parseJsonOutput(stdout);
  const list = [];
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === "object") {
      if (typeof node.signature === "string") list.push({ label: node.transaction || "", signature: node.signature });
      Object.values(node).forEach(walk);
    }
  })(data);
  const main = list.find((t) => /^transfer|confidential transfer|transferencia/i.test(t.label) && !/proof/i.test(t.label))
    || list.find((t) => !/proof|record|context/i.test(t.label))
    || list[list.length - 1];
  return { transactions: list, transferSignature: main ? main.signature : null };
}

export function parseAta(stdout) {
  const m = stdout.match(/Associated token address:\s*([1-9A-HJ-NP-Za-km-z]{32,44})/);
  if (!m) throw new Error("No se encontró la cuenta de token asociada.");
  return m[1];
}

export function parseDecryptedBalance(stdout) {
  const num = (label) => {
    const m = stdout.match(new RegExp(`${label}:\\s*([0-9.]+)`));
    return m ? m[1] : null;
  };
  const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim() || "";
  return {
    public: /^[0-9.]+$/.test(firstLine) ? firstLine : null,
    pending: num("Decrypted Pending Balance"),
    available: num("Decrypted Available Balance"),
  };
}

// `display --output json` del mint: confirmamos que nadie conserva poderes.
export function auditMint(displayJson) {
  const d = typeof displayJson === "string" ? parseJsonOutput(displayJson) : displayJson;
  const mintAuthority = d.mintAuthority ?? null;
  const freezeAuthority = d.freezeAuthority ?? null;
  const exts = Array.isArray(d.extensions) ? d.extensions : [];
  const ct = exts.find((e) => /confidentialTransferMint/i.test(e.extension || ""));
  const ctState = ct?.state || {};
  const meta = exts.find((e) => e.extension === "tokenMetadata")?.state || null;
  const pointer = exts.find((e) => e.extension === "metadataPointer")?.state || null;
  return {
    supply: d.supply ?? null,
    decimals: d.decimals ?? null,
    mintAuthority,
    freezeAuthority,
    confidentialTransfers: Boolean(ct),
    autoApprove: ctState.autoApproveNewAccounts ?? null,
    confidentialAuthority: ctState.authority ?? null,
    auditor: ctState.auditorElgamalPubkey ?? null,
    name: meta?.name ?? null,
    symbol: meta?.symbol ?? null,
    metadataAuthority: meta ? meta.updateAuthority ?? null : null,
    metadataPointerAuthority: pointer ? pointer.authority ?? null : null,
    fixedSupply: mintAuthority === null,
    noFreeze: freezeAuthority === null,
    ok: mintAuthority === null && freezeAuthority === null && Boolean(ct)
      && (ctState.authority ?? null) === null
      && (meta ? (meta.updateAuthority ?? null) === null : true)
      && (pointer ? (pointer.authority ?? null) === null : true),
  };
}

export function explorerTx(signature, clusterName) {
  const c = resolveCluster(clusterName);
  return `https://explorer.solana.com/tx/${signature}?cluster=${c.explorer}`;
}

export function explorerAddress(address, clusterName) {
  const c = resolveCluster(clusterName);
  return `https://explorer.solana.com/address/${address}?cluster=${c.explorer}`;
}

// Nunca devolver al navegador ni a los registros nada que parezca un secreto.
const SECRET_PATTERNS = [
  /\[\s*\d{1,3}(\s*,\s*\d{1,3}){31,}\s*\]/g, // keypair JSON de Solana
];
export function redact(text) {
  let s = String(text ?? "");
  for (const p of SECRET_PATTERNS) s = s.replace(p, "[oculto]");
  return s.replace(new RegExp(`${os.homedir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\.iris-security/[^\\s"']*`, "g"), "~/.iris-security/…");
}
