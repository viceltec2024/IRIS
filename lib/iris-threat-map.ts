/**
 * Eventos del mapa. Solo filas que ya existen en una fuente.
 * No hay generador, ni jitter, ni tráfico de relleno.
 */

import { countryCentroid, isNonPublicIp } from "./iris-geo.ts";

export type ThreatScope = "iris" | "global";
export type ThreatSeverity = "low" | "medium" | "high";
export type ThreatSource = "iris" | "feodo" | "dshield";

export type ThreatEvent = {
  id: string;
  scope: ThreatScope;
  source: ThreatSource;
  sourceLabel: string;
  severity: ThreatSeverity;
  at: string;
  ip: string | null;
  country: string | null;
  lat: number | null;
  lon: number | null;
  title: string;
  detail: string;
  located: boolean;
};

export type FeedStatus = {
  id: ThreatSource | "iris";
  label: string;
  ok: boolean;
  count: number;
  detail: string;
};

const FEODO_LABEL = "abuse.ch Feodo Tracker";
const DSHIELD_LABEL = "SANS ISC / DShield";
const IRIS_LABEL = "IRIS";

function place(country: string | null | undefined): { country: string | null; lat: number | null; lon: number | null; located: boolean } {
  const code = String(country || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "ZZ") return { country: code || null, lat: null, lon: null, located: false };
  const point = countryCentroid(code);
  if (!point) return { country: code, lat: null, lon: null, located: false };
  return { country: code, lat: point.lat, lon: point.lon, located: true };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function parseFeodo(payload: unknown, fetchedAt: string): ThreatEvent[] {
  if (!Array.isArray(payload)) return [];
  const events: ThreatEvent[] = [];
  for (const row of payload) {
    const record = asRecord(row);
    if (!record) continue;
    const ip = String(record.ip_address || "").trim();
    if (!ip || isNonPublicIp(ip)) continue;
    const placed = place(String(record.country || ""));
    const online = String(record.status || "").toLowerCase() === "online";
    const at = String(record.last_online || record.first_seen || fetchedAt);
    events.push({
      id: `feodo:${ip}:${record.port || ""}`,
      scope: "global",
      source: "feodo",
      sourceLabel: FEODO_LABEL,
      severity: online ? "high" : "medium",
      at,
      ip,
      country: placed.country,
      lat: placed.lat,
      lon: placed.lon,
      title: `${String(record.malware || "C2")} · ${ip}`,
      detail: online ? "C2 marcado online por Feodo." : "C2 visto por Feodo, ahora offline.",
      located: placed.located,
    });
  }
  return events.slice(0, 80);
}

export function parseDshield(payload: unknown, fetchedAt: string, countryOf: (ip: string) => string | null): ThreatEvent[] {
  if (!Array.isArray(payload)) return [];
  const events: ThreatEvent[] = [];
  for (const row of payload) {
    const record = asRecord(row);
    if (!record) continue;
    const ip = String(record.ip || record.source || "").trim();
    if (!ip || isNonPublicIp(ip)) continue;
    const attacks = Number(record.attacks || record.reports || 0);
    const placed = place(countryOf(ip));
    events.push({
      id: `dshield:${ip}`,
      scope: "global",
      source: "dshield",
      sourceLabel: DSHIELD_LABEL,
      severity: Number.isFinite(attacks) && attacks >= 100 ? "high" : "medium",
      at: String(record.lastseen || fetchedAt),
      ip,
      country: placed.country,
      lat: placed.lat,
      lon: placed.lon,
      title: `${ip} · ${Number.isFinite(attacks) ? attacks : 0} reportes`,
      detail: "Origen público agregado por SANS ISC. El país sale de la base offline, no de una posición aleatoria.",
      located: placed.located,
    });
  }
  return events.slice(0, 40);
}

export type AuditAttack = {
  id: number | string;
  action: string;
  outcome?: string;
  createdAt?: string;
  metadata?: string;
};

function metadataIp(metadata: string | undefined): { ip: string | null; country: string | null } {
  if (!metadata) return { ip: null, country: null };
  try {
    const parsed = JSON.parse(metadata) as { ip?: unknown; country?: unknown };
    const ip = typeof parsed.ip === "string" ? parsed.ip.trim() : null;
    const country = typeof parsed.country === "string" ? parsed.country.trim().toUpperCase() : null;
    return { ip: ip || null, country: country && /^[A-Z]{2}$/.test(country) ? country : null };
  } catch {
    return { ip: null, country: null };
  }
}

export function parseIrisAudit(rows: AuditAttack[], countryOf: (ip: string) => string | null): ThreatEvent[] {
  const events: ThreatEvent[] = [];
  for (const row of rows) {
    const action = String(row.action || "");
    const denied = String(row.outcome || "").toUpperCase() === "DENIED";
    const guardian = /GUARDIAN/i.test(action);
    const login = /LOGIN|PASSWORD|PASSKEY/i.test(action) && denied;
    const limited = denied && /rate_limited|RATE/i.test(`${action} ${row.metadata || ""}`);
    if (!guardian && !login && !limited) continue;
    const meta = metadataIp(row.metadata);
    const local = !meta.ip || isNonPublicIp(meta.ip);
    const country = meta.country || (meta.ip && !local ? countryOf(meta.ip) : null);
    const placed = local ? { country: null, lat: null, lon: null, located: false } : place(country);
    events.push({
      id: `iris:${row.id}`,
      scope: "iris",
      source: "iris",
      sourceLabel: IRIS_LABEL,
      severity: guardian ? "high" : "medium",
      at: String(row.createdAt || ""),
      ip: meta.ip,
      country: placed.country,
      lat: placed.lat,
      lon: placed.lon,
      title: action.replaceAll("_", " "),
      detail: local
        ? "Evento real de IRIS sin IP pública. No se inventa un país."
        : "Evento real de IRIS. El punto es el centroide del país.",
      located: placed.located,
    });
  }
  return events;
}

export function projectEquirectangular(lat: number, lon: number) {
  return { x: lon + 180, y: 90 - lat };
}

/** Une listas ya construidas. No añade filas. */
export function assembleThreatMap(iris: ThreatEvent[], global: ThreatEvent[]) {
  return {
    iris: iris.filter(item => item.scope === "iris"),
    global: global.filter(item => item.scope === "global"),
  };
}
