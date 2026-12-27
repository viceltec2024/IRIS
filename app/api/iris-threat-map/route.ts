import { desc, eq } from "drizzle-orm";
import { getChatGPTUser } from "../../chatgpt-auth";
import { getDb } from "../../../db";
import { auditEvents } from "../../../db/schema";
import { provisionIrisUser } from "../../../lib/authz";
import { lookupIpv4Country, parseDbIpCsv, type IpRange } from "../../../lib/iris-geo";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { requireStepUp } from "../../../lib/iris-step-up";
import {
  assembleThreatMap,
  parseDshield,
  parseFeodo,
  parseIrisAudit,
  type FeedStatus,
  type ThreatEvent,
} from "../../../lib/iris-threat-map";

export const dynamic = "force-dynamic";

const FEED_TTL_MS = 5 * 60 * 1000;
const FEODO_URL = "https://feodotracker.abuse.ch/downloads/ipblocklist.json";
const DSHIELD_URL = "https://isc.sans.edu/api/sources/15?json";

let rangesCache: IpRange[] = [];
let rangesLoadedAt = 0;
let feedCache: { at: number; global: ThreatEvent[]; feeds: FeedStatus[] } | null = null;

async function countryRanges(origin: string): Promise<IpRange[]> {
  if (rangesCache.length && Date.now() - rangesLoadedAt < 60 * 60 * 1000) return rangesCache;
  try {
    const zlib = await import("node:zlib");
    const response = await fetch(new URL("/geo/dbip-country-lite-2026-12.csv.gz", origin));
    if (!response.ok) throw new Error(`geo-db HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const text = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
      ? zlib.gunzipSync(bytes).toString("utf8")
      : bytes.toString("utf8");
    const parsed = parseDbIpCsv(text);
    if (parsed.length) {
      rangesCache = parsed;
      rangesLoadedAt = Date.now();
    }
  } catch (error) {
    console.error("iris-geo-db", error instanceof Error ? error.message : error);
  }
  return rangesCache;
}

async function readFeed(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "application/json", "user-agent": "IRIS-Secure-Access" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function publicFeeds(countryOf: (ip: string) => string | null) {
  const now = Date.now();
  if (feedCache && now - feedCache.at < FEED_TTL_MS) return feedCache;
  const fetchedAt = new Date(now).toISOString();
  const global: ThreatEvent[] = [];
  const feeds: FeedStatus[] = [];
  const jobs: Array<Promise<void>> = [
    (async () => {
      try {
        const events = parseFeodo(await readFeed(FEODO_URL), fetchedAt);
        global.push(...events);
        feeds.push({ id: "feodo", label: "abuse.ch Feodo Tracker", ok: true, count: events.length, detail: "Fuente leída." });
      } catch (error) {
        feeds.push({ id: "feodo", label: "abuse.ch Feodo Tracker", ok: false, count: 0, detail: error instanceof Error ? error.message : "offline" });
      }
    })(),
    (async () => {
      try {
        const events = parseDshield(await readFeed(DSHIELD_URL), fetchedAt, countryOf);
        global.push(...events);
        feeds.push({ id: "dshield", label: "SANS ISC / DShield", ok: true, count: events.length, detail: "Fuente leída." });
      } catch (error) {
        feeds.push({ id: "dshield", label: "SANS ISC / DShield", ok: false, count: 0, detail: error instanceof Error ? error.message : "offline" });
      }
    })(),
  ];
  await Promise.all(jobs);
  feedCache = { at: now, global, feeds };
  return feedCache;
}

export async function GET(request: Request) {
  const identity = await getChatGPTUser();
  if (!identity) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const user = await provisionIrisUser(identity);
  if (user.status !== "ACTIVE") return Response.json({ error: "IRIS access is suspended." }, { status: 403 });
  const stepUp = await requireStepUp(user.email);
  if (stepUp) return stepUp;
  if (!(await enforceRateLimit(`iris-threat-map:${user.email}`, 20, 60 * 1000))) {
    return Response.json({ error: "Demasiadas consultas del mapa." }, { status: 429 });
  }

  const ranges = await countryRanges(new URL(request.url).origin);
  const countryOf = (ip: string) => lookupIpv4Country(ranges, ip);
  const audit = user.role === "ADMIN"
    ? await getDb().select().from(auditEvents).orderBy(desc(auditEvents.id)).limit(80)
    : await getDb().select().from(auditEvents).where(eq(auditEvents.actorEmail, user.email)).orderBy(desc(auditEvents.id)).limit(80);
  const iris = parseIrisAudit(audit.map(row => ({
    id: row.id,
    action: row.action,
    outcome: row.outcome,
    createdAt: row.createdAt,
    metadata: row.metadata,
  })), countryOf);
  const feeds = await publicFeeds(countryOf);
  const map = assembleThreatMap(iris, feeds.global);
  return Response.json({
    updatedAt: new Date().toISOString(),
    geo: { engine: "db-ip-country-lite", ranges: ranges.length, attribution: "IP Geolocation by DB-IP (https://db-ip.com)" },
    iris: map.iris,
    global: map.global,
    feeds: [
      { id: "iris", label: "IRIS", ok: true, count: map.iris.length, detail: map.iris.length ? "Eventos de auditoría con denegación o Guardian." : "Sin bloqueos, límites ni accesos fallidos en el tramo cargado." },
      ...feeds.feeds,
    ],
  });
}
