"use client";

/* eslint-disable react-hooks/set-state-in-effect -- the panel loads the Jira cache on mount */
import { useEffect, useState } from "react";
import { ArrowClockwise, Bug, CheckCircle, ClockCountdown, Kanban, LockKey, UsersThree, Warning } from "@phosphor-icons/react";
import type { Language } from "./dashboard-i18n";

/**
 * IRIS Jira Integration — panel "Project Management" (Fase 1, solo lectura).
 * No recibe ni maneja credenciales: solo consume /api/iris-jira.
 */

type JiraIssue = {
  key: string;
  projectKey: string;
  summary: string;
  summaryHeldByGuardian: boolean;
  statusName: string;
  statusCategory: "todo" | "in_progress" | "done";
  issueType: string;
  isBug: boolean;
  priority: string;
  isCritical: boolean;
  assigneeName: string | null;
  dueDate: string | null;
  resolvedAt: string | null;
  url: string;
};

type ProjectSummary = {
  key: string;
  total: number;
  done: number;
  inProgress: number;
  todo: number;
  progressPct: number;
  openBugs: number;
  criticalOpenBugs: number;
  overdue: number;
};

type JiraPayload = {
  status?: "ready" | "pending" | "not_linked" | "denied" | "error";
  keptNewerSync?: boolean;
  error?: string;
  message?: string;
  connection?: { siteUrl?: string; projectKeys?: string[]; missing?: string[]; invalid?: string[]; warnings?: string[] };
  permissions?: { canSync?: boolean };
  dashboard?: {
    syncedAt: string | null;
    windowDays: number;
    truncated: boolean;
    totals: { issues: number; open: number; done: number; openBugs: number; criticalOpenBugs: number; overdue: number };
    projects: ProjectSummary[];
    pending: JiraIssue[];
    completed: JiraIssue[];
    bugs: JiraIssue[];
    overdue: JiraIssue[];
    assignees: Array<{ name: string; open: number; overdue: number }>;
  };
};

type Tab = "pending" | "overdue" | "bugs" | "completed" | "assignees";

