#!/usr/bin/env node
// Página local de Iris Security. Escucha SOLO en 127.0.0.1 (puerto 8799 por
// defecto) y maneja las cuentas de prueba con spl-token en el servidor,
// porque las billeteras de navegador todavía no generan las pruebas de
// conocimiento cero de las transferencias confidenciales.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { redact } from "../lib/core.mjs";
import { makeOps } from "../lib/ops.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FORBIDDEN_PORTS = new Set([8787, 8788, 8765]);

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'",
  });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new Error("Petición demasiado grande.");
  }
  return raw ? JSON.parse(raw) : {};
}

function publicState(state) {
  if (!state) return { listo: false };
  const { token, cluster, mint, wallets, tokenAccounts, signatures, audit, links, createdAt } = state;
  return { listo: true, token, cluster, mint, wallets, tokenAccounts, signatures, audit, links, createdAt };
}

export function createServer({ loadState, deps }) {
  return http.createServer(async (req, res) => {
    try {
      // Bloquea peticiones de otros orígenes (CSRF desde otras páginas).
      const origin = req.headers.origin;
      if (req.method === "POST" && origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
        return send(res, 403, { error: "Origen no permitido." });
      }
      const url = new URL(req.url, "http://127.0.0.1");
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        return send(res, 200, fs.readFileSync(path.join(HERE, "index.html"), "utf8"), "text/html; charset=utf-8");
      }
      if (req.method === "GET" && url.pathname === "/api/estado") return send(res, 200, publicState(loadState()));
      const state = loadState();
      if (!state) return send(res, 409, { error: "Todavía no hay token. Corre: npm run iris-security:crear" });
      const ops = makeOps(deps, state);
      if (req.method === "GET" && url.pathname === "/api/saldo") {
        return send(res, 200, await ops.saldo(url.searchParams.get("cuenta") || ""));
      }
      if (req.method === "POST") {
        const body = await readJson(req);
        if (url.pathname === "/api/enviar") return send(res, 200, await ops.enviar(body.de, body.para, body.monto));
        if (url.pathname === "/api/depositar") return send(res, 200, await ops.depositar(body.cuenta, body.monto));
        if (url.pathname === "/api/aplicar") return send(res, 200, await ops.aplicar(body.cuenta));
        if (url.pathname === "/api/retirar") return send(res, 200, await ops.retirar(body.cuenta, body.monto));
      }
      return send(res, 404, { error: "No encontrado." });
    } catch (error) {
      return send(res, 400, { error: redact(error.message) });
    }
  });
}

export function resolvePort(value) {
  const port = Number(value || 8799);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Puerto inválido.");
  if (FORBIDDEN_PORTS.has(port)) throw new Error(`El puerto ${port} está reservado para otro servicio.`);
  return port;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ensureKeypair, loadState, solana, splToken } = await import("../lib/runner.mjs");
  const red = process.env.IRIS_SECURITY_RED || "local";
  const state = loadState(red);
  let validator = null;
  if (state && red === "local") {
    const { startLocalValidator } = await import("../lib/validator.mjs");
    validator = await startLocalValidator({ reset: false });
  }
  const port = resolvePort(process.env.IRIS_SECURITY_PORT);
  const server = createServer({ loadState: () => loadState(red), deps: { splToken, solana, ensureKeypair } });
  server.listen(port, "127.0.0.1", () => console.log(`Iris Security en http://127.0.0.1:${port} (red: ${red})`));
  const stop = () => { server.close(); if (validator) validator.stop(); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
