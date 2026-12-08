// Pruebas unitarias de Iris Security (sin red ni validador).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import test from "node:test";
import {
  MAX_CONFIDENTIAL_UNITS, TOKEN, assertKeyOutsideRepo, assertTestRpc, auditMint, cmd, explorerTx,
  isPubkey, parseAta, parseConfidentialTransfer, parseCreateMint, parseDecryptedBalance, parseSignature,
  redact, resolveCluster, toBaseUnits, validateConfidentialAmount,
} from "../iris-security/lib/core.mjs";
import { ACCOUNTS, REVOKED_AUTHORITIES, createIrisSecurity, fund } from "../iris-security/lib/flow.mjs";
import { makeOps } from "../iris-security/lib/ops.mjs";
import { validatorArgs } from "../iris-security/lib/validator.mjs";
import { createServer, resolvePort } from "../iris-security/web/server.mjs";

const MINT = "J8Uu6mQ7Gv7DyXFy7kgecFXX9pstJYaA2ZyASGLWnF4x";
const BOB = "8SkjmaoZYC2HsdiddXQy49tW4EbvJ7y3DzcBmUBuS3KL";
const SIG = "TUeGh1yYvb44nfXmazHizW5S9rYh2FnCCRzGaEtpWFbnF73mJnwJbeNb28NeqruSgfWSMRgmBeag9n6oS4pnwFr";
const LOCAL = "http://127.0.0.1:18899";

test("el token se llama Iris Security, ticker IRIS, con suministro fijo de mil millones", () => {
  assert.equal(TOKEN.name, "Iris Security");
  assert.equal(TOKEN.symbol, "IRIS");
  assert.equal(TOKEN.supply, "1000000000");
  // El suministro cabe en u64 con los decimales elegidos.
  assert.ok(toBaseUnits(TOKEN.supply) < 2n ** 64n);
});

test("mainnet está bloqueada: solo local o devnet", () => {
  assert.equal(resolveCluster("local").url, LOCAL);
  assert.equal(resolveCluster("devnet").url, "https://api.devnet.solana.com");
  assert.throws(() => resolveCluster("mainnet-beta"), /Mainnet está bloqueada/);
  assert.throws(() => resolveCluster("testnet"), /Red desconocida/);
  assert.throws(() => assertTestRpc("https://api.mainnet-beta.solana.com"), /bloqueado/);
  assert.throws(() => assertTestRpc("https://mainnet.helius-rpc.com/?api-key=x"), /bloqueado/);
  assert.throws(() => cmd.display("https://api.mainnet-beta.solana.com", MINT), /bloqueado/);
  assert.equal(assertTestRpc("https://api.devnet.solana.com"), "https://api.devnet.solana.com");
  assert.equal(assertTestRpc("http://localhost:8899"), "http://localhost:8899");
});

test("el mint se crea con transferencias confidenciales y SIN autoridad de congelamiento", () => {
  const args = cmd.createMint(LOCAL, "/k/autoridad.json");
  assert.ok(args.includes("--program-2022"));
  const i = args.indexOf("--enable-confidential-transfers");
  assert.equal(args[i + 1], "auto");
  assert.ok(!args.includes("--enable-freeze"));
  assert.ok(!args.some((a) => /freeze/i.test(a)));
  assert.equal(args[args.indexOf("--decimals") + 1], String(TOKEN.decimals));
});

test("solo se pueden revocar autoridades conocidas, siempre con --disable", () => {
  for (const t of REVOKED_AUTHORITIES) {
    const args = cmd.revoke(LOCAL, "/k/a.json", MINT, t);
    assert.ok(args.includes("--disable"));
    assert.equal(args[args.indexOf("authorize") + 2], t);
  }
  assert.throws(() => cmd.revoke(LOCAL, "/k/a.json", MINT, "freeze"), /no permitida/);
  assert.throws(() => cmd.revoke(LOCAL, "/k/a.json", MINT, "owner"), /no permitida/);
});

