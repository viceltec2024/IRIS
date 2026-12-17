#!/usr/bin/env node
// Arranca el validador local con los programas de devnet y lo deja corriendo.
// Conserva el ledger (y el token creado) salvo que pases --reiniciar.
import { startLocalValidator } from "../lib/validator.mjs";

const v = await startLocalValidator({ reset: process.argv.includes("--reiniciar") });
console.log(`Validador local listo en ${v.url} (pid ${v.pid}). Ctrl+C para parar.`);
process.on("SIGINT", () => { v.stop(); process.exit(0); });
process.on("SIGTERM", () => { v.stop(); process.exit(0); });
await new Promise(() => {});
