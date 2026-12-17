import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import { lookupIpv4Country, parseDbIpCsv } from "../lib/iris-geo.ts";
import { securityPosture, verifyAuditLinks } from "../lib/iris-security-posture.ts";
import {
  assembleThreatMap,
  parseDshield,
  parseFeodo,
  parseIrisAudit,
  projectEquirectangular,
} from "../lib/iris-threat-map.ts";

const mapSource = readFileSync(new URL("../lib/iris-threat-map.ts", import.meta.url), "utf8");

test("threat map parsers keep only real rows and never synthesize traffic", () => {
  assert.doesNotMatch(mapSource, /Math\.random|faker|synthetic|placeholder attack/i);
  assert.deepEqual(parseFeodo({ not: "a list" }, "2026-12-17T00:00:00.000Z"), []);
  assert.deepEqual(parseDshield(null, "2026-12-17T00:00:00.000Z", () => "US"), []);
  const feodo = parseFeodo([
    { ip_address: "203.0.113.8", country: "US", status: "online", malware: "Emotet", port: 443, last_online: "2026-12-01" },
    { ip_address: "127.0.0.1", country: "US", status: "online" },
    { country: "DE" },
  ], "2026-12-17T00:00:00.000Z");
  assert.equal(feodo.length, 1);
  assert.equal(feodo[0].scope, "global");
  assert.equal(feodo[0].sourceLabel, "abuse.ch Feodo Tracker");
  assert.equal(feodo[0].country, "US");
  assert.equal(feodo[0].located, true);
  const dshield = parseDshield([
    { ip: "198.51.100.9", attacks: 120, lastseen: "2026-12-17" },
    { ip: "10.1.1.1", attacks: 5 },
  ], "2026-12-17T00:00:00.000Z", ip => ip.startsWith("198.") ? "DE" : null);
  assert.equal(dshield.length, 1);
  assert.equal(dshield[0].country, "DE");
  assert.equal(dshield[0].severity, "high");
  const empty = assembleThreatMap([], []);
  assert.deepEqual(empty, { iris: [], global: [] });
  const mixed = assembleThreatMap(feodo, dshield);
  assert.equal(mixed.iris.length, 0);
  assert.equal(mixed.global.length, dshield.length);
  assert.equal(mixed.iris.length + mixed.global.length <= feodo.length + dshield.length, true);
});

test("IRIS events without a public IP stay in the feed and off the map", () => {
  const events = parseIrisAudit([
    { id: 1, action: "ASK_IRIS_GUARDIAN_BLOCKED", outcome: "DENIED", createdAt: "2026-12-17T00:00:00.000Z", metadata: JSON.stringify({ ip: "127.0.0.1", country: "US" }) },
    { id: 2, action: "IRIS_PASSWORD_LOGIN", outcome: "DENIED", createdAt: "2026-12-17T00:01:00.000Z", metadata: JSON.stringify({ ip: "203.0.113.4" }) },
    { id: 3, action: "SESSION_STARTED", outcome: "SUCCESS", createdAt: "2026-12-17T00:02:00.000Z", metadata: "{}" },
  ], () => "JP");
  assert.equal(events.length, 2);
  assert.equal(events[0].located, false);
  assert.equal(events[0].lat, null);
  assert.equal(events[1].located, true);
  assert.equal(events[1].country, "JP");
  const point = projectEquirectangular(events[1].lat, events[1].lon);
  assert.ok(point.x >= 0 && point.x <= 360);
  assert.ok(point.y >= 0 && point.y <= 180);
});

test("offline DB-IP country lookup matches the vendored lite file", () => {
  const csv = gunzipSync(readFileSync(new URL("../public/geo/dbip-country-lite-2026-12.csv.gz", import.meta.url))).toString("utf8");
  const ranges = parseDbIpCsv(csv);
  assert.ok(ranges.length > 1000);
  assert.equal(lookupIpv4Country(ranges, "1.0.0.1"), "AU");
  assert.equal(lookupIpv4Country(ranges, "127.0.0.1"), null);
  assert.equal(lookupIpv4Country(ranges, "10.1.2.3"), null);
});

test("posture and audit links do not treat missing data as a pass", () => {
  const local = securityPosture({
    billingLive: false,
    chargeEnabled: false,
    devSkipStepUp: true,
    production: false,
    failedLogins: 0,
    guardianBlocks: 0,
    devicesOnline: 0,
    devicesTotal: 0,
    auditChainOk: null,
    pendingLessons: 2,
    approvedLessons: 1,
  }, "es");
  assert.equal(local.checks.find(item => item.id === "step_up").scored, false);
  assert.equal(local.checks.find(item => item.id === "billing_live").ok, true);
  assert.equal(local.lessons.pending, 2);
  const live = securityPosture({
    billingLive: true,
    chargeEnabled: false,
    devSkipStepUp: true,
    production: true,
    failedLogins: 3,
    guardianBlocks: 1,
    devicesOnline: 0,
    devicesTotal: 1,
    auditChainOk: false,
    pendingLessons: 0,
    approvedLessons: 0,
  });
  assert.equal(live.checks.find(item => item.id === "billing_live").ok, false);
  assert.equal(live.checks.find(item => item.id === "charge").ok, true);
  assert.ok(live.score !== null && live.score < 100);
  assert.equal(verifyAuditLinks([{ eventHash: "aaa", previousHash: "GENESIS" }]).ok, null);
  assert.equal(verifyAuditLinks([
    { id: 1, eventHash: "aaa", previousHash: "GENESIS" },
    { id: 2, eventHash: "bbb", previousHash: "tampered" },
  ]).ok, false);
  assert.equal(verifyAuditLinks([
    { id: 1, eventHash: "aaa", previousHash: "GENESIS" },
    { id: 2, eventHash: "bbb", previousHash: "aaa" },
  ]).ok, true);
});

test("dashboard controls confirm a human and the worker sets security headers", () => {
  const desk = readFileSync(new URL("../app/dashboard/iris-control-desk.tsx", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../worker/index.ts", import.meta.url), "utf8");
  const map = readFileSync(new URL("../app/dashboard/iris-threat-map-panel.tsx", import.meta.url), "utf8");
  assert.match(desk, /Confirmar/);
  assert.match(desk, /expectedRevision/);
  assert.doesNotMatch(desk, /simulatedApproval/);
  assert.match(worker, /X-Content-Type-Options", "nosniff"/);
  assert.match(worker, /X-Frame-Options", "DENY"/);
  assert.match(map, /CONTRA IRIS|AGAINST IRIS/);
  assert.match(map, /AMENAZAS GLOBALES|GLOBAL THREATS/);
});
