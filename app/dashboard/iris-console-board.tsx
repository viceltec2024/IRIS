"use client";

import { useEffect, useMemo, useState } from "react";
import "./iris-console.css";
import IrisConsoleEye from "./iris-console-eye";
import IrisProviderStatus from "./iris-provider-status";
import IrisThreatMapPanel from "./iris-threat-map-panel";
import IrisControlDesk from "./iris-control-desk";
import {
  aclPolicyMatrix,
  alertSeverityMatrix,
  capabilityHistogram,
  filterLadder,
  guardianBuckets,
  postureHeadline,
  radialMap,
  scoreLadder,
  sparklinePoints,
  tickerFromAudit,
  type AuditLike,
  type LadderKind,
} from "../../lib/iris-console-model";

type IncidentRow = { id: string; title: string; subject: string; severity: string; status: string; time: string };
type ProviderRow = { id: string; configured?: boolean };

export function IrisTicker({ events, language }: { events: AuditLike[]; language: "es" | "en" }) {
  const [now, setNow] = useState<string | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date().toISOString());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);
  const items = tickerFromAudit(events, language);
  const loop = items.length > 1 ? [...items, ...items] : items;
  return <div className="iris-ticker" role="region" aria-label={language === "es" ? "Cinta de eventos reales" : "Live event tape"}>
    <strong>IRIS // SECURE ACCESS</strong>
    <div className="iris-ticker-window">
      <div className={`iris-ticker-track${items.length > 1 ? " moving" : ""}`}>
        {loop.map((item, index) => <span key={`${item.id}-${index}`} data-tone={item.tone}>{item.text}</span>)}
      </div>
    </div>
    <time dateTime={now || undefined}>{now ? `${now.slice(11, 19)} UTC` : "--:--:-- UTC"}</time>
  </div>;
}

