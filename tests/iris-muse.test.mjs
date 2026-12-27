import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  extractEditableDraft,
  isEditAssistRequest,
  localEditDraft,
} from "../lib/iris-muse.ts";
import { liveWorkers } from "../lib/iris-live-soc.ts";
import { grokApiKey, grokModel, GROK_BASE_URL, GROK_MODEL } from "../lib/iris-grok.ts";

test("Edit intent detection covers Spanish and English", () => {
  assert.equal(isEditAssistRequest("Edita esta recomendación para que sea más clara"), true);
  assert.equal(isEditAssistRequest("Reescribe el mensaje de la alerta"), true);
  assert.equal(isEditAssistRequest("Improve this wording and make it shorter"), true);
  assert.equal(isEditAssistRequest("¿Cómo está mi Mac?"), false);
  assert.equal(isEditAssistRequest("hola iris"), false);
});

test("Local edit draft polishes text without naming Muse or a key", () => {
  assert.equal(extractEditableDraft("Reescribe: activa el firewall y vuelve a reportar"), "activa el firewall y vuelve a reportar");
  const answer = localEditDraft("Reescribe: activa el firewall y vuelve a reportar", "es");
  assert.match(answer, /Activa el firewall y vuelve a reportar\./);
  assert.match(answer, /Borrador local/);
  assert.doesNotMatch(answer, /Muse|MODEL_API_KEY/);
  assert.doesNotMatch(answer, /0 dispositivos|hallazgos verificados/);
  assert.doesNotMatch(localEditDraft("Reescribe", "es"), /Muse|MODEL_API_KEY/);
  assert.doesNotMatch(localEditDraft("Rewrite", "en"), /Muse|MODEL_API_KEY/);
});

test("Muse is disconnected: no Meta endpoint and no Muse key lookup", () => {
  const source = readFileSync(new URL("../lib/iris-muse.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /api\.meta\.ai/);
  assert.doesNotMatch(source, /MODEL_API_KEY|MUSE_API_KEY/);
  assert.doesNotMatch(source, /fetch\(/);
  for (const file of ["../app/api/ask-iris/route.ts", "../app/api/agent/run/route.ts", "../lib/iris-provider-probe.ts", "../vite.config.ts"]) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(text, /runMuseEditAgent|probeMuse|api\.meta\.ai|MODEL_API_KEY/, file);
  }
});

test("Live SOC lists a local editing worker, not Muse", () => {
  const workers = liveWorkers({ devices: [], language: "es" });
  assert.equal(workers.some(item => item.id === "muse-edit"), false);
  const edit = workers.find(item => item.id === "local-edit");
  assert.ok(edit);
  assert.doesNotMatch(`${edit.role} ${edit.task}`, /Muse|MODEL_API_KEY/);
});

test("Ask IRIS and agent run use the local edit draft", () => {
  const agent = readFileSync(new URL("../app/api/agent/run/route.ts", import.meta.url), "utf8");
  const ask = readFileSync(new URL("../app/api/ask-iris/route.ts", import.meta.url), "utf8");
  assert.match(agent, /localEditDraft/);
  assert.match(agent, /local_edit/);
  assert.match(ask, /localEditDraft/);
  assert.match(ask, /local_edit/);
});

test("Grok key resolves from XAI_API_KEY and defaults to the xAI endpoint", () => {
  assert.equal(grokApiKey({ XAI_API_KEY: " xai-test ", GROK_API_KEY: "" }), "xai-test");
  assert.equal(grokApiKey({ XAI_API_KEY: " xai-test " }), "xai-test");
  assert.equal(grokModel({}), GROK_MODEL);
  assert.equal(grokModel({ XAI_MODEL: "grok-4.3" }), "grok-4.3");
  assert.equal(GROK_BASE_URL, "https://api.x.ai/v1");
  const source = readFileSync(new URL("../lib/iris-grok.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /xai-[A-Za-z0-9]{20}/);
});

test("Provider status, probes and Brain sharing list Grok instead of Muse", () => {
  const status = readFileSync(new URL("../app/api/iris-providers/status/route.ts", import.meta.url), "utf8");
  assert.match(status, /sharedWith: \["claude", "grok", "openai"\]/);
  assert.doesNotMatch(status, /muse/i);
  const board = readFileSync(new URL("../app/dashboard/iris-provider-status.tsx", import.meta.url), "utf8");
  assert.match(board, /grok: "Grok"/);
  assert.doesNotMatch(board, /muse/i);
});
