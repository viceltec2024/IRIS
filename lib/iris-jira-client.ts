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
  JIRA_PROJECT_KEY_RE,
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
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
};

export type JiraFetch = (
  url: string,
  init: { method: "GET"; headers: Record<string, string>; signal?: AbortSignal; redirect?: "error" },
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

function retryAfterMs(header: string | null) {
  const seconds = Number.parseInt(String(header || ""), 10);
  if (!Number.isFinite(seconds) || seconds <= 0) return 1_000;
  return Math.min(seconds * 1_000, MAX_RETRY_WAIT_MS);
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
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: JiraFetchResponse;
      try {
        response = await input.fetchImpl(url, {
          method: "GET",
          headers: { Authorization: authorization, Accept: "application/json" },
          signal: controller.signal,
          redirect: "error",
        });
      } catch {
        throw new JiraRequestError(controller.signal.aborted ? "timeout" : "network_error");
      } finally {
        clearTimeout(timer);
      }
      if (response.status === 429 && attempt === 0) {
        await sleep(retryAfterMs(response.headers.get("retry-after")));
        continue;
      }
      if (!response.ok) throw new JiraRequestError(classifyJiraStatus(response.status), response.status);
      try {
        return await response.json();
      } catch {
        throw new JiraRequestError("invalid_response", response.status);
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
    async getProject(projectKey: string) {
      const key = String(projectKey || "").toUpperCase();
      if (!JIRA_PROJECT_KEY_RE.test(key)) throw new JiraRequestError("blocked_request");
      const data = await get(`/rest/api/3/project/${key}`) as { key?: unknown; name?: unknown } | null;
      return { key, name: sanitizeJiraText(data?.name, 120).text };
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
 * nextPageToken hasta maxIssues o maxPages. Descarta (y cuenta) lo que no
 * pertenezca a la lista permitida.
 */
export async function fetchAllowedIssues(
  client: Pick<JiraReadClient, "searchJql">,
  config: Pick<JiraConfig, "siteUrl" | "projectKeys" | "maxIssues">,
  options: { pageSize?: number; maxPages?: number } = {},
): Promise<JiraFetchIssuesResult> {
  const pageSize = options.pageSize ?? 100;
  const maxPages = options.maxPages ?? Math.ceil(config.maxIssues / pageSize) + 1;
  const jql = buildSyncJql(config.projectKeys);
  const byKey = new Map<string, JiraIssue>();
  let skipped = 0;
  let pages = 0;
  let token: string | undefined;
  let truncated = false;

  while (pages < maxPages) {
    const page = await client.searchJql({ jql, maxResults: pageSize, nextPageToken: token });
    pages += 1;
    for (const raw of page.issues) {
      const issue = mapJiraIssue(raw, { siteUrl: config.siteUrl, allowedProjects: config.projectKeys });
      if (!issue) { skipped += 1; continue; }
      if (byKey.size >= config.maxIssues) { truncated = true; break; }
      byKey.set(issue.key, issue);
    }
    if (truncated) break;
    if (page.isLast || !page.nextPageToken) break;
    if (page.nextPageToken === token) break;
    token = page.nextPageToken;
    if (pages >= maxPages) truncated = true;
  }
  const issues = [...byKey.values()];
  return { issues, truncated, pages, skipped, guardianHeld: issues.filter(issue => issue.summaryHeldByGuardian).length };
}
