import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { apiBodyTooLarge, crossSiteMutationBlocked, crossSiteReadSideEffect, localDevHostBlocked, requestHostname } from "../lib/iris-origin.ts";
import { securityPosture } from "../lib/iris-security-posture.ts";

const req = (url, method = "GET", headers = {}) => new Request(url, { method, headers });

test("el nombre de host se lee sin puerto", () => {
  assert.equal(requestHostname(req("http://127.0.0.1:5173/dashboard")), "127.0.0.1");
  assert.equal(requestHostname(req("http://localhost:5173/dashboard")), "localhost");
  assert.equal(requestHostname(req("http://[::1]:5173/dashboard")), "::1");
});

test("con acceso local activo solo se acepta esta máquina", () => {
  assert.equal(localDevHostBlocked(req("http://127.0.0.1:5173/api/security-state"), true), false);
  assert.equal(localDevHostBlocked(req("http://localhost:5173/dashboard"), true), false);
  assert.equal(localDevHostBlocked(req("http://[::1]:5173/dashboard"), true), false);
  assert.equal(localDevHostBlocked(req("http://192.168.1.20:5173/dashboard"), true), true);
  assert.equal(localDevHostBlocked(req("http://evil.example:5173/api/iris-providers/status"), true), true);
  assert.equal(localDevHostBlocked(req("http://evil.local:5173/dashboard"), true), true);
  // El agente del Mac en la red local solo conserva sus rutas públicas firmadas.
  assert.equal(localDevHostBlocked(req("http://192.168.1.20:5173/api/agent/check-in", "POST"), true), false);
  assert.equal(localDevHostBlocked(req("http://evil.example:5173/api/agent/check-in", "POST"), true), true);
  // Sin acceso local (producción) no cambia nada.
  assert.equal(localDevHostBlocked(req("https://iris-secure-access.taylor-667.chatgpt.site/dashboard"), false), false);
});

test("las escrituras desde otro sitio se bloquean en el Worker", () => {
  const url = "http://127.0.0.1:5173/api/security-state";
  assert.equal(crossSiteMutationBlocked(req(url, "POST", { origin: "http://127.0.0.1:5173" })), false);
  assert.equal(crossSiteMutationBlocked(req(url, "POST", { origin: "https://evil.example" })), true);
  assert.equal(crossSiteMutationBlocked(req(url, "PATCH", { origin: "null" })), true);
  assert.equal(crossSiteMutationBlocked(req(url, "DELETE", { "sec-fetch-site": "cross-site" })), true);
  assert.equal(crossSiteMutationBlocked(req(url, "POST")), false);
  assert.equal(crossSiteMutationBlocked(req(url, "GET", { origin: "https://evil.example" })), false);
  assert.equal(crossSiteMutationBlocked(req("http://127.0.0.1:5173/api/agent/check-in", "POST", { origin: "https://evil.example" })), false);
  // Proxy con cambio de esquema: mismo host, se permite.
  assert.equal(crossSiteMutationBlocked(req("http://iris.example/api/iris-mission", "POST", { origin: "https://iris.example", host: "iris.example" })), false);
});

test("el Worker aplica las dos protecciones y añade cabeceras de aislamiento", () => {
  const worker = readFileSync(new URL("../worker/index.ts", import.meta.url), "utf8");
  assert.match(worker, /localDevHostBlocked\(request, localDevAuth\)/);
  assert.match(worker, /crossSiteMutationBlocked\(request\)/);
  assert.match(worker, /Cross-Origin-Opener-Policy/);
  assert.match(worker, /Cross-Origin-Resource-Policy/);
});

test("el acceso local de desarrollo no deja elegir otra cuenta", () => {
  const signIn = readFileSync(new URL("../app/dev/sign-in/route.ts", import.meta.url), "utf8");
  const auth = readFileSync(new URL("../app/chatgpt-auth.ts", import.meta.url), "utf8");
  assert.match(signIn, /requestedEmail !== devDefaultEmail\(\)/);
  assert.match(auth, /cookieEmail\.toLowerCase\(\) === devDefaultEmail\(\)/);
});

test("la postura muestra las protecciones nuevas y la CSP no estricta", () => {
  const base = {
    billingLive: false, chargeEnabled: false, devSkipStepUp: true, production: false, failedLogins: 0,
    guardianBlocks: 0, devicesOnline: 0, devicesTotal: 0, auditChainOk: true, pendingLessons: 0, approvedLessons: 0,
  };
  const posture = securityPosture({ ...base, crossSiteGuard: true, localHostGuard: true, cspScriptSrc: "script-src 'self' 'unsafe-inline'" });
  const byId = Object.fromEntries(posture.checks.map(item => [item.id, item]));
  assert.equal(byId.cross_site_guard.ok, true);
  assert.equal(byId.local_host_guard.ok, true);
  assert.equal(byId.csp_scripts.ok, false);
  const prod = securityPosture({ ...base, devSkipStepUp: false, production: true, localHostGuard: true });
  assert.equal(prod.checks.some(item => item.id === "local_host_guard"), false);
});

test("un GET desde otro sitio no debe guardar estado", () => {
  const url = "http://127.0.0.1:5173/api/iris-purchases";
  assert.equal(crossSiteReadSideEffect(req(url, "GET", { "sec-fetch-site": "cross-site" })), true);
  assert.equal(crossSiteReadSideEffect(req(url, "GET", { "sec-fetch-site": "same-site" })), true);
  assert.equal(crossSiteReadSideEffect(req(url, "GET", { referer: "https://evil.example/page" })), true);
  assert.equal(crossSiteReadSideEffect(req(url, "GET", { "sec-fetch-site": "same-origin", referer: "http://127.0.0.1:5173/dashboard" })), false);
  assert.equal(crossSiteReadSideEffect(req(url, "GET", { "sec-fetch-site": "none" })), false);
  assert.equal(crossSiteReadSideEffect(req(url)), false);
});

test("las peticiones de API con cuerpo demasiado grande se rechazan", () => {
  const url = "http://127.0.0.1:5173/api/ask-iris";
  assert.equal(apiBodyTooLarge(req(url, "POST", { "content-length": String(5 * 1024 * 1024) })), true);
  assert.equal(apiBodyTooLarge(req(url, "POST", { "content-length": "2048" })), false);
  assert.equal(apiBodyTooLarge(req("http://127.0.0.1:5173/api/iris-transcribe", "POST", { "content-length": String(2_100_000) })), false);
  assert.equal(apiBodyTooLarge(req(url, "POST")), false);
});

test("el Worker no confía en cabeceras de identidad por ser loopback y limita escrituras", () => {
  const worker = readFileSync(new URL("../worker/index.ts", import.meta.url), "utf8");
  assert.ok(worker.includes("false,\n    );"));
  assert.match(worker, /apiBodyTooLarge\(request\)/);
  assert.match(worker, /mutationRateLimited\(request, url\.pathname\)/);
});
