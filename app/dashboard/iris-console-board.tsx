"use client";

import { useEffect, useState } from "react";
import "./iris-console.css";
import IrisProviderStatus from "./iris-provider-status";
import IrisThreatMapPanel from "./iris-threat-map-panel";
import IrisControlDesk from "./iris-control-desk";
import {
  aclPolicyMatrix,
  alertSeverityMatrix,
  capabilityHistogram,
  buildLinkMap,
  filterLadder,
  groupLadder,
  guardianBuckets,
  postureHeadline,
  providerTraffic,
  recentActivity,
  scoreLadder,
  sparklinePoints,
  tickerFromAudit,
  type AuditLike,
  type LadderKind,
} from "../../lib/iris-console-model";

type IncidentRow = { id: string; title: string; subject: string; severity: string; status: string; time: string };
type ProbeRow = { id: string; status?: string; configured?: boolean; durationMs?: number | null; detail?: string };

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
  const [ladderShown, setLadderShown] = useState(6);
  const [activityId, setActivityId] = useState<string | null>(null);
  const [clock, setClock] = useState<number | null>(null);
  const [probes, setProbes] = useState<ProbeRow[]>([]);
  const [probeState, setProbeState] = useState<"loading" | "ready" | "error">("loading");
  const [probeError, setProbeError] = useState("");
  useEffect(() => {
    const tick = () => setClock(Date.now());
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void fetch("/api/iris-providers/status?probe=1", { cache: "no-store" })
        .then(async response => {
          const data = await response.json() as { probeSummary?: { providers?: ProbeRow[] }; error?: string };
          if (!response.ok) throw new Error(data.error || "probe");
          if (!cancelled) {
            setProbes(data.probeSummary?.providers || []);
            setProbeState("ready");
            setProbeError("");
          }
        })
        .catch(() => {
          if (!cancelled) {
            setProbeState("error");
            setProbeError(es ? "La sonda no respondió." : "The probe did not respond.");
          }
        });
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [es]);
  const posture = postureHeadline({ approvals, alerts, critical, online, devices, health, guardianBlocks: audit.filter(item => /GUARDIAN/i.test(item.action)).length }, language);
  const matrix = aclPolicyMatrix();
  const threats = alertSeverityMatrix(incidents.map(item => ({ code: item.severity, severity: item.severity })));
  const series = guardianBuckets(audit);
  const line = sparklinePoints(series.map(bucket => bucket.count), 220, 64);
  const bars = capabilityHistogram(language);
  const barMax = Math.max(...bars.map(bar => bar.count), 1);
  const traffic = providerTraffic(audit);
  const links = buildLinkMap({ probes, devices: ladderDevices, traffic });
  const rows = groupLadder(filterLadder(scoreLadder({
    devices: ladderDevices,
    agents: ladderAgents,
    missions: ladderMissions,
  }), ladderFilter));
  const liveEvents = clock === null ? [] : recentActivity(audit, clock);
  const selectedActivity = liveEvents.find(item => item.id === activityId) || null;
  const guardianTotal = series.reduce((sum, bucket) => sum + bucket.count, 0);
  const filters = [
    ["All", es ? "TODAS" : "ALL"],
    ["Critical", es ? "CRÍTICA" : "CRITICAL"],
    ["High", es ? "ALTA" : "HIGH"],
    ["Medium", es ? "MEDIA" : "MEDIUM"],
  ] as const;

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
      <p className="iris-note">{probeError || (es ? "Sonda real cada 60 s. El grosor es el número de peticiones del registro. Sin sonda no se pinta como verificado." : "Real probe every 60 s. Thickness is the request count from the log. Without a probe it is not painted as verified.")}</p>
      {probeState === "loading" && <p className="iris-empty">{es ? "Sonda en curso." : "Probe in progress."}</p>}
      {probeState === "ready" && links.filter(node => node.id !== "iris").length === 0 && <p className="iris-empty">{es ? "Sin proveedores ni Macs." : "No providers or Macs."}</p>}
      <svg viewBox="0 0 100 100" className="iris-link-svg" role="img" aria-label={es ? "Enlaces desde el núcleo" : "Links from the core"}>
        {links.filter(node => node.id !== "iris").map((node, slot, orbit) => {
          const angle = (slot / Math.max(orbit.length, 1)) * Math.PI * 2 - Math.PI / 2;
          const x = 50 + Math.cos(angle) * 36;
          const y = 50 + Math.sin(angle) * 36;
          const width = node.requests === 0 ? 0.35 : Math.min(2.4, 0.45 + node.requests * 0.28);
          return <line key={node.id} className={`iris-edge ${node.state}`} x1="50" y1="50" x2={x} y2={y} strokeWidth={width} strokeDasharray={node.requests === 0 ? "1.5 1.5" : undefined} />;
        })}
        <circle cx="50" cy="50" r="2.4" fill="#9ad7ff" />
      </svg>
      <ul className="iris-link-list">
        {links.filter(node => node.id !== "iris").map(node => <li key={node.id}>
          <span className={`iris-node state-${node.state}`}>{node.label}</span>
          <small>
            {node.state === "device" ? node.sub : node.state === "live" ? (es ? "sonda ok" : "probe ok") : node.state === "failed" ? (es ? "sonda falló" : "probe failed") : node.state === "local" ? (es ? "listo en local" : "local ready") : node.state === "missing" ? (es ? "sin clave" : "no key") : (es ? "sin sonda" : "not probed")}
            {node.latencyMs !== null ? ` · ${node.latencyMs} ms` : ""}
            {` · ${node.requests} ${es ? "peticiones" : "requests"}`}
            {node.errors ? ` · ${node.errors} ${es ? "errores" : "errors"}` : ""}
          </small>
        </li>)}
      </ul>
      {ladderDevices.length === 0 && <p className="iris-empty">{es ? "0 Macs inscritos. No se dibuja un nodo falso." : "0 enrolled Macs. No fake node is drawn."}</p>}
    </section>

    <section className="iris-panel iris-osc" aria-label={es ? "Bloqueos de Guardian" : "Guardian blocks"}>
      <header>GUARDIAN</header>
      <p className="iris-note">{es ? `${guardianTotal} bloqueos en las últimas 12 h del registro cargado.` : `${guardianTotal} blocks in the last 12 h of the loaded log.`}</p>
      {line ? <svg viewBox="0 0 220 64" className="iris-line" role="img" aria-label={es ? "Serie real de bloqueos" : "Real block series"}><polyline points={line} /></svg> : <p className="iris-empty">{es ? "Sin serie: hace falta más de una hora con bloqueos. No se dibuja una curva de relleno." : "No series: more than one hour with blocks is required. No filler curve is drawn."}</p>}
      <div className="iris-buckets">{series.map(bucket => <i key={bucket.label} title={`${bucket.label}: ${bucket.count}`} style={{ height: `${guardianTotal ? 8 + (bucket.count / Math.max(...series.map(item => item.count), 1)) * 28 : 4}px` }} />)}</div>
    </section>

    <section className="iris-panel iris-heat" aria-label={es ? "Matriz de política ACL" : "ACL policy matrix"}>
      <header>ACL</header>
      <p className="iris-note">{es ? `Política, no telemetría. Incidentes abiertos en esta vista: ${threats.total}.` : `Policy, not telemetry. Open incidents in this view: ${threats.total}.`}</p>
      <div className="iris-heat-grid">
        {matrix.map(cell => <span key={cell.tool} className={`heat-${cell.decision}`} title={cell.tool}>{cell.tool.replaceAll("_", " ")}</span>)}
      </div>
    </section>

    <section className="iris-panel iris-activity" aria-label={es ? "Actividad reciente" : "Recent activity"}>
      <header>{es ? "ACTIVIDAD 30 MIN" : "ACTIVITY 30 MIN"}</header>
      <p className="iris-note">{es ? "Cada fila es un evento del registro. Si no hubo nada, la lista queda vacía." : "Each row is a log event. If nothing happened, the list stays empty."}</p>
      {clock === null && <p className="iris-empty">{es ? "Leyendo el registro." : "Reading the log."}</p>}
      {clock !== null && liveEvents.length === 0 && <p className="iris-empty">{es ? "Sin eventos en los últimos 30 minutos." : "No events in the last 30 minutes."}</p>}
      {liveEvents.length > 0 && <svg viewBox="0 0 180 40" className="iris-activity-plot" role="img" aria-label={es ? "Eventos reales de los últimos 30 minutos" : "Real events from the last 30 minutes"}>
        {liveEvents.slice(0, 24).map((item, index) => <circle key={item.id} cx={8 + ((30 - Math.min(item.ageMin, 30)) / 30) * 164} cy={6 + (index % 5) * 7} r="2.4" className={item.outcome === "DENIED" ? "bad" : "ok"} tabIndex={0} role="button" onClick={() => setActivityId(current => current === item.id ? null : item.id)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setActivityId(current => current === item.id ? null : item.id); } }}><title>{`${item.action} ${item.outcome}`.trim()}</title></circle>)}
      </svg>}
      <ul>
        {liveEvents.slice(0, 12).map(item => <li key={item.id}><button type="button" aria-pressed={activityId === item.id} onClick={() => setActivityId(current => current === item.id ? null : item.id)}>
          <strong>{item.action.replaceAll("_", " ")}</strong>
          <small>{item.outcome || "—"} · {item.ageMin} min</small>
        </button></li>)}
      </ul>
      {selectedActivity && <p className="iris-note">{selectedActivity.at} · {selectedActivity.action} · {selectedActivity.outcome || (es ? "sin resultado" : "no outcome")}</p>}
    </section>

    <section className="iris-panel iris-ladder" aria-label={es ? "Escalera de estado" : "Status ladder"}>
      <header>{es ? "ESCALERA" : "LADDER"}</header>
      <p className="iris-note">{es ? "El número es riesgo según el estado real, o 100 menos la salud medida si el Mac está en línea. Sin salud medida se muestra s/d. Las misiones iguales se agrupan." : "The number is risk from the real status, or 100 minus measured health when the Mac is online. Missing health shows n/a. Identical missions are grouped."}</p>
      <div className="iris-filters" role="tablist">
        {(["all", "device", "agent", "mission"] as const).map(kind => <button type="button" key={kind} role="tab" aria-selected={ladderFilter === kind} className={ladderFilter === kind ? "active" : ""} onClick={() => { setLadderFilter(kind); setLadderShown(6); }}>{kind === "all" ? (es ? "TODO" : "ALL") : kind === "device" ? "MAC" : kind === "agent" ? (es ? "AGENTES" : "AGENTS") : (es ? "MISIONES" : "MISSIONS")}</button>)}
      </div>
      {rows.length === 0 && <p className="iris-empty">{es ? "Nada en esta escala." : "Nothing on this ladder."}</p>}
      <ol>
        {rows.slice(0, ladderShown).map(row => <li key={`${row.kind}-${row.name}`}>
          <b className={row.risk !== null && row.risk >= 60 ? "bad" : row.risk === null ? "idle" : "ok"} title={es ? "Riesgo por estado" : "Status risk"}>{row.risk === null ? (es ? "s/d" : "n/a") : row.risk}</b>
          <div><strong title={row.name}>{row.name}{row.count > 1 ? ` ×${row.count}` : ""}</strong><small>{row.kind} · {row.status}</small></div>
          {row.kind === "agent" && <button type="button" onClick={() => onOpenSection("creator")}>{es ? "Revisar" : "Review"}</button>}
          {row.kind === "mission" && <button type="button" onClick={() => onOpenSection("mission")}>{es ? "Abrir" : "Open"}</button>}
          {row.kind === "device" && <button type="button" onClick={() => onOpenSection("alerts")}>{es ? "Alertas" : "Alerts"}</button>}
        </li>)}
      </ol>
      {rows.length > ladderShown && <button type="button" onClick={() => setLadderShown(count => count + 6)}>{es ? `Ver más (${rows.length - ladderShown})` : `Show more (${rows.length - ladderShown})`}</button>}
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
