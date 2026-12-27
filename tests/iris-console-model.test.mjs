import assert from "node:assert/strict";
import test from "node:test";
import {
  aclPolicyMatrix,
  capabilityHistogram,
  filterLadder,
  guardianBuckets,
  postureHeadline,
  buildLinkMap,
  groupLadder,
  providerTraffic,
  radialMap,
  recentActivity,
  scoreLadder,
  statusRisk,
  sparklinePoints,
  tickerFromAudit,
} from "../lib/iris-console-model.ts";

test("ticker stays honest when the audit log is empty", () => {
  const items = tickerFromAudit([], "es");
  assert.equal(items.length, 1);
  assert.match(items[0].text, /NO INVENTA/);
  assert.equal(tickerFromAudit([{ id: 1, action: "ASK_IRIS_GUARDIAN_BLOCKED", outcome: "DENIED" }])[0].tone, "bad");
});

test("ACL matrix is policy: forbidden stays blocked and sensitive tools need a human", () => {
  const cells = aclPolicyMatrix();
  assert.equal(cells.find(cell => cell.tool === "exec_shell")?.decision, "blocked");
  assert.equal(cells.find(cell => cell.tool === "spend_money")?.decision, "blocked");
  assert.equal(cells.find(cell => cell.tool === "deploy_without_approval")?.decision, "blocked");
  assert.equal(cells.find(cell => cell.tool === "proposal_queue")?.decision, "human");
  assert.equal(cells.find(cell => cell.tool === "memory_append")?.decision, "human");
  assert.equal(cells.find(cell => cell.tool === "policy_sandbox")?.decision, "allowed");
});

test("guardian series and sparkline do not invent a curve", () => {
  const now = Date.parse("2026-12-08T12:00:00.000Z");
  const empty = guardianBuckets([], now);
  assert.equal(empty.length, 12);
  assert.equal(empty.every(bucket => bucket.count === 0), true);
  assert.equal(sparklinePoints(empty.map(bucket => bucket.count)), null);
  const one = guardianBuckets([
    { id: 1, action: "ASK_IRIS_GUARDIAN_BLOCKED", createdAt: "2026-12-08T11:30:00.000Z" },
    { id: 2, action: "ASK_IRIS_ANALYSIS", createdAt: "2026-12-08T11:30:00.000Z" },
  ], now);
  assert.equal(one.reduce((sum, bucket) => sum + bucket.count, 0), 1);
  assert.equal(sparklinePoints([0, 1, 0]), null);
  assert.ok(sparklinePoints([1, 0, 2]));
});

test("posture and ladder never invent a health score", () => {
  const idle = postureHeadline({ approvals: 0, alerts: 0, critical: 0, online: 0, devices: 0, health: null, guardianBlocks: 0 }, "es");
  assert.equal(idle.value, "0");
  assert.equal(idle.facts.find(fact => fact.label === "SALUD")?.value, "SIN AGENTE");
  const rows = scoreLadder({
    devices: [{ id: "mac", name: "Mac", status: "OFFLINE", healthScore: 99 }],
    agents: [{ id: "a1", name: "Tienda" }],
    missions: [{ id: "m1", objective: "Revisar alertas del Mac", status: "verified" }],
  });
  assert.equal(rows.find(row => row.id === "mac")?.score, null);
  assert.equal(rows.find(row => row.id === "a1")?.score, null);
  assert.equal(filterLadder(rows, "mission").length, 1);
  const online = scoreLadder({ devices: [{ id: "mac", name: "Mac", status: "ONLINE", healthScore: 80 }] });
  assert.equal(online[0].score, 80);
});

test("radial map and capability histogram use real configuration only", () => {
  const nodes = radialMap([{ id: "openai", configured: false }, { id: "local", configured: true }], 0);
  assert.equal(nodes[0].id, "iris");
  assert.equal(nodes.find(node => node.id === "openai")?.state, "missing");
  assert.equal(nodes.find(node => node.id === "local")?.state, "ready");
  assert.equal(nodes.find(node => node.id === "devices"), undefined);
  assert.equal(radialMap([], 2).find(node => node.id === "devices")?.label, "MAC ×2");
  const bars = capabilityHistogram("es");
  assert.equal(bars.reduce((sum, bar) => sum + bar.count, 0), 10);
});

