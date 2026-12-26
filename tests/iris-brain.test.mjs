import assert from "node:assert/strict";
import test from "node:test";
import {
  brainContextNote,
  brainStatusAnswer,
  emptyBrainSnapshot,
  isBrainQuestion,
  parseBrainSnapshot,
  searchBrainMemories,
} from "../lib/iris-brain.ts";

test("una copia ausente o rota no se presenta como conectada", () => {
  assert.equal(parseBrainSnapshot("").connected, false);
  assert.equal(parseBrainSnapshot("{no").connected, false);
  assert.equal(emptyBrainSnapshot().memoryCount, 0);
});

test("la copia conectada conserva solo memorias con texto", () => {
  const snapshot = parseBrainSnapshot(JSON.stringify({
    connected: true,
    brainName: "default",
    brainId: "51a61d30-bcfe-4b80-91f2-99ad59834238",
    syncedAt: "2026-12-26T22:10:00.000Z",
    memoryCount: 1,
    memories: [
      { id: "m1", title: "Tienda Reblow", content: "Reblow vende suministros de peluquería para mascotas.", type: "learning" },
      { id: "", title: "sin id", content: "no entra" },
    ],
  }));
  assert.equal(snapshot.connected, true);
  assert.equal(snapshot.memories.length, 1);
  assert.equal(snapshot.memoryCount, 1);
});

test("preguntar por Brain responde el estado real", () => {
  assert.equal(isBrainQuestion("qué hay en brain memory"), true);
  assert.equal(isBrainQuestion("háblame de wikipedia"), false);
  const empty = parseBrainSnapshot(JSON.stringify({ connected: true, brainName: "default", memories: [], memoryCount: 0 }));
  assert.match(brainStatusAnswer(empty, "es"), /vacío/);
  assert.match(brainStatusAnswer(emptyBrainSnapshot(), "es"), /todavía no tiene una copia/);
});

test("una memoria de Brain solo se usa si coincide con la pregunta", () => {
  const snapshot = parseBrainSnapshot(JSON.stringify({
    connected: true,
    brainName: "default",
    memories: [{ id: "m1", title: "Tienda Reblow", content: "Reblow vende suministros de peluquería para mascotas.", type: "learning" }],
  }));
  const hits = searchBrainMemories(snapshot, "qué vende reblow", 3);
  assert.equal(hits.length, 1);
  assert.match(brainContextNote(hits, "es"), /Brain Memory/);
  assert.equal(searchBrainMemories(snapshot, "estado del firewall", 3).length, 0);
});
