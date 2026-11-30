/**
 * IRIS Jira Integration — cliente REST de SOLO LECTURA (Fase 1).
 *
 * - Solo método GET. No existe ninguna función que envíe POST/PUT/DELETE.
 * - Solo rutas de una lista permitida (myself, project/{key}, search/jql).
 * - Siempre contra la pasarela https://api.atlassian.com/ex/jira/{cloudId}
 *   (obligatoria para API tokens con scopes).
 * - Usa /rest/api/3/search/jql (el antiguo /rest/api/3/search fue retirado).
 * - Los errores nunca incluyen cabeceras, token ni cuerpo del proveedor.
 * - `fetch` se inyecta para poder probarlo sin red.
 */

import {
  JIRA_ISSUE_FIELDS,
  JiraRequestError,
  buildSyncJql,
  classifyJiraStatus,
  jiraApiBase,
  jiraAuthHeader,
  mapJiraIssue,
  sanitizeJiraText,
  type JiraConfig,
  type JiraIssue,
} from "./iris-jira-core.ts";

export type JiraFetchResponse = {
  ok: boolean;
  status: number;
  type?: string;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
};

/**
 * Cloudflare Workers solo admite redirect "follow" o "manual" ("error" lanza).
 * Se usa "manual" y cualquier redirección se trata como petición bloqueada:
 * el token nunca viaja a otro host.
 */
export type JiraFetch = (
  url: string,
  init: { method: "GET"; headers: Record<string, string>; signal?: AbortSignal; redirect: "manual" },
) => Promise<JiraFetchResponse>;

const ALLOWED_READ_PATHS: RegExp[] = [
  /^\/rest\/api\/3\/myself$/,
  /^\/rest\/api\/3\/project\/[A-Z][A-Z0-9_]{1,19}$/,
  /^\/rest\/api\/3\/search\/jql$/,
];

export function isAllowedJiraReadPath(path: string) {
  return ALLOWED_READ_PATHS.some(pattern => pattern.test(path));
}

export function buildJiraReadUrl(cloudId: string, path: string, params: Record<string, string | number | undefined> = {}) {
  if (!isAllowedJiraReadPath(path)) throw new JiraRequestError("blocked_request");
  const url = new URL(`${jiraApiBase(cloudId)}${path}`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") url.searchParams.set(name, String(value));
  }
  if (url.hostname !== "api.atlassian.com") throw new JiraRequestError("blocked_request");
  return url.toString();
}

const MAX_RETRY_WAIT_MS = 5_000;
export const JIRA_MAX_PAGES = 20;

export function retryAfterMs(header: string | null, now = Date.now()) {
  const raw = String(header || "").trim();
  if (!raw) return 1_000;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const seconds = Number.parseFloat(raw);
    return seconds > 0 ? Math.min(Math.round(seconds * 1_000), MAX_RETRY_WAIT_MS) : 1_000;
  }
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return 1_000;
  return Math.max(0, Math.min(at - now, MAX_RETRY_WAIT_MS));
}

function isRedirect(response: JiraFetchResponse) {
  return response.type === "opaqueredirect" || response.status === 0 || (response.status >= 300 && response.status < 400);
}

