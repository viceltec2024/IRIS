// Operaciones del día a día (para la página local): ver saldo, depositar,
// aplicar pendientes, enviar confidencialmente y retirar. Solo con las
// cuentas de prueba que viven en ~/.iris-security.
import { cmd, explorerTx, isPubkey, parseConfidentialTransfer, parseDecryptedBalance, parseSignature, resolveCluster } from "./core.mjs";
import { ACCOUNTS } from "./flow.mjs";

function account(label) {
  if (!ACCOUNTS.includes(label)) throw new Error(`Cuenta desconocida: ${label}`);
  return label;
}

export function makeOps(deps, state) {
  if (!state?.mint) throw new Error("Todavía no hay token. Corre primero: npm run iris-security:crear");
  const cluster = resolveCluster(state.cluster);
  const rpc = state.rpc || cluster.url;
  const keys = async (label) => deps.ensureKeypair(cluster.name, account(label));
  const payer = async () => (await deps.ensureKeypair(cluster.name, "autoridad")).path;

  return {
    async saldo(label) {
      const k = await keys(label);
      const b = parseDecryptedBalance((await deps.splToken(cmd.balanceDecrypt(rpc, state.mint, k.path))).stdout);
      return { cuenta: label, wallet: k.pubkey, ...b };
    },
    async depositar(label, monto) {
      const k = await keys(label);
      const sig = parseSignature((await deps.splToken(cmd.deposit(rpc, await payer(), state.mint, monto, k.path))).stdout);
      return { firma: sig, enlace: sig ? explorerTx(sig, cluster.name) : null };
    },
    async aplicar(label) {
      const k = await keys(label);
      const sig = parseSignature((await deps.splToken(cmd.applyPending(rpc, await payer(), state.mint, k.path))).stdout);
      return { firma: sig, enlace: sig ? explorerTx(sig, cluster.name) : null };
    },
    async retirar(label, monto) {
      const k = await keys(label);
      const sig = parseSignature((await deps.splToken(cmd.withdraw(rpc, await payer(), state.mint, monto, k.path))).stdout);
      return { firma: sig, enlace: sig ? explorerTx(sig, cluster.name) : null };
    },
    async enviar(de, para, monto) {
      const from = await keys(de);
      const to = ACCOUNTS.includes(para) ? (await keys(para)).pubkey : para;
      if (!isPubkey(to)) throw new Error("Destino inválido: usa alice, bob o una dirección de Solana.");
      const r = parseConfidentialTransfer(
        (await deps.splToken(cmd.confidentialTransfer(rpc, await payer(), state.mint, monto, to, from.path))).stdout,
      );
      return { firma: r.transferSignature, enlace: r.transferSignature ? explorerTx(r.transferSignature, cluster.name) : null, transacciones: r.transactions.length };
    },
  };
}
