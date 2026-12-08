/**
 * Datos de la consola visual de IRIS.
 * Cada número sale de entradas reales (auditoría, ACL, dispositivos, capacidades).
 * Si no hay serie, no se inventa una curva.
 */

import { PRIORITY_CAPABILITIES, type CapabilityClass } from "./iris-capability-audit.ts";
import { authorizeTool, FORBIDDEN_TOOLS, IRIS_TOOLS } from "./iris-tool-acl.ts";

export type ConsoleTone = "ok" | "warn" | "bad" | "idle" | "info";

export type TickerItem = {
  id: string;
  text: string;
  tone: ConsoleTone;
};

export type AuditLike = {
  id: number | string;
  action: string;
  outcome?: string;
  createdAt?: string;
};

export function tickerFromAudit(events: AuditLike[], language: "es" | "en" = "es"): TickerItem[] {
  const es = language === "es";
  if (!events.length) {
    return [{
      id: "empty",
      text: es ? "SIN EVENTOS EN EL REGISTRO · IRIS NO INVENTA ACTIVIDAD" : "NO AUDIT EVENTS · IRIS DOES NOT INVENT ACTIVITY",
      tone: "idle",
    }];
  }
  return events.slice(0, 16).map(event => {
    const action = String(event.action || "EVENT").replaceAll("_", " ");
    const outcome = String(event.outcome || "").toUpperCase();
    const tone: ConsoleTone = /DENIED|FAIL|BLOCK/i.test(`${action} ${outcome}`)
      ? "bad"
      : /PENDING|WAIT/i.test(outcome)
        ? "warn"
        : outcome === "SUCCESS"
          ? "ok"
          : "info";
    return {
      id: String(event.id),
      text: `${action}${outcome ? ` · ${outcome}` : ""}`,
      tone,
    };
  });
}

export type AclCell = {
  tool: string;
  decision: "blocked" | "human" | "allowed";
};

/** Política real del ACL. No es un conteo de ataques. */
export function aclPolicyMatrix(): AclCell[] {
  const cells: AclCell[] = [];
  for (const tool of FORBIDDEN_TOOLS) {
    const decision = authorizeTool({ tool });
    cells.push({ tool, decision: decision.allowed ? "allowed" : "blocked" });
  }
  for (const tool of IRIS_TOOLS) {
    const decision = authorizeTool({ tool, allowedTools: [tool], humanApproved: false });
    if (!decision.allowed && decision.reason === "human_approval_required") {
      cells.push({ tool, decision: "human" });
    } else if (!decision.allowed) {
      cells.push({ tool, decision: "blocked" });
    } else {
      cells.push({ tool, decision: "allowed" });
    }
  }
  return cells;
}

export type AlertLike = { code?: string; severity?: string };

const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;

export function alertSeverityMatrix(alerts: AlertLike[]) {
  const categories = [...new Set(alerts.map(item => String(item.code || "OTRO").split("_")[0] || "OTRO"))].slice(0, 6);
  const cells = categories.flatMap(category => SEVERITIES.map(severity => ({
    category,
    severity,
    count: alerts.filter(item => String(item.code || "OTRO").startsWith(category) && String(item.severity || "").toUpperCase() === severity).length,
  })));
  return { categories, severities: [...SEVERITIES], cells, total: alerts.length };
}

export type GuardianBucket = { label: string; count: number };

export function guardianBuckets(events: AuditLike[], now = Date.now(), hours = 12): GuardianBucket[] {
  const span = Math.max(1, Math.min(hours, 24));
  const buckets: GuardianBucket[] = [];
  for (let index = span - 1; index >= 0; index -= 1) {
    const start = now - (index + 1) * 60 * 60 * 1000;
    const end = now - index * 60 * 60 * 1000;
    const label = new Date(end).toISOString().slice(11, 13);
    const count = events.filter(event => {
      if (!/GUARDIAN/i.test(event.action || "")) return false;
      const at = Date.parse(event.createdAt || "");
      return Number.isFinite(at) && at > start && at <= end;
    }).length;
    buckets.push({ label, count });
  }
  return buckets;
}

