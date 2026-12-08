// Iris Security — flujo completo: mint Token-2022 con transferencias
// confidenciales, cuentas, emisión, revocación de autoridades y una
// transferencia confidencial de prueba. Las dependencias se inyectan para
// poder probarlo con un ejecutor falso.
import {
  TOKEN, auditMint, cmd, explorerAddress, explorerTx, parseAta, parseConfidentialTransfer,
  parseCreateMint, parseDecryptedBalance, parseSignature, resolveCluster,
} from "./core.mjs";

export const ACCOUNTS = Object.freeze(["alice", "bob"]);
export const DEMO = Object.freeze({ deposit: "10000", transfer: "1234.5" });
export const REVOKED_AUTHORITIES = Object.freeze(["confidential-transfer-mint", "metadata", "metadata-pointer", "mint"]);

// Solo la autoridad paga comisiones y rentas (~0.03 SOL por corrida completa);
// alice y bob firman pero no pagan, así que no necesitan SOL.
const MIN_LAMPORTS = { autoridad: 200_000_000, alice: 0, bob: 0 };

async function lamports(deps, rpc, pubkey) {
  const { stdout } = await deps.solana(["-u", rpc, "balance", pubkey, "--lamports"]);
  return Number(stdout.trim().split(/\s+/)[0]) || 0;
}

export async function fund(deps, cluster, wallets, log = () => {}) {
  const missing = [];
  for (const [label, w] of Object.entries(wallets)) {
    const need = MIN_LAMPORTS[label] ?? 0;
    if (need <= 0) continue;
    if ((await lamports(deps, cluster.url, w.pubkey)) >= need) continue;
    const sol = cluster.name === "local" ? "5" : "1";
    try {
      log(`Pidiendo ${sol} SOL de prueba para ${label}…`);
      await deps.solana(["-u", cluster.url, "airdrop", sol, w.pubkey]);
    } catch {
      missing.push({ label, pubkey: w.pubkey, sol: need / 1e9 });
    }
  }
  if (missing.length) {
    const lines = missing.map((m) => `  ${m.label}: ${m.pubkey} (necesita ~${m.sol} SOL)`).join("\n");
    const err = new Error(
      `El faucet de ${cluster.name} rechazó el airdrop (el faucet por RPC de devnet está cerrado o limitado). Carga SOL de prueba en https://faucet.solana.com a esta dirección y vuelve a correr el comando:\n${lines}`,
    );
    err.code = "FAUCET_LIMIT";
    err.missing = missing;
    throw err;
  }
}

export async function createIrisSecurity(deps, { cluster: clusterName = "local", rpcUrl, log = () => {} } = {}) {
  const cluster = resolveCluster(clusterName);
  if (rpcUrl) cluster.url = rpcUrl;
  const rpc = cluster.url;
  const k = {
    autoridad: await deps.ensureKeypair(cluster.name, "autoridad"),
    alice: await deps.ensureKeypair(cluster.name, "alice"),
    bob: await deps.ensureKeypair(cluster.name, "bob"),
  };
  const payer = k.autoridad.path;
  const sigs = {};

  await fund(deps, cluster, k, log);

  log("Creando el mint Token-2022 con transferencias confidenciales…");
  const created = parseCreateMint((await deps.splToken(cmd.createMint(rpc, payer))).stdout);
  const mint = created.mint;
  sigs.createMint = created.signature;

  log("Guardando nombre y ticker en los metadatos…");
  sigs.metadata = parseSignature((await deps.splToken(cmd.initMetadata(rpc, payer, mint))).stdout);

  const tokenAccounts = {};
  for (const label of ACCOUNTS) {
    log(`Creando la cuenta de ${label} y su llave ElGamal…`);
    await deps.splToken(cmd.createAccount(rpc, payer, mint, k[label].pubkey));
    await deps.splToken(cmd.configureConfidential(rpc, payer, mint, k[label].path));
    tokenAccounts[label] = parseAta((await deps.splToken(cmd.ataAddress(rpc, mint, k[label].pubkey))).stdout);
  }

  log(`Emitiendo ${TOKEN.supply} ${TOKEN.symbol} a alice…`);
  sigs.mintSupply = parseSignature((await deps.splToken(cmd.mintTo(rpc, payer, mint, TOKEN.supply, tokenAccounts.alice))).stdout);

  // Primero las autoridades de extensiones; la de emisión al final.
  for (const type of REVOKED_AUTHORITIES) {
    log(`Revocando la autoridad "${type}"…`);
    sigs[`revoke:${type}`] = parseSignature((await deps.splToken(cmd.revoke(rpc, payer, mint, type))).stdout);
  }

  log(`Depositando ${DEMO.deposit} ${TOKEN.symbol} al saldo cifrado de alice…`);
  sigs.deposit = parseSignature((await deps.splToken(cmd.deposit(rpc, payer, mint, DEMO.deposit, k.alice.path))).stdout);
  await deps.splToken(cmd.applyPending(rpc, payer, mint, k.alice.path));

  log(`Transferencia confidencial de ${DEMO.transfer} ${TOKEN.symbol} de alice a bob…`);
  const transfer = parseConfidentialTransfer(
    (await deps.splToken(cmd.confidentialTransfer(rpc, payer, mint, DEMO.transfer, k.bob.pubkey, k.alice.path))).stdout,
  );
  sigs.confidentialTransfer = transfer.transferSignature;
  await deps.splToken(cmd.applyPending(rpc, payer, mint, k.bob.path));

  const balances = {};
  for (const label of ACCOUNTS) {
    balances[label] = parseDecryptedBalance((await deps.splToken(cmd.balanceDecrypt(rpc, mint, k[label].path))).stdout);
  }
  const audit = auditMint((await deps.splToken(cmd.display(rpc, mint))).stdout);

  const state = {
    token: { ...TOKEN },
    cluster: cluster.name,
    rpc,
    mint,
    wallets: Object.fromEntries(Object.entries(k).map(([l, v]) => [l, v.pubkey])),
    tokenAccounts,
    signatures: sigs,
    transferTransactions: transfer.transactions,
    balances,
    audit,
    links: {
      mint: explorerAddress(mint, cluster.name),
      confidentialTransfer: sigs.confidentialTransfer ? explorerTx(sigs.confidentialTransfer, cluster.name) : null,
    },
    createdAt: new Date().toISOString(),
  };
  if (deps.saveState) deps.saveState(cluster.name, state);
  return state;
}
