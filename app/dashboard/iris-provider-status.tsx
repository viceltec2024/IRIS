"use client";

import { useEffect, useState } from "react";
import { Plugs } from "@phosphor-icons/react";

type Language = "es" | "en";
type ListedProvider = { id: string; configured: boolean; role?: string };
type ProbeProvider = { id: string; status?: string; configured?: boolean; detail?: string };

const ORDER = ["local", "openai", "claude", "grok", "elevenlabs"] as const;

const NAMES: Record<string, string> = {
  local: "IRIS local",
  openai: "OpenAI",
  claude: "Claude",
  grok: "Grok",
  elevenlabs: "ElevenLabs",
};

function toneFor(id: string, configured: boolean, status?: string) {
  if (status === "live_ok" || status === "local_ready" || id === "local") return "ready";
  if (status === "live_failed") return "failed";
  if (configured) return "partial";
  return "missing";
}

function labelFor(id: string, configured: boolean, status: string | undefined, es: boolean) {
  if (status === "live_ok") return es ? "Verificado en vivo" : "Verified live";
  if (status === "live_failed") return es ? "Clave presente · la prueba falló" : "Key present · the live probe failed";
  if (status === "local_ready" || id === "local") return es ? "Listo en este servidor" : "Ready on this server";
  if (status === "skipped_no_key" || !configured) {
    if (id === "elevenlabs") return es ? "Sin clave · voz del navegador" : "No key · browser voice";
    return es ? "Sin clave · usa IRIS local" : "No key · IRIS local fallback";
  }
  return es ? "Clave presente · no verificado en vivo" : "Key present · not live-verified";
}

export default function IrisProviderStatus({ language }: { language: Language }) {
  const es = language === "es";
  const [listed, setListed] = useState<ListedProvider[]>([]);
  const [probes, setProbes] = useState<ProbeProvider[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/iris-providers/status", { cache: "no-store" })
      .then(async response => {
        const data = await response.json() as { providers?: ListedProvider[]; error?: string };
        if (!response.ok) throw new Error(data.error || "status");
        if (!cancelled) {
          setListed(data.providers || []);
          setError("");
        }
      })
      .catch(() => {
        if (!cancelled) setError(es ? "No se pudo leer el estado de los proveedores." : "Provider status could not be loaded.");
      });
    return () => { cancelled = true; };
  }, [es]);

  async function probe() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/iris-providers/status?probe=1", { cache: "no-store" });
      const data = await response.json() as {
        providers?: ListedProvider[];
        error?: string;
        probeSummary?: { providers?: ProbeProvider[] };
        probes?: { providers?: ProbeProvider[] };
      };
      if (!response.ok) throw new Error(data.error || "probe");
      setListed(data.providers || []);
      setProbes(data.probeSummary?.providers || data.probes?.providers || []);
    } catch {
      setError(es ? "La comprobación en vivo no se completó. Una clave sigue sin ser una prueba." : "The live check did not finish. A key is still not a proof.");
    } finally {
      setBusy(false);
    }
  }

  const rows = ORDER.map(id => {
    const item = listed.find(entry => entry.id === id);
    const probeRow = probes.find(entry => entry.id === id);
    const configured = Boolean(item?.configured || probeRow?.configured || id === "local");
    const status = probeRow?.status;
    return {
      id,
      name: NAMES[id],
      tone: toneFor(id, configured, status),
      label: labelFor(id, configured, status, es),
    };
  });

  return <section className="agent-live-monitor provider-status-board" aria-label={es ? "Estado de proveedores" : "Provider status"}>
    <div className="module-toolbar">
      <div>
        <h2>{es ? "Proveedores" : "Providers"}</h2>
        <p>{es
          ? "Una clave configurada no es una prueba en vivo. Sin clave, IRIS responde en local."
          : "A configured key is not a live proof. Without a key, IRIS answers locally."}</p>
      </div>
      <div className="agent-toolbar-actions">
        <button type="button" className="provider-probe" onClick={() => void probe()} disabled={busy}>
          <Plugs />{busy ? (es ? "Comprobando…" : "Checking…") : (es ? "Comprobar en vivo" : "Check live")}
        </button>
      </div>
    </div>
    {error && <p className="provider-status-error" role="alert">{error}</p>}
    {listed.length === 0 && !error && <p className="provider-status-note">{es ? "Leyendo proveedores…" : "Reading providers…"}</p>}
    {listed.length > 0 && <ul className="provider-status-list">
      {rows.map(row => <li key={row.id}>
        <strong>{row.name}</strong>
        <span className={`provider-tone ${row.tone}`}>{row.label}</span>
      </li>)}
    </ul>}
  </section>;
}
