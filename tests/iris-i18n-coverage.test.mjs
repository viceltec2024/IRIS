import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { text } from "../app/dashboard/dashboard-i18n.ts";
import { emptyLiveIncident } from "../lib/iris-live-soc.ts";

const source = readFileSync(new URL("../app/dashboard/security-operations.tsx", import.meta.url), "utf8");

function keysUsedBySecurityOperations() {
  const keys = new Set();
  for (const match of source.matchAll(/\bt\(\s*["'`]([^"'`$]+)["'`]/g)) keys.add(match[1]);
  if (source.includes("filter${")) {
    for (const name of ["All", "Critical", "High", "Medium", "Low"]) keys.add(`filter${name}`);
  }
  keys.add("statusOpen");
  keys.add("statusInvestigating");
  keys.add("statusContained");
  return [...keys];
}

test("every security-operations copy key exists in English and Spanish", () => {
  const keys = keysUsedBySecurityOperations();
  assert.ok(keys.includes("filterLow"));
  assert.ok(keys.includes("operations"));
  for (const key of keys) {
    const en = text(key, "en");
    const es = text(key, "es");
    assert.equal(typeof en, "string", key);
    assert.equal(typeof es, "string", key);
    assert.ok(en.length > 0 && es.length > 0, key);
    assert.equal(en === key && es === key, false, key);
  }
});

test("the empty incident severity has a translation and a missing key does not throw", () => {
  const empty = emptyLiveIncident("es");
  assert.equal(empty.severity, "Low");
  assert.equal(text(`filter${empty.severity}`, "es"), "Bajo");
  assert.equal(text(`filter${empty.severity}`, "en"), "Low");
  assert.doesNotThrow(() => text("not-a-real-key", "es"));
  assert.equal(text("not-a-real-key", "en"), "not-a-real-key");
  assert.equal(text("not-a-real-key", "es"), "not-a-real-key");
});