export function createJiraReadClient(input: {
  config: Pick<JiraConfig, "cloudId" | "authScheme" | "email" | "apiToken">;
  fetchImpl: JiraFetch;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}) {
  const timeoutMs = input.timeoutMs ?? 10_000;
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const authorization = jiraAuthHeader(input.config);

  async function get(path: string, params: Record<string, string | number | undefined> = {}): Promise<unknown> {
    const url = buildJiraReadUrl(input.config.cloudId, path, params);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const controller = new AbortController();
      // El temporizador cubre la petición y la lectura del cuerpo.
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        let response: JiraFetchResponse;
        try {
          response = await input.fetchImpl(url, {
            method: "GET",
            headers: { Authorization: authorization, Accept: "application/json" },
            signal: controller.signal,
            redirect: "manual",
          });
        } catch {
          throw new JiraRequestError(controller.signal.aborted ? "timeout" : "network_error");
        }
        if (isRedirect(response)) throw new JiraRequestError("blocked_request", response.status);
        if (response.status === 429 && attempt === 0) {
          clearTimeout(timer);
          await sleep(retryAfterMs(response.headers.get("retry-after")));
          continue;
        }
        if (!response.ok) throw new JiraRequestError(classifyJiraStatus(response.status), response.status);
        // La lectura del cuerpo compite con el temporizador aunque el runtime
        // no respete la señal de aborto durante json().
        const aborted = new Promise<never>((_, reject) => {
          if (controller.signal.aborted) reject(new JiraRequestError("timeout"));
          controller.signal.addEventListener("abort", () => reject(new JiraRequestError("timeout")), { once: true });
        });
        try {
          return await Promise.race([response.json(), aborted]);
        } catch (error) {
          if (error instanceof JiraRequestError) throw error;
          throw new JiraRequestError(controller.signal.aborted ? "timeout" : "invalid_response", response.status);
        }
      } finally {
        clearTimeout(timer);
      }
    }
    throw new JiraRequestError("rate_limited", 429);
  }

  return {
    /** Comprueba que el token funciona. Solo devuelve un nombre saneado, nunca el correo ni el accountId. */
    async checkConnection() {
      const data = await get("/rest/api/3/myself") as { displayName?: unknown } | null;
      const name = sanitizeJiraText(data?.displayName, 80);
      return { ok: true as const, displayName: name.blocked ? "" : name.text };
    },
    async searchJql(params: { jql: string; maxResults: number; nextPageToken?: string }) {
      const data = await get("/rest/api/3/search/jql", {
        jql: params.jql,
        fields: JIRA_ISSUE_FIELDS.join(","),
        maxResults: Math.max(1, Math.min(100, Math.floor(params.maxResults))),
        nextPageToken: params.nextPageToken,
      }) as { issues?: unknown; nextPageToken?: unknown; isLast?: unknown } | null;
      if (!data || typeof data !== "object") throw new JiraRequestError("invalid_response");
      return {
        issues: Array.isArray(data.issues) ? data.issues : [],
        nextPageToken: typeof data.nextPageToken === "string" && data.nextPageToken ? data.nextPageToken : undefined,
        isLast: data.isLast === true,
      };
    },
  };
}

export type JiraReadClient = ReturnType<typeof createJiraReadClient>;

export type JiraFetchIssuesResult = {
  issues: JiraIssue[];
  truncated: boolean;
  pages: number;
  skipped: number;
  guardianHeld: number;
};

/**
 * Descarga las incidencias de los proyectos permitidos, paginando con
 * nextPageToken hasta maxIssues, con un tope fijo de páginas. Descarta (y
 * cuenta) lo que no pertenezca a la lista permitida. Marca truncated si se
 * alcanza el máximo con más datos disponibles, si se agota el tope de
 * páginas o si Jira repite el token.
 */
export async function fetchAllowedIssues(
  client: Pick<JiraReadClient, "searchJql">,
  config: Pick<JiraConfig, "siteUrl" | "projectKeys" | "maxIssues">,
  options: { pageSize?: number; maxPages?: number; secrets?: readonly string[] } = {},
): Promise<JiraFetchIssuesResult> {
  const pageSize = options.pageSize ?? 100;
  const maxPages = Math.min(options.maxPages ?? JIRA_MAX_PAGES, JIRA_MAX_PAGES);
  const jql = buildSyncJql(config.projectKeys);
  const byKey = new Map<string, JiraIssue>();
  const seenTokens = new Set<string>();
  let skipped = 0;
  let pages = 0;
  let token: string | undefined;
  let truncated = false;

  while (true) {
    const page = await client.searchJql({ jql, maxResults: pageSize, nextPageToken: token });
    pages += 1;
    for (let index = 0; index < page.issues.length; index += 1) {
      const issue = mapJiraIssue(page.issues[index], { siteUrl: config.siteUrl, allowedProjects: config.projectKeys, secrets: options.secrets });
      if (!issue) { skipped += 1; continue; }
      if (byKey.size >= config.maxIssues && !byKey.has(issue.key)) { truncated = true; break; }
      byKey.set(issue.key, issue);
    }
    if (truncated) break;
    const hasMore = !page.isLast && Boolean(page.nextPageToken);
    if (!hasMore) break;
    if (byKey.size >= config.maxIssues) { truncated = true; break; }
    if (seenTokens.has(page.nextPageToken as string)) { truncated = true; break; }
    if (pages >= maxPages) { truncated = true; break; }
    seenTokens.add(page.nextPageToken as string);
    token = page.nextPageToken;
  }
  const issues = [...byKey.values()];
  return { issues, truncated, pages, skipped, guardianHeld: issues.filter(issue => issue.summaryHeldByGuardian).length };
}