test("montos: sin floats, máximo de decimales y límite confidencial de 48 bits", () => {
  assert.equal(toBaseUnits("1234.5"), 1_234_500_000n);
  assert.equal(toBaseUnits("0.000001"), 1n);
  assert.throws(() => toBaseUnits("0.0000001"), /Máximo 6 decimales/);
  assert.throws(() => toBaseUnits("-1"), /Monto inválido/);
  assert.throws(() => toBaseUnits("1e9"), /Monto inválido/);
  assert.throws(() => toBaseUnits("0"), /mayor que cero/);
  assert.equal(validateConfidentialAmount("281474976"), "281474976");
  assert.ok(toBaseUnits("281474977") >= MAX_CONFIDENTIAL_UNITS);
  assert.throws(() => validateConfidentialAmount("281474977"), /48 bits/);
  assert.throws(() => cmd.confidentialTransfer(LOCAL, "/p", MINT, "1", "no-es-una-direccion", "/o"), /Dirección/);
  const t = cmd.confidentialTransfer(LOCAL, "/p", MINT, "1.5", BOB, "/o");
  assert.ok(t.includes("--confidential"));
  assert.ok(t.includes("--allow-unfunded-recipient"));
});

test("lee la salida de spl-token", () => {
  assert.deepEqual(
    parseCreateMint(`{"commandName":"CreateToken","commandOutput":{"address":"${MINT}","decimals":6,"transactionData":{"signature":"${SIG}"}}}`),
    { mint: MINT, signature: SIG },
  );
  assert.throws(() => parseCreateMint("{}"), /mint/);
  assert.equal(parseSignature(`\nSignature: ${SIG}\n`), SIG);
  assert.equal(parseSignature("nada"), null);
  assert.equal(parseAta(`Wallet address: ${BOB}\nAssociated token address: ${MINT}\n`), MINT);
  assert.deepEqual(parseDecryptedBalance("999990000\n    Decrypted Pending Balance: 0\n    Decrypted Available Balance: 8765.5\n"), {
    public: "999990000", pending: "0", available: "8765.5",
  });
  const labels = ["create equality proof context", "create range proof record 1", "create range proof context", "confidential transfer", "close range proof record"];
  const out = JSON.stringify({ commandOutput: labels.map((l, i) => ({ transaction: l, signature: SIG.slice(0, 80) + i })) });
  const r = parseConfidentialTransfer(out);
  assert.equal(r.transactions.length, 5);
  assert.equal(r.transferSignature, SIG.slice(0, 80) + "3");
});

test("la auditoría del mint exige cero autoridades", () => {
  const good = {
    supply: "1000000000000000", decimals: 6, mintAuthority: null, freezeAuthority: null,
    extensions: [
      { extension: "confidentialTransferMint", state: { authority: null, autoApproveNewAccounts: true, auditorElgamalPubkey: null } },
      { extension: "metadataPointer", state: { authority: null, metadataAddress: MINT } },
      { extension: "tokenMetadata", state: { updateAuthority: null, name: "Iris Security", symbol: "IRIS" } },
    ],
  };
  const a = auditMint(good);
  assert.equal(a.ok, true);
  assert.equal(a.symbol, "IRIS");
  assert.equal(auditMint({ ...good, mintAuthority: BOB }).ok, false);
  assert.equal(auditMint({ ...good, freezeAuthority: BOB }).ok, false);
  const ctAuth = structuredClone(good);
  ctAuth.extensions[0].state.authority = BOB;
  assert.equal(auditMint(ctAuth).ok, false);
  assert.equal(auditMint({ ...good, extensions: [] }).ok, false);
  assert.equal(auditMint(JSON.stringify(good)).ok, true);
});

test("las llaves nunca viven dentro del repositorio", () => {
  assert.throws(() => assertKeyOutsideRepo("/repo/iris-security/alice.json", "/repo"), /repositorio público/);
  assert.equal(assertKeyOutsideRepo("/home/box/.iris-security/local/alice.json", "/repo"), "/home/box/.iris-security/local/alice.json");
});

test("redact oculta keypairs y rutas de llaves", () => {
  const kp = JSON.stringify(Array.from({ length: 64 }, (_, i) => i));
  assert.doesNotMatch(redact(`error ${kp}`), /\d+,\d+,\d+/);
  assert.match(redact(`${process.env.HOME}/.iris-security/local/alice.json`), /~\/\.iris-security\/…/);
});

test("enlaces del Explorer de devnet", () => {
  assert.equal(explorerTx(SIG, "devnet"), `https://explorer.solana.com/tx/${SIG}?cluster=devnet`);
  assert.throws(() => explorerTx(SIG, "mainnet"), /bloqueada/);
});

