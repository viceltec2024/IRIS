"use client";

/* eslint-disable react-hooks/set-state-in-effect -- Brain panel polls the local snapshot */

import { useCallback, useEffect, useState } from "react";
import { Brain } from "@phosphor-icons/react";
import type { Language } from "./dashboard-i18n";

type BrainMemoryItem = { id: string; title: string; content: string; type: string };
type Snapshot = {
  connected: boolean;
  brainName: string;
  syncedAt: string;
  memoryCount: number;
  memories: BrainMemoryItem[];
  mode?: string;
  credentialsStored?: boolean;
  error?: string;
};

export default function IrisBrainPanel({ language }: { language: Language }) {
  const es = language === "es";
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/iris-brain", { cache: "no-store" });
      const payload = await response.json() as Snapshot;
      if (!response.ok) throw new Error(payload.error || (es ? "No se pudo leer Brain Memory." : "Could not read Brain Memory."));
      setSnapshot(payload);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [es]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 8000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const synced = snapshot?.syncedAt ? new Date(snapshot.syncedAt) : null;
  const syncedLabel = synced && Number.isFinite(synced.getTime())
    ? synced.toLocaleString(es ? "es" : "en", { timeZone: "America/New_York" })
    : (es ? "sin sincronizar" : "not synced");

  return <section className="module-panel brain-panel">
    <header className="brain-status">
      <Brain weight="fill" />
      <div>
        <strong>{!snapshot
          ? (es ? "Leyendo Brain Memory…" : "Reading Brain Memory…")
          : snapshot.connected
            ? (es ? "Brain Memory conectado" : "Brain Memory connected")
            : (es ? "Brain Memory sin copia" : "No Brain Memory copy")}</strong>
        <span>{es ? "Copia local de solo lectura. IRIS no guarda claves de Brain." : "Local read-only copy. IRIS does not store Brain keys."}</span>
      </div>
    </header>
    {error && <p className="brain-error">{error}</p>}
    {snapshot && <div className="brain-grid">
      <article>
        <h3>{es ? "Cerebro" : "Brain"}</h3>
        <p>{snapshot.brainName || "—"}</p>
      </article>
      <article>
        <h3>{es ? "Memorias" : "Memories"}</h3>
        <p>{snapshot.memoryCount}</p>
      </article>
      <article>
        <h3>{es ? "Última sincronización" : "Last sync"}</h3>
        <p>{syncedLabel}{snapshot.syncedAt ? " ET" : ""}</p>
      </article>
    </div>}
    {snapshot?.connected && snapshot.memories.length === 0 && <p className="brain-empty">
      {es
        ? "La memoria de Brain está vacía. Cuando se guarde algo en Brain y se sincronice, IRIS lo podrá usar al responder."
        : "Brain memory is empty. Once something is saved in Brain and synced, IRIS can use it when answering."}
    </p>}
    {snapshot && snapshot.memories.length > 0 && <ul className="brain-list">
      {snapshot.memories.map(item => <li key={item.id}>
        <strong>{item.title || item.content.slice(0, 80)}</strong>
        {item.content && item.content !== item.title && <span>{item.content}</span>}
      </li>)}
    </ul>}
  </section>;
}
