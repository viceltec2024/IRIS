"use client";

import { useEffect, useRef, useState } from "react";

type AgentRow = { id: string; name: string; status: string; blueprint?: { specialty?: string } };
type MissionRow = { id: string; objective: string; status: string; result?: { appliedToRepo?: boolean; summary?: string } | null };
type PostureCheck = { id: string; ok: boolean | null; label: string; detail: string };
type Posture = { score: number | null; checks: PostureCheck[]; basis: string; lessons?: { pending: number; approved: number }; guardianBlocks?: number };
type Confirm = { title: string; detail: string; run: () => Promise<void> };

export default function IrisControlDesk({ language }: { language: "es" | "en" }) {
  const es = language === "es";
  const [prompt, setPrompt] = useState(es
    ? "Crea una inteligencia artificial especializada en revisar alertas del Mac y proponer acciones"
    : "Create an AI specialized in reviewing Mac alerts and proposing actions");
  const [objective, setObjective] = useState(es
    ? "Revisar alertas del Mac y proponer un plan de respuesta"
    : "Review Mac alerts and propose a response plan");
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [missions, setMissions] = useState<MissionRow[]>([]);
  const [creatorRevision, setCreatorRevision] = useState(0);
  const [missionRevision, setMissionRevision] = useState(0);
  const [posture, setPosture] = useState<Posture | null>(null);
  const [sessions, setSessions] = useState(0);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const loadGeneration = useRef(0);

  async function load() {
    const generation = ++loadGeneration.current;
    const [creatorResponse, missionResponse, securityResponse] = await Promise.all([
      fetch(`/api/iris-creator?language=${language}`, { cache: "no-store" }),
      fetch("/api/iris-mission", { cache: "no-store" }),
      fetch("/api/iris-security", { cache: "no-store" }),
    ]);
    if (generation !== loadGeneration.current) return "stale" as const;
    if (!creatorResponse.ok || !missionResponse.ok) return "failed" as const;
    const creator = await creatorResponse.json() as { agents?: AgentRow[]; revision?: number };
    const mission = await missionResponse.json() as { missions?: MissionRow[]; revision?: number };
    if (generation !== loadGeneration.current) return "stale" as const;
    setAgents(creator.agents || []);
    setCreatorRevision(creator.revision || 0);
    setMissions(mission.missions || []);
    setMissionRevision(mission.revision || 0);
    if (securityResponse.ok) {
      const data = await securityResponse.json() as { posture?: Posture; sessions?: unknown[] };
      if (generation !== loadGeneration.current) return "stale" as const;
      setPosture(data.posture || null);
      setSessions((data.sessions || []).length);
    }
    return "ok" as const;
  }

  useEffect(() => {
    void load();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load cierra el idioma actual
  }, [language]);

  async function post(url: string, body: Record<string, unknown>) {
    const generation = ++loadGeneration.current;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, language }),
      });
      const data = await response.json() as { error?: string; code?: string; revision?: number; agents?: AgentRow[]; missions?: MissionRow[] };
      const superseded = generation !== loadGeneration.current;
      if (data.code === "revision_conflict" || response.status === 409) {
        const reloaded = await load();
        setNotice(reloaded === "ok"
          ? (es ? "Otro cambio se guardó al mismo tiempo. Recargué el estado; vuelve a confirmar." : "Another change was saved at the same time. State reloaded; confirm again.")
          : (es ? "Hubo un conflicto y no pude recargar el estado. Recarga la página antes de confirmar otra vez." : "There was a conflict and the state could not be reloaded. Reload the page before confirming again."));
        return;
      }
      if (!response.ok) throw new Error(data.error || "error");
      if (!superseded) {
        if (data.agents) setAgents(data.agents);
        if (typeof data.revision === "number") {
          if (url.includes("creator")) setCreatorRevision(data.revision);
          if (url.includes("mission")) setMissionRevision(data.revision);
        }
        if (data.missions) setMissions(data.missions);
      }
      const reloaded = await load();
      const staleReload = es ? "Hecho. La recarga posterior falló; los datos en pantalla pueden estar viejos." : "Done. The follow-up reload failed; the data on screen may be stale.";
      const caughtUp = es ? "Hecho. El escritorio se recargó al mismo tiempo y ahora muestra el estado nuevo." : "Done. The desk reloaded at the same time and now shows the new state.";
      const done = es ? "Hecho. Nada se aplicó al repositorio." : "Done. Nothing was applied to the repository.";
      setNotice(reloaded === "failed" ? staleReload : superseded ? caughtUp : done);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "error");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  function ask(title: string, detail: string, run: () => Promise<void>) {
    setConfirm({ title, detail, run });
  }

  const acceptable = new Set(["verified", "executed", "awaiting_approval"]);

  return <section className="iris-control" aria-label={es ? "Control supervisado" : "Supervised control"}>
    <header>
      <h2>{es ? "POSTURA Y CONTROL" : "POSTURE AND CONTROL"}</h2>
      <p>{posture?.basis}</p>
    </header>
    <div className="iris-posture-row">
      <strong>{posture?.score === null || posture?.score === undefined ? "—" : posture.score}</strong>
      <span>{es ? "postura sobre comprobaciones reales" : "posture from real checks"}</span>
      <ul>{(posture?.checks || []).map(check => <li key={check.id} data-ok={check.ok === null ? "unknown" : check.ok ? "yes" : "no"}><b>{check.label}</b><small>{check.detail}</small></li>)}</ul>
      <p className="iris-note">{es ? `Lecciones pendientes ${posture?.lessons?.pending ?? 0} · aprobadas ${posture?.lessons?.approved ?? 0}. Bloqueos Guardian en el tramo: ${posture?.guardianBlocks ?? 0}. Sesiones biométricas: ${sessions}.` : `Pending lessons ${posture?.lessons?.pending ?? 0} · approved ${posture?.lessons?.approved ?? 0}. Guardian blocks in the slice: ${posture?.guardianBlocks ?? 0}. Biometric sessions: ${sessions}.`}</p>
      <button type="button" disabled={busy} onClick={() => ask(
        es ? "Cerrar otras sesiones" : "Revoke other sessions",
        es ? "Solo cierra sesiones biométricas distintas de esta. No cierra la actual." : "This closes biometric sessions other than this one.",
        () => post("/api/iris-security", { action: "revoke_other_sessions" }),
      )}>{es ? "Cerrar otras sesiones" : "Revoke other sessions"}</button>
    </div>

    <div className="iris-control-grid">
      <form onSubmit={event => { event.preventDefault(); ask(
        es ? "Diseñar agente" : "Design agent",
        es ? "Creator lo deja en espera de tu aprobación. No lo activa ni despliega." : "Creator leaves it awaiting your approval. It does not activate or deploy.",
        () => post("/api/iris-creator", { action: "create", prompt, schedule: "on_demand", expectedRevision: creatorRevision }),
      ); }}>
        <h3>{es ? "AGENTE" : "AGENT"} <small>rev {creatorRevision}</small></h3>
        <textarea value={prompt} onChange={event => setPrompt(event.target.value)} maxLength={500} aria-label={es ? "Prompt del agente" : "Agent prompt"} />
        <button type="submit" disabled={busy || prompt.trim().length < 8}>{es ? "Diseñar agente" : "Design agent"}</button>
        <ul>{agents.slice(0, 6).map(agent => <li key={agent.id}>
          <span><strong>{agent.name}</strong><small>{agent.status} · {agent.blueprint?.specialty || agent.id}</small></span>
          {agent.status === "awaiting_approval" && <button type="button" disabled={busy} onClick={() => ask(es ? "Aprobar agente" : "Approve agent", es ? "La aprobación es tuya. No aplica código, no hace push y no despliega." : "The approval is yours. It does not apply code, push, or deploy.", () => post("/api/iris-creator", { action: "approve", agentId: agent.id, expectedRevision: creatorRevision }))}>{es ? "Aprobar" : "Approve"}</button>}
          {agent.status === "approved" && <button type="button" disabled={busy} onClick={() => ask(es ? "Pausar agente" : "Pause agent", es ? "Deja de aceptar ticks hasta que lo reanudes." : "Stops accepting ticks until you resume it.", () => post("/api/iris-creator", { action: "pause", agentId: agent.id, expectedRevision: creatorRevision }))}>{es ? "Pausar" : "Pause"}</button>}
          {agent.status === "paused" && <button type="button" disabled={busy} onClick={() => ask(es ? "Reanudar agente" : "Resume agent", es ? "Vuelve a aprobación humana. Sigue supervisado." : "Requires your approval again. It stays supervised.", () => post("/api/iris-creator", { action: "approve", agentId: agent.id, expectedRevision: creatorRevision }))}>{es ? "Reanudar" : "Resume"}</button>}
          {(agent.status === "awaiting_approval") && <button type="button" disabled={busy} onClick={() => ask(es ? "Rechazar agente" : "Reject agent", es ? "El agente no se activará." : "The agent will not activate.", () => post("/api/iris-creator", { action: "reject", agentId: agent.id, expectedRevision: creatorRevision }))}>{es ? "Rechazar" : "Reject"}</button>}
        </li>)}</ul>
        <button type="button" disabled={busy} onClick={() => ask(es ? "Drenar ticks" : "Drain ticks", es ? "Procesa la cola en esta petición. appliedToRepo sigue en falso." : "Drains the queue in this request. appliedToRepo stays false.", () => post("/api/iris-creator", { action: "process_ticks", expectedRevision: creatorRevision }))}>{es ? "Drenar ticks" : "Drain ticks"}</button>
      </form>

      <form onSubmit={event => { event.preventDefault(); ask(
        es ? "Planificar misión" : "Plan mission",
        es ? "Se ejecuta en el sandbox de políticas. No escribe el repositorio." : "It runs in the policy sandbox. It does not write the repository.",
        () => post("/api/iris-mission", { action: "start", objective, expectedRevision: missionRevision }),
      ); }}>
        <h3>{es ? "MISIÓN" : "MISSION"} <small>rev {missionRevision}</small></h3>
        <textarea value={objective} onChange={event => setObjective(event.target.value)} maxLength={500} aria-label={es ? "Objetivo de la misión" : "Mission objective"} />
        <button type="submit" disabled={busy || objective.trim().length < 8}>{es ? "Planificar y sandbox" : "Plan and sandbox"}</button>
        <ul>{missions.slice(0, 6).map(mission => <li key={mission.id}>
          <span><strong>{mission.objective}</strong><small>{mission.status} · appliedToRepo={String(mission.result?.appliedToRepo === true)}</small></span>
          {acceptable.has(mission.status) && <button type="button" disabled={busy} onClick={() => ask(es ? "Aceptar informe" : "Accept report", es ? "Aceptas el informe. No marca el repo ni el núcleo como modificados." : "You accept the report. Repo and core stay unmodified.", () => post("/api/iris-mission", { action: "accept", missionId: mission.id, expectedRevision: missionRevision }))}>{es ? "Aceptar" : "Accept"}</button>}
          {acceptable.has(mission.status) && <button type="button" disabled={busy} onClick={() => ask(es ? "Rechazar informe" : "Reject report", es ? "El informe queda rechazado. No se aplica nada." : "The report is rejected. Nothing is applied.", () => post("/api/iris-mission", { action: "reject", missionId: mission.id, expectedRevision: missionRevision }))}>{es ? "Rechazar" : "Reject"}</button>}
        </li>)}</ul>
      </form>
    </div>
    {notice && <p className="iris-note" role="status">{notice}</p>}
    {confirm && <div className="iris-confirm" role="dialog" aria-modal="true" aria-labelledby="iris-confirm-title">
      <h3 id="iris-confirm-title">{confirm.title}</h3>
      <p>{confirm.detail}</p>
      <div>
        <button type="button" disabled={busy} onClick={() => setConfirm(null)}>{es ? "Cancelar" : "Cancel"}</button>
        <button type="button" disabled={busy} onClick={() => void confirm.run()}>{busy ? (es ? "Guardando…" : "Saving…") : (es ? "Confirmar" : "Confirm")}</button>
      </div>
    </div>}
  </section>;
}