function formatDate(value: string | null, es: boolean) {
  if (!value) return es ? "Sin fecha" : "No date";
  const time = Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value);
  if (!Number.isFinite(time)) return value;
  return new Date(time).toLocaleDateString(es ? "es-ES" : "en-US", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

export default function IrisJiraPanel({ language }: { language: Language }) {
  const es = language === "es";
  const [payload, setPayload] = useState<JiraPayload>({});
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<Tab>("pending");

  async function refresh() {
    setLoading(true);
    try {
      const response = await fetch(`/api/iris-jira?language=${language}`, { cache: "no-store" });
      const data = await response.json() as JiraPayload;
      setPayload(response.ok ? data : { status: "error", error: data.error });
    } catch {
      setPayload({ status: "error", error: es ? "No se pudo cargar Project Management." : "Could not load Project Management." });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  async function sync() {
    setSyncing(true);
    setNotice("");
    try {
      const response = await fetch("/api/iris-jira", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "sync", language }),
      });
      const data = await response.json() as JiraPayload;
      if (!response.ok) {
        setNotice(data.error || data.message || (es ? "No se pudo sincronizar." : "Sync failed."));
        return;
      }
      setPayload(data);
      setNotice(data.keptNewerSync
        ? (es ? "Otra sincronización más reciente terminó antes; se muestran sus datos." : "A more recent sync finished first; showing its data.")
        : (es ? "Sincronizado con Jira (solo lectura)." : "Synced with Jira (read-only)."));
    } catch {
      setNotice(es ? "No se pudo contactar con IRIS." : "Could not reach IRIS.");
    } finally {
      setSyncing(false);
    }
  }

  const dashboard = payload.dashboard;
  const canSync = Boolean(payload.permissions?.canSync) && payload.status === "ready";
  const tabs: Array<[Tab, string, number]> = dashboard ? [
    ["pending", es ? "Pendientes" : "Pending", dashboard.totals.open],
    ["overdue", es ? "Atrasadas" : "Overdue", dashboard.totals.overdue],
    ["bugs", es ? "Bugs abiertos" : "Open bugs", dashboard.totals.openBugs],
    ["completed", es ? "Completadas" : "Completed", dashboard.totals.done],
    ["assignees", es ? "Responsables" : "Assignees", dashboard.assignees.length],
  ] : [];
  const list = dashboard && tab !== "assignees" ? dashboard[tab] : [];

  return <section className="module-panel iris-jira-panel">
    <div className="module-toolbar">
      <div>
        <h2>Project Management · Jira</h2>
        <p>{es
          ? "Solo lectura (Fase 1). IRIS no crea, edita, elimina ni mueve incidencias. Las credenciales viven solo en el backend."
          : "Read-only (Phase 1). IRIS never creates, edits, deletes, or transitions issues. Credentials live only in the backend."}</p>
      </div>
      <div className="jira-toolbar-actions">
        <span className="audit-total"><LockKey weight="duotone" /> {es ? "SOLO LECTURA" : "READ-ONLY"}</span>
        {canSync && <button type="button" className="jira-sync" disabled={syncing} onClick={() => void sync()}>
          <ArrowClockwise /> {syncing ? (es ? "Sincronizando…" : "Syncing…") : (es ? "Sincronizar" : "Sync")}
        </button>}
      </div>
    </div>

    {notice && <p className="jira-notice">{notice}</p>}

    {loading && !payload.status && <p className="jira-empty">{es ? "Cargando proyectos…" : "Loading projects…"}</p>}

    {(payload.status === "pending" || payload.status === "not_linked") && <div className="jira-pending">
      <Warning weight="duotone" />
      <div>
        <h3>{payload.status === "pending" ? (es ? "Conexión con Jira pendiente" : "Jira connection pending") : (es ? "Jira no vinculado a esta organización" : "Jira not linked to this organization")}</h3>
        <p>{payload.message}</p>
        {payload.connection?.missing?.length ? <p><b>{es ? "Faltan:" : "Missing:"}</b> {payload.connection.missing.join(", ")}</p> : null}
        {payload.connection?.invalid?.length ? <p><b>{es ? "No válidas:" : "Invalid:"}</b> {payload.connection.invalid.join(", ")}</p> : null}
        {payload.status === "pending" && (payload.connection?.missing?.length || payload.connection?.invalid?.length)
          ? <p>{es ? "Configúralas en las variables seguras del backend (ver docs/IRIS-JIRA-INTEGRATION.md)." : "Set them in the backend secure variables (see docs/IRIS-JIRA-INTEGRATION.md)."}</p>
          : null}
      </div>
    </div>}

    {(payload.status === "error" || payload.status === "denied") && <p className="jira-notice error">{payload.error}</p>}

    {payload.status === "ready" && dashboard && <>
      <div className="jira-metrics">
        <span><b>{dashboard.totals.open}</b>{es ? "Abiertas" : "Open"}</span>
        <span><b>{dashboard.totals.done}</b>{es ? `Completadas (${dashboard.windowDays} días)` : `Done (${dashboard.windowDays} days)`}</span>
        <span className={dashboard.totals.overdue ? "warn" : ""}><b>{dashboard.totals.overdue}</b>{es ? "Atrasadas" : "Overdue"}</span>
        <span className={dashboard.totals.criticalOpenBugs ? "crit" : ""}><b>{dashboard.totals.openBugs}</b>{es ? `Bugs (${dashboard.totals.criticalOpenBugs} críticos)` : `Bugs (${dashboard.totals.criticalOpenBugs} critical)`}</span>
      </div>
      <p className="jira-sync-line">
        {dashboard.syncedAt
          ? `${es ? "Última sincronización" : "Last sync"}: ${new Date(dashboard.syncedAt).toLocaleString(es ? "es-ES" : "en-US")}`
          : (es ? "Aún no se ha sincronizado. Pulsa Sincronizar para leer Jira." : "Not synced yet. Press Sync to read Jira.")}
        {dashboard.truncated ? (es ? " · Recortado al máximo configurado." : " · Truncated at the configured maximum.") : ""}
      </p>

      <div className="jira-projects">
        {dashboard.projects.map(project => <article key={project.key}>
          <header><Kanban weight="duotone" /><strong>{project.key}</strong><em title={es ? `Completado en la ventana de ${dashboard.windowDays} días` : `Done in the ${dashboard.windowDays}-day window`}>{project.progressPct}%</em></header>
          <div className="jira-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={project.progressPct} aria-label={`${project.key} ${project.progressPct}%`}><i style={{ width: `${project.progressPct}%` }} /></div>
          <p>{project.done}/{project.total} {es ? `completadas (ventana de ${dashboard.windowDays} días)` : `done (${dashboard.windowDays}-day window)`} · {project.inProgress} {es ? "en curso" : "in progress"} · {project.todo} {es ? "por hacer" : "to do"}</p>
          <p>{project.overdue} {es ? "atrasadas" : "overdue"} · {project.openBugs} bugs ({project.criticalOpenBugs} {es ? "críticos" : "critical"})</p>
        </article>)}
      </div>

      <div className="jira-tabs" role="tablist">
        {tabs.map(([id, label, count]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}>{label} <b>{count}</b></button>)}
      </div>

      {tab === "assignees" ? <ul className="jira-issues">
        {dashboard.assignees.length === 0 && <li className="jira-empty">{es ? "Sin tareas abiertas." : "No open tasks."}</li>}
        {dashboard.assignees.map(row => <li key={row.name}><UsersThree /><span className="jira-summary">{row.name}</span><span>{row.open} {es ? "abiertas" : "open"}</span><span className={row.overdue ? "warn" : ""}>{row.overdue} {es ? "atrasadas" : "overdue"}</span></li>)}
      </ul> : <ul className="jira-issues">
        {list.length === 0 && <li className="jira-empty">{es ? "Nada en esta vista." : "Nothing in this view."}</li>}
        {list.map(issue => <li key={issue.key} className={issue.isCritical && issue.statusCategory !== "done" ? "crit" : ""}>
          {issue.statusCategory === "done" ? <CheckCircle /> : issue.isBug ? <Bug /> : <ClockCountdown />}
          <a href={issue.url} target="_blank" rel="noopener noreferrer">{issue.key}</a>
          <span className="jira-summary" title={issue.summaryHeldByGuardian ? (es ? "Guardian retuvo este texto por seguridad" : "Guardian held this text") : undefined}>{issue.summary || "—"}</span>
          <span>{issue.statusName}</span>
          <span>{issue.priority}</span>
          <span>{issue.assigneeName || (es ? "Sin asignar" : "Unassigned")}</span>
          <span>{tab === "completed" ? formatDate(issue.resolvedAt, es) : formatDate(issue.dueDate, es)}</span>
        </li>)}
      </ul>}
    </>}
  </section>;
}