/** Solo dibuja una línea si hay al menos dos horas con bloqueos reales. */
export function sparklinePoints(counts: number[], width = 120, height = 28): string | null {
  if (counts.filter(count => count > 0).length < 2) return null;
  const max = Math.max(...counts, 1);
  return counts.map((count, index) => {
    const x = counts.length === 1 ? 0 : (index / (counts.length - 1)) * width;
    const y = height - (count / max) * (height - 2) - 1;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
}

export type LadderKind = "device" | "agent" | "mission";

export type LadderRow = {
  id: string;
  name: string;
  kind: LadderKind;
  status: string;
  score: number | null;
};

export function scoreLadder(input: {
  devices?: Array<{ id: string; name: string; status: string; healthScore?: number | null }>;
  agents?: Array<{ id: string; name: string; status?: string }>;
  missions?: Array<{ id: string; objective: string; status: string }>;
}): LadderRow[] {
  const devices = (input.devices || []).map(device => ({
    id: device.id,
    name: device.name,
    kind: "device" as const,
    status: device.status,
    score: device.status === "ONLINE" && typeof device.healthScore === "number" ? device.healthScore : null,
  }));
  const agents = (input.agents || []).map(agent => ({
    id: agent.id,
    name: agent.name,
    kind: "agent" as const,
    status: agent.status || "awaiting_approval",
    score: null,
  }));
  const missions = (input.missions || []).map(mission => ({
    id: mission.id,
    name: mission.objective,
    kind: "mission" as const,
    status: mission.status,
    score: null,
  }));
  return [...devices, ...agents, ...missions].slice(0, 12);
}

export function filterLadder(rows: LadderRow[], kind: "all" | LadderKind) {
  return kind === "all" ? rows : rows.filter(row => row.kind === kind);
}

export type HistogramBar = { id: string; label: string; count: number; tone: ConsoleTone };

const CLASS_TONE: Record<CapabilityClass, ConsoleTone> = {
  functional_proven: "ok",
  partial: "warn",
  not_implemented: "bad",
  not_verifiable: "idle",
};

const CLASS_LABEL: Record<CapabilityClass, { es: string; en: string }> = {
  functional_proven: { es: "PROBADA", en: "PROVEN" },
  partial: { es: "PARCIAL", en: "PARTIAL" },
  not_implemented: { es: "AUSENTE", en: "MISSING" },
  not_verifiable: { es: "NO VERIFICABLE", en: "UNVERIFIABLE" },
};

/** Conteo de la auditoría de código. No es un benchmark de producción. */
export function capabilityHistogram(language: "es" | "en" = "es"): HistogramBar[] {
  const order: CapabilityClass[] = ["functional_proven", "partial", "not_implemented", "not_verifiable"];
  return order.map(id => ({
    id,
    label: CLASS_LABEL[id][language],
    count: PRIORITY_CAPABILITIES.filter(item => item.classification === id).length,
    tone: CLASS_TONE[id],
  }));
}

export type RadialNode = {
  id: string;
  label: string;
  state: "core" | "ready" | "missing" | "device";
};

export function radialMap(providers: Array<{ id: string; configured?: boolean }>, deviceCount: number): RadialNode[] {
  const nodes: RadialNode[] = [{ id: "iris", label: "IRIS", state: "core" }];
  for (const provider of providers) {
    const ready = provider.id === "local" || provider.configured === true;
    nodes.push({
      id: provider.id,
      label: provider.id.toUpperCase(),
      state: ready ? "ready" : "missing",
    });
  }
  nodes.push({
    id: "devices",
    label: `MAC ${deviceCount}`,
    state: "device",
  });
  return nodes;
}

export type Posture = {
  value: string;
  label: string;
  tone: ConsoleTone;
  facts: Array<{ label: string; value: string }>;
};

export function postureHeadline(input: {
  approvals: number;
  alerts: number;
  critical: number;
  online: number;
  devices: number;
  health: number | null;
  guardianBlocks: number;
}, language: "es" | "en" = "es"): Posture {
  const es = language === "es";
  const tone: ConsoleTone = input.critical > 0 ? "bad" : input.approvals > 0 || input.alerts > 0 ? "warn" : input.devices === 0 ? "idle" : "ok";
  return {
    value: String(input.approvals),
    label: es ? "APROBACIONES PENDIENTES" : "PENDING APPROVALS",
    tone,
    facts: [
      { label: es ? "SALUD" : "HEALTH", value: input.health === null ? (es ? "SIN AGENTE" : "NO AGENT") : String(input.health) },
      { label: es ? "EN LÍNEA" : "ONLINE", value: `${input.online}/${input.devices}` },
      { label: es ? "ALERTAS" : "ALERTS", value: String(input.alerts) },
      { label: "GUARDIAN", value: String(input.guardianBlocks) },
    ],
  };
}