export default function IrisConsoleBoard({
  language,
  approvals,
  alerts,
  critical,
  online,
  devices,
  health,
  audit,
  ladderDevices,
  ladderAgents,
  ladderMissions,
  incidents,
  activity,
  filter,
  onFilter,
  onOpenIncident,
  onOpenSection,
  queueError,
  statusLabel,
}: {
  language: "es" | "en";
  approvals: number;
  alerts: number;
  critical: number;
  online: number;
  devices: number;
  health: number | null;
  audit: AuditLike[];
  ladderDevices: Array<{ id: string; name: string; status: string; healthScore?: number | null }>;
  ladderAgents: Array<{ id: string; name: string }>;
  ladderMissions: Array<{ id: string; objective: string; status: string }>;
  incidents: IncidentRow[];
  activity: IncidentRow[];
  filter: string;
  onFilter: (value: string) => void;
  onOpenIncident: (id: string) => void;
  onOpenSection: (section: "creator" | "mission" | "approvals" | "alerts") => void;
  queueError: string;
  statusLabel: (status: string) => string;
}) {
  const es = language === "es";
  const [ladderFilter, setLadderFilter] = useState<"all" | LadderKind>("all");
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/iris-providers/status", { cache: "no-store" })
      .then(async response => {
        const data = await response.json() as { providers?: ProviderRow[] };
        if (!cancelled && response.ok) setProviders(data.providers || []);
      })
      .catch(() => {
        if (!cancelled) setProviders([]);
      });
    return () => { cancelled = true; };
  }, []);
  const posture = postureHeadline({ approvals, alerts, critical, online, devices, health, guardianBlocks: audit.filter(item => /GUARDIAN/i.test(item.action)).length }, language);
  const matrix = aclPolicyMatrix();
  const threats = alertSeverityMatrix(incidents.map(item => ({ code: item.severity, severity: item.severity })));
  const series = guardianBuckets(audit);
  const line = sparklinePoints(series.map(bucket => bucket.count), 220, 64);
  const bars = capabilityHistogram(language);
  const barMax = Math.max(...bars.map(bar => bar.count), 1);
  const nodes = radialMap(providers, devices);
  const rows = filterLadder(scoreLadder({
    devices: ladderDevices,
    agents: ladderAgents,
    missions: ladderMissions,
  }), ladderFilter);
  const guardianTotal = series.reduce((sum, bucket) => sum + bucket.count, 0);
  const filters = [
    ["All", es ? "TODAS" : "ALL"],
    ["Critical", es ? "CRÍTICA" : "CRITICAL"],
    ["High", es ? "ALTA" : "HIGH"],
    ["Medium", es ? "MEDIA" : "MEDIUM"],
  ] as const;

  const placed = useMemo(() => nodes.map((node, index) => {
    if (node.state === "core") return { ...node, x: 50, y: 50 };
    const orbit = nodes.filter(item => item.state !== "core");
    const slot = orbit.findIndex(item => item.id === node.id);
    const angle = (slot / Math.max(orbit.length, 1)) * Math.PI * 2 - Math.PI / 2;
    return { ...node, x: 50 + Math.cos(angle) * 36, y: 50 + Math.sin(angle) * 36, index };
  }), [nodes]);

  return <div className="iris-board">
    <section className={`iris-panel iris-posture tone-${posture.tone}`} aria-label={posture.label}>
      <header>POSTURA</header>
      <p className="iris-kicker">{posture.label}</p>
      <strong>{posture.value}</strong>
      <ul>{posture.facts.map(fact => <li key={fact.label}><span>{fact.label}</span><b>{fact.value}</b></li>)}</ul>
      <button type="button" onClick={() => onOpenSection("approvals")}>{es ? "Abrir cola" : "Open queue"}</button>
    </section>

    <section className="iris-panel iris-radial" aria-label={es ? "Mapa de enlaces" : "Link map"}>
      <header>{es ? "MAPA DE ENLACES" : "LINK MAP"}</header>
      <p className="iris-note">{es ? "Configuración real. Listo no significa verificado en vivo." : "Real configuration. Ready does not mean live-verified."}</p>
      <div className="iris-radial-stage">
        {placed.filter(node => node.state !== "core").map(node => <svg key={`${node.id}-line`} className="iris-radial-lines" viewBox="0 0 100 100" aria-hidden="true"><line x1="50" y1="50" x2={node.x} y2={node.y} /></svg>)}
        {placed.map(node => <span key={node.id} className={`iris-node state-${node.state}`} style={{ left: `${node.x}%`, top: `${node.y}%` }}>{node.label}</span>)}
      </div>
    </section>

    <section className="iris-panel iris-osc" aria-label={es ? "Bloqueos de Guardian" : "Guardian blocks"}>
      <header>GUARDIAN</header>
      <p className="iris-note">{es ? `${guardianTotal} bloqueos en las últimas 12 h del registro cargado.` : `${guardianTotal} blocks in the last 12 h of the loaded log.`}</p>
      {line ? <svg viewBox="0 0 220 64" className="iris-line" role="img" aria-label={es ? "Serie real de bloqueos" : "Real block series"}><polyline points={line} /></svg> : <p className="iris-empty">{es ? "Sin serie: hace falta más de una hora con bloqueos. No se dibuja una curva de relleno." : "No series: more than one hour with blocks is required. No filler curve is drawn."}</p>}
      <div className="iris-buckets">{series.map(bucket => <i key={bucket.label} title={`${bucket.label}: ${bucket.count}`} style={{ height: `${guardianTotal ? 8 + (bucket.count / Math.max(...series.map(item => item.count), 1)) * 28 : 4}px` }} />)}</div>
    </section>

    <section className="iris-panel iris-heat" aria-label={es ? "Matriz de política ACL" : "ACL policy matrix"}>
      <header>ACL</header>
      <p className="iris-note">{es ? `Política, no telemetría. Alertas reales en esta vista: ${threats.total}.` : `Policy, not telemetry. Real alerts in this view: ${threats.total}.`}</p>
      <div className="iris-heat-grid">
        {matrix.map(cell => <span key={cell.tool} className={`heat-${cell.decision}`} title={cell.tool}>{cell.tool.replaceAll("_", " ")}</span>)}
      </div>
    </section>

    <section className="iris-panel iris-eye-panel">
      <header>IRIS</header>
      <IrisConsoleEye
        label={es ? "Visual del enjambre. No es una métrica." : "Swarm visual. Not a metric."}
        pauseLabel={es ? "Pausar visual" : "Pause visual"}
        resumeLabel={es ? "Reanudar visual" : "Resume visual"}
      />
    </section>

    <section className="iris-panel iris-ladder" aria-label={es ? "Escalera de estado" : "Status ladder"}>
      <header>{es ? "ESCALERA" : "LADDER"}</header>
      <div className="iris-filters" role="tablist">
        {(["all", "device", "agent", "mission"] as const).map(kind => <button type="button" key={kind} role="tab" aria-selected={ladderFilter === kind} className={ladderFilter === kind ? "active" : ""} onClick={() => setLadderFilter(kind)}>{kind === "all" ? (es ? "TODO" : "ALL") : kind === "device" ? "MAC" : kind === "agent" ? (es ? "AGENTES" : "AGENTS") : (es ? "MISIONES" : "MISSIONS")}</button>)}
      </div>
      {rows.length === 0 && <p className="iris-empty">{es ? "Nada en esta escala. Un Mac, un agente o una misión real aparece aquí. No hay puntaje inventado." : "Nothing on this ladder. A real Mac, agent, or mission shows up here. No invented score."}</p>}
      <ol>
        {rows.map(row => <li key={`${row.kind}-${row.id}`}>
          <b className={row.score !== null && row.score < 60 ? "bad" : row.score !== null ? "ok" : "idle"}>{row.score === null ? "—" : row.score}</b>
          <div><strong>{row.name}</strong><small>{row.kind} · {row.status}</small></div>
          {row.kind === "agent" && <button type="button" onClick={() => onOpenSection("creator")}>{es ? "Revisar" : "Review"}</button>}
          {row.kind === "mission" && <button type="button" onClick={() => onOpenSection("mission")}>{es ? "Abrir" : "Open"}</button>}
          {row.kind === "device" && <button type="button" onClick={() => onOpenSection("alerts")}>{es ? "Alertas" : "Alerts"}</button>}
        </li>)}
      </ol>
    </section>

    <section className="iris-panel iris-providers">
      <IrisProviderStatus language={language} />
    </section>

    <section className="iris-panel iris-queues" aria-label={es ? "Colas de aprobación" : "Approval queues"}>
      <header>{es ? "COLAS HUMANAS" : "HUMAN QUEUES"}</header>
      {queueError && <p className="iris-empty" role="alert">{queueError}</p>}
      <div className="iris-queue-grid">
        <article>
          <h3>{es ? "INCIDENTES" : "INCIDENTS"} <b>{incidents.length}</b></h3>
          {incidents.length === 0 && <p>{es ? "Sin incidentes abiertos." : "No open incidents."}</p>}
          {incidents.slice(0, 3).map(item => <button type="button" key={item.id} onClick={() => onOpenIncident(item.id)}><span>{item.title}</span><small>{item.severity} · {statusLabel(item.status)}</small></button>)}
        </article>
        <article>
          <h3>{es ? "AGENTES" : "AGENTS"} <b>{ladderAgents.length}</b></h3>
          {ladderAgents.length === 0 && <p>{es ? "Ningún agente espera aprobación." : "No agent is waiting for approval."}</p>}
          {ladderAgents.slice(0, 3).map(agent => <button type="button" key={agent.id} onClick={() => onOpenSection("creator")}><span>{agent.name}</span><small>{es ? "Aprobación humana" : "Human approval"}</small></button>)}
        </article>
        <article>
          <h3>{es ? "MISIONES" : "MISSIONS"} <b>{ladderMissions.length}</b></h3>
          {ladderMissions.length === 0 && <p>{es ? "Ninguna misión espera aceptación." : "No mission is waiting for acceptance."}</p>}
          {ladderMissions.slice(0, 3).map(mission => <button type="button" key={mission.id} onClick={() => onOpenSection("mission")}><span>{mission.objective}</span><small>{mission.status}</small></button>)}
        </article>
      </div>
    </section>

    <section className="iris-panel iris-span"><IrisThreatMapPanel language={language} /></section>
    <section className="iris-panel iris-span"><IrisControlDesk language={language} /></section>

    <section className="iris-panel iris-hist" aria-label={es ? "Histograma de capacidades" : "Capability histogram"}>
      <header>{es ? "CAPACIDADES" : "CAPABILITIES"}</header>
      <p className="iris-note">{es ? "Conteo de la auditoría de código. No es un benchmark de producción." : "Code-audit counts. Not a production benchmark."}</p>
      <div className="iris-bars">
        {bars.map(bar => <div key={bar.id}><span style={{ height: `${(bar.count / barMax) * 72}px` }} data-tone={bar.tone} /><small>{bar.count}</small><em>{bar.label}</em></div>)}
      </div>
    </section>

    <section className="iris-panel iris-incidents">
      <header>{es ? "ACTIVIDAD REAL" : "REAL ACTIVITY"}</header>
      <div className="iris-filters">
        {filters.map(([value, label]) => <button type="button" key={value} className={filter === value ? "active" : ""} onClick={() => onFilter(value)}>{label}</button>)}
      </div>
      {activity.length === 0 && <p className="iris-empty">{es ? "Sin incidentes reales en este filtro. El agente, la wallet o una compra los crean." : "No live incidents in this filter. The agent, wallet, or a purchase creates them."}</p>}
      <ul>
        {activity.map(item => <li key={item.id}><button type="button" onClick={() => onOpenIncident(item.id)}><b data-severity={item.severity.toLowerCase()}>{item.severity}</b><span><strong>{item.title}</strong><small>{item.subject}</small></span><em>{statusLabel(item.status)}</em></button></li>)}
      </ul>
    </section>
  </div>;
}