// Ejecutor falso: responde como spl-token y registra el orden de comandos.
function fakeDeps({ airdropFails = false, lamports = 0 } = {}) {
  const calls = [];
  let n = 0;
  const sig = () => SIG.slice(0, 80) + String(n++).padStart(4, "1").replace(/0/g, "1");
  const display = JSON.stringify({
    supply: "1000000000000000", decimals: 6, mintAuthority: null, freezeAuthority: null,
    extensions: [
      { extension: "confidentialTransferMint", state: { authority: null, autoApproveNewAccounts: true, auditorElgamalPubkey: null } },
      { extension: "metadataPointer", state: { authority: null } },
      { extension: "tokenMetadata", state: { updateAuthority: null, name: "Iris Security", symbol: "IRIS" } },
    ],
  });
  return {
    calls,
    saved: null,
    async ensureKeypair(cluster, label) {
      return { path: `/tmp/fake/${cluster}/${label}.json`, pubkey: label === "bob" ? BOB : "8rSHz2zy5saLb95DAYrTU7fNF6qkq2jCobpevn5AAXGj" };
    },
    async solana(args) {
      calls.push(["solana", ...args]);
      if (args.includes("balance")) return { stdout: `${lamports} lamports\n` };
      if (args.includes("airdrop") && airdropFails) throw new Error("rate limit");
      return { stdout: `Signature: ${sig()}\n` };
    },
    async splToken(args) {
      calls.push(["spl-token", ...args]);
      const sub = args.find((a) => /^[a-z]+(-[a-z]+)*$/.test(a) && !["auto"].includes(a));
      if (args.includes("create-token")) return { stdout: JSON.stringify({ commandOutput: { address: MINT, transactionData: { signature: sig() } } }) };
      if (args.includes("address")) return { stdout: `Associated token address: ${MINT}\n` };
      if (args.includes("transfer")) return { stdout: JSON.stringify({ commandOutput: [{ transaction: "create range proof context", signature: sig() }, { transaction: "confidential transfer", signature: sig() }] }) };
      if (args.includes("balance")) return { stdout: "0\n  Decrypted Pending Balance: 0\n  Decrypted Available Balance: 1234.5\n" };
      if (args.includes("display")) return { stdout: display };
      return { stdout: `${sub}\nSignature: ${sig()}\n` };
    },
    saveState(cluster, state) { this.saved = { cluster, state }; },
  };
}

