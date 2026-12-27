"use client";

import { useEffect, useMemo, useState } from "react";
import { WORLD_LAND_PATH } from "./world-land";
import { projectEquirectangular } from "../../lib/iris-threat-map";

type ThreatEvent = {
  id: string;
  scope: "iris" | "global";
  source: "iris" | "feodo" | "dshield";
  sourceLabel: string;
  severity: "low" | "medium" | "high";
  at: string;
  ip: string | null;
  country: string | null;
  lat: number | null;
  lon: number | null;
  title: string;
  detail: string;
  located: boolean;
};

type FeedStatus = { id: string; label: string; ok: boolean; count: number; detail: string };

type Payload = {
  updatedAt?: string;
  geo?: { attribution?: string; ranges?: number };
  iris?: ThreatEvent[];
  global?: ThreatEvent[];
  feeds?: FeedStatus[];
  error?: string;
};

const FILTERS = ["all", "iris", "global", "high"] as const;

export default function IrisThreatMapPanel({ language }: { language: "es" | "en" }) {
  const es = language === "es";
  const [payload, setPayload] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void fetch("/api/iris-threat-map", { cache: "no-store" })
        .then(async response => {
          const data = await response.json() as Payload;
          if (!response.ok) throw new Error(data.error || "map");
          if (!cancelled) { setPayload(data); setError(""); }
        })
        .catch(() => {
          if (!cancelled) setError(es ? "El mapa no pudo leer las fuentes." : "The map could not read its sources.");
        });
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [es]);

  const iris = useMemo(() => payload?.iris || [], [payload]);
  const globalEvents = useMemo(() => payload?.global || [], [payload]);
  const visible = useMemo(() => {
    const all = [...iris, ...globalEvents];
    return all.filter(item => {
      if (filter === "iris") return item.scope === "iris";
      if (filter === "global") return item.scope === "global";
      if (filter === "high") return item.severity === "high";
      return true;
    });
  }, [iris, globalEvents, filter]);
  const located = visible.filter(item => item.located && item.lat !== null && item.lon !== null);

  return <section className="iris-threat" aria-label={es ? "Mapa de ciberataques" : "Cyber attack map"}>
    <header>
      <div>
        <h2>{es ? "MAPA DE CIBERATAQUES" : "CYBER ATTACK MAP"}</h2>
        <p>{es
          ? "Solo eventos reales. Los pulsos son países, no ciudades. No hay tráfico de relleno."
          : "Real events only. Pulses are countries, not cities. There is no filler traffic."}</p>
      </div>
      <div className="iris-filters" role="group" aria-label={es ? "Filtros del mapa" : "Map filters"}>
        {FILTERS.map(item => <button type="button" key={item} className={filter === item ? "active" : ""} onClick={() => setFilter(item)}>
          {item === "all" ? (es ? "TODO" : "ALL") : item === "iris" ? "IRIS" : item === "global" ? (es ? "GLOBAL" : "GLOBAL") : (es ? "ALTA" : "HIGH")}
        </button>)}
      </div>
    </header>
    {error && <p className="iris-empty" role="alert">{error}</p>}
    <div className="iris-threat-grid">
      <div className="iris-map-wrap">
        <svg viewBox="0 0 360 180" role="img" aria-label={es ? "Mapa equirectangular" : "Equirectangular map"}>
          <rect width="360" height="180" fill="#06110e" />
          <path d={WORLD_LAND_PATH} fill="#12352a" stroke="#1d6b52" strokeWidth="0.2" />
          {located.map(item => {
            const point = projectEquirectangular(item.lat as number, item.lon as number);
            return <circle key={item.id} cx={point.x} cy={point.y} r={item.severity === "high" ? 1.8 : 1.2} className={`iris-pulse scope-${item.scope}`}>
              <title>{`${item.sourceLabel} · ${item.title} · ${item.at}`}</title>
            </circle>;
          })}
        </svg>
        {located.length === 0 && <p className="iris-map-empty">{es ? "Sin puntos: no hay eventos geolocalizados en este filtro." : "No points: this filter has no geolocated events."}</p>}
      </div>
      <div className="iris-threat-feeds">
        <article>
          <h3>{es ? "CONTRA IRIS" : "AGAINST IRIS"} <b>{iris.length}</b></h3>
          {iris.length === 0 && <p>{es ? "Sin bloqueos de Guardian, límites ni accesos fallidos en el tramo cargado." : "No Guardian blocks, rate limits, or failed sign-ins in the loaded slice."}</p>}
          <ul>{visible.filter(item => item.scope === "iris").slice(0, 8).map(item => <li key={item.id}><strong>{item.title}</strong><small>{item.sourceLabel} · {item.at || "—"} · {item.located ? item.country : (es ? "sin país" : "no country")}</small></li>)}</ul>
        </article>
        <article>
          <h3>{es ? "AMENAZAS GLOBALES" : "GLOBAL THREATS"} <b>{globalEvents.length}</b></h3>
          {globalEvents.length === 0 && <p>{es ? "Ninguna fuente pública devolvió eventos. Si están caídas, no se inventan." : "No public source returned events. A down feed is not filled in."}</p>}
          <ul>{visible.filter(item => item.scope === "global").slice(0, 8).map(item => <li key={item.id}><strong>{item.title}</strong><small>{item.sourceLabel} · {item.at} · {item.country || (es ? "sin país" : "no country")}</small></li>)}</ul>
        </article>
        <ul className="iris-feed-status">
          {(payload?.feeds || []).map(feed => <li key={feed.id} data-ok={feed.ok ? "yes" : "no"}><b>{feed.label}</b><span>{feed.ok ? feed.count : (es ? "caída" : "down")} · {feed.detail}</span></li>)}
        </ul>
        <p className="iris-note">{payload?.geo?.attribution || "IP Geolocation by DB-IP (https://db-ip.com)"}</p>
      </div>
    </div>
  </section>;
}