test("link map uses probe results and does not invent a Mac or a latency", () => {
  const traffic = providerTraffic([
    { action: "OPENAI_CHAT", outcome: "ALLOWED" },
    { action: "MUSE_EDIT", outcome: "DENIED" },
    { action: "ASK_IRIS", outcome: "ALLOWED" },
  ]);
  assert.equal(traffic.openai.requests, 1);
  assert.equal(traffic.muse.errors, 1);
  assert.equal(traffic.elevenlabs.requests, 0);
  assert.equal(traffic.local.requests, 0);
  const attributed = providerTraffic([
    { action: "ASK_IRIS_ANALYSIS", resource: "security_context", metadata: JSON.stringify({ model: "iris-local-analyst" }), outcome: "SUCCESS" },
    { action: "ASK_IRIS_ANALYSIS", resource: "security_context", metadata: JSON.stringify({ model: "gpt-5.6-sol" }), outcome: "SUCCESS" },
    { action: "ASK_IRIS_ANALYSIS", resource: "muse_edit", metadata: JSON.stringify({ model: "muse-local-fallback", fallback: true }), outcome: "SUCCESS" },
    { action: "ASK_IRIS_ANALYSIS", resource: "live_market", outcome: "SUCCESS" },
    { action: "ASK_IRIS_ANALYSIS", resource: "security_context", outcome: "SUCCESS" },
  ]);
  assert.equal(attributed.local.requests, 3);
  assert.equal(attributed.openai.requests, 1);
  assert.equal(attributed.muse.requests, 0);
  const nodes = buildLinkMap({
    probes: [
      { id: "openai", status: "skipped_no_key", configured: false },
      { id: "muse", status: "live_ok", configured: true, durationMs: 180 },
      { id: "local", status: "local_ready", configured: true },
    ],
    devices: [],
    traffic,
  });
  assert.equal(nodes.some(node => node.label.startsWith("MAC")), false);
  assert.equal(nodes.find(node => node.id === "openai")?.latencyMs, null);
  assert.equal(nodes.find(node => node.id === "muse")?.latencyMs, 180);
  assert.equal(nodes.find(node => node.id === "muse")?.requests, 1);
  assert.equal(nodes.find(node => node.id === "openai")?.state, "missing");
  assert.equal(nodes.find(node => node.id === "local")?.state, "local");
});

test("ladder groups duplicate missions and scores risk from status", () => {
  const rows = scoreLadder({
    missions: [
      { id: "m1", objective: "Auditar la seguridad del Mac", status: "verified" },
      { id: "m2", objective: "Auditar la seguridad del Mac", status: "failed" },
      { id: "m3", objective: "Otra misión", status: "accepted" },
    ],
  });
  const grouped = groupLadder(rows);
  const audit = grouped.find(row => row.name === "Auditar la seguridad del Mac");
  assert.equal(audit?.count, 2);
  assert.equal(audit?.risk, statusRisk("failed", null));
  assert.equal(audit?.risk, 90);
  assert.equal(grouped[0].name, "Auditar la seguridad del Mac");
  assert.equal(statusRisk("ONLINE", 80), 20);
  assert.equal(statusRisk("ONLINE", null), null);
  assert.equal(statusRisk("draft", null), 25);
  assert.equal(statusRisk("executing", null), 40);
  assert.equal(statusRisk("cancelled", null), 20);
  assert.equal(statusRisk("not-a-status", null), null);
  assert.notEqual(statusRisk("verified", null), null);
});

test("activity window keeps only real events inside the last 30 minutes", () => {
  const now = Date.parse("2026-12-08T12:00:00.000Z");
  const dots = recentActivity([
    { id: 1, action: "ASK_IRIS", outcome: "ALLOWED", createdAt: "2026-12-08T11:50:00.000Z" },
    { id: 2, action: "ASK_IRIS", outcome: "DENIED", createdAt: "2026-12-08T10:00:00.000Z" },
    { id: 3, action: "ASK_IRIS", createdAt: "not-a-date" },
  ], now);
  assert.equal(dots.length, 1);
  assert.equal(dots[0].id, "1");
  assert.equal(dots[0].ageMin, 10);
});