test("el flujo completo: crea, emite, revoca la emisión DESPUÉS de emitir y transfiere en privado", async () => {
  const deps = fakeDeps();
  const state = await createIrisSecurity(deps, { cluster: "local" });
  const spl = deps.calls.filter((c) => c[0] === "spl-token").map((c) => c.slice(1));
  const idx = (pred) => spl.findIndex(pred);
  const mintIdx = idx((a) => a.includes("mint") && a[a.indexOf("--fee-payer") + 2] === "mint");
  const revokeMintIdx = idx((a) => a.includes("authorize") && a.includes("mint") && a.includes("--disable") && a[a.indexOf("authorize") + 2] === "mint");
  const transferIdx = idx((a) => a.includes("--confidential"));
  assert.ok(mintIdx >= 0 && revokeMintIdx > mintIdx, "la autoridad de emisión se revoca después de emitir");
  assert.ok(transferIdx > revokeMintIdx, "la transferencia de prueba ocurre con el suministro ya fijo");
  assert.equal(spl.filter((a) => a.includes("configure-confidential-transfer-account")).length, ACCOUNTS.length);
  assert.ok(!spl.some((a) => a.includes("--enable-freeze")));
  assert.ok(spl.every((a) => a[a.indexOf("-u") + 1] === LOCAL));
  assert.equal(state.mint, MINT);
  assert.equal(state.audit.ok, true);
  assert.ok(state.signatures.confidentialTransfer);
  assert.match(state.links.confidentialTransfer, /explorer\.solana\.com\/tx\//);
  assert.equal(state.balances.bob.available, "1234.5");
  assert.equal(deps.saved.cluster, "local");
  // El estado guardado no contiene rutas de llaves ni secretos.
  assert.doesNotMatch(JSON.stringify(state), /\/tmp\/fake|autoridad\.json/);
});

test("si el faucet de devnet falla, explica a quién cargar SOL de prueba", async () => {
  const deps = fakeDeps({ airdropFails: true });
  await assert.rejects(fund(deps, resolveCluster("devnet"), { autoridad: { pubkey: BOB } }), (e) => {
    assert.equal(e.code, "FAUCET_LIMIT");
    assert.match(e.message, /faucet\.solana\.com/);
    assert.match(e.message, new RegExp(BOB));
    return true;
  });
  const rich = fakeDeps({ lamports: 5_000_000_000 });
  await fund(rich, resolveCluster("devnet"), { autoridad: { pubkey: BOB }, alice: { pubkey: BOB } });
  assert.ok(!rich.calls.some((c) => c.includes("airdrop")));
});

test("operaciones de la página: solo cuentas de prueba conocidas", async () => {
  const deps = fakeDeps();
  const ops = makeOps(deps, { mint: MINT, cluster: "local", rpc: LOCAL });
  assert.equal((await ops.saldo("bob")).available, "1234.5");
  await assert.rejects(ops.saldo("../../etc/passwd"), /Cuenta desconocida/);
  const r = await ops.enviar("alice", "bob", "1");
  assert.ok(r.firma);
  await assert.rejects(ops.enviar("alice", "no-valida", "1"), /Destino inválido/);
  assert.throws(() => makeOps(deps, null), /Todavía no hay token/);
});

test("validador local: puertos del validador en 127.0.0.1 y programas de devnet", () => {
  const args = validatorArgs("/p", "/l");
  assert.equal(args[args.indexOf("--bind-address") + 1], "127.0.0.1");
  assert.ok(args.includes("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"));
  assert.ok(args.includes("recr1L3PCGKLbckBqMNcJhuuyU1zgo8nBhfLVsJNwr5"));
  assert.ok(args.includes("--reset"));
  assert.ok(!validatorArgs("/p", "/l", { reset: false }).includes("--reset"));
});

test("servidor local: puertos reservados, origen y estado público", async () => {
  assert.equal(resolvePort(undefined), 8799);
  assert.throws(() => resolvePort("8787"), /reservado/);
  assert.throws(() => resolvePort("80"), /inválido/);
  const deps = fakeDeps();
  const state = { mint: MINT, cluster: "local", rpc: LOCAL, token: TOKEN, wallets: {}, tokenAccounts: {}, signatures: {}, audit: { ok: true }, links: {}, balances: { secret: 1 } };
  const server = createServer({ loadState: () => state, deps });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const html = await fetch(`${base}/`);
    assert.equal(html.status, 200);
    assert.match(await html.text(), /NO oculta quién envía ni quién recibe/);
    const estado = await (await fetch(`${base}/api/estado`)).json();
    assert.equal(estado.listo, true);
    assert.equal(estado.balances, undefined);
    const saldo = await (await fetch(`${base}/api/saldo?cuenta=bob`)).json();
    assert.equal(saldo.available, "1234.5");
    const evil = await fetch(`${base}/api/enviar`, { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" });
    assert.equal(evil.status, 403);
    const bad = await fetch(`${base}/api/enviar`, { method: "POST", body: JSON.stringify({ de: "alice", para: "bob", monto: "-5" }) });
    assert.equal(bad.status, 400);
    const ok = await (await fetch(`${base}/api/enviar`, { method: "POST", body: JSON.stringify({ de: "alice", para: "bob", monto: "2" }) })).json();
    assert.ok(ok.firma);
  } finally {
    server.close();
  }
});

test("el repo ignora llaves y no tiene keypairs de Solana versionados", () => {
  const ignore = fs.readFileSync(new URL("../.gitignore", import.meta.url), "utf8");
  assert.match(ignore, /\.iris-security/);
  assert.match(ignore, /\*keypair\*\.json/);
  let files = [];
  try {
    files = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter((f) => f.endsWith(".json"));
  } catch {
    return; // sin git (por ejemplo, un tarball): nada que revisar
  }
  for (const f of files) {
    if (!fs.existsSync(f) || fs.statSync(f).size > 2000) continue;
    const body = fs.readFileSync(f, "utf8").trim();
    assert.ok(!/^\[\s*\d{1,3}(\s*,\s*\d{1,3}){63}\s*\]$/.test(body), `${f} parece un keypair de Solana`);
  }
  assert.ok(isPubkey(MINT));
});
