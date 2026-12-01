/**
 * IRIS MCP (Model Context Protocol) — núcleo puro, sin dependencias de D1.
 *
 * Transporte: Streamable HTTP con respuestas JSON (sin SSE).
 * Solo lectura: Jira Fase 1 (GET únicamente, allowlist de proyectos).
 * IRIS_JIRA_WRITE_ENABLED no se usa aquí: no existe ninguna herramienta de escritura.
 */

export const MCP_PROTOCOL_VERSION = "2025-06-18";
export const MCP_SERVER_INFO = { name: "iris-mcp", version: "0.2.0" };

export type McpEnv = {
  IRIS_ENV?: string;
  IRIS_JIRA_WRITE_ENABLED?: string;
  JIRA_BASE_URL?: string;
  JIRA_EMAIL?: string;
  JIRA_API_TOKEN?: string;
  IRIS_JIRA_PROJECT_ALLOWLIST?: string;
};

type Json = Record<string, unknown>;
type RpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Json };
type FetchLike = (url: string, init: { method: string; headers: Record<string, string> }) => Promise<Response>;

type Tool = {
  description: string;
  inputSchema: Json;
  handler: (args: Json, env: McpEnv, fetcher: FetchLike) => Promise<Json>;
};

/** Error cuyo mensaje sí se puede mostrar al cliente. */
export class McpToolError extends Error {}

const PROJECT_RE = /^[A-Z][A-Z0-9_]{1,19}$/;
const ISSUE_RE = /^[A-Z][A-Z0-9_]{1,19}-[0-9]{1,7}$/;

export function jiraProjectAllowlist(env: McpEnv) {
  return String(env.IRIS_JIRA_PROJECT_ALLOWLIST || "")
    .split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
}

function assertAllowedProject(project: string, env: McpEnv) {
  if (!jiraProjectAllowlist(env).includes(project.toUpperCase())) {
    throw new McpToolError(`Proyecto no permitido: ${project}`);
  }
}

/** Literal JQL seguro: elimina comillas y barras para que no se pueda escapar. */
export function jqlLiteral(value: string) {
  return `"${String(value).replace(/["\\]/g, "").slice(0, 200)}"`;
}

async function jiraGet(env: McpEnv, fetcher: FetchLike, path: string): Promise<Json> {
  if (!env.JIRA_BASE_URL || !env.JIRA_EMAIL || !env.JIRA_API_TOKEN) {
    throw new McpToolError("Jira no está configurado en el servidor.");
  }
  const res = await fetcher(env.JIRA_BASE_URL.replace(/\/$/, "") + path, {
    method: "GET",
    headers: {
      Authorization: "Basic " + btoa(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`),
      Accept: "application/json",
    },
  });
  if (res.status === 404) throw new McpToolError("No encontrado en Jira.");
  if (res.status === 401 || res.status === 403) throw new McpToolError("Jira rechazó la autenticación o el permiso.");
  if (!res.ok) throw new McpToolError(`Error de Jira (${res.status}).`);
  return await res.json() as Json;
}

type AdfNode = { type?: string; text?: string; content?: AdfNode[] };
export function adfToText(node: unknown): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  const n = node as AdfNode;
  if (n.type === "text") return n.text || "";
  const inner = (n.content || []).map(adfToText).join("");
  return ["paragraph", "heading", "listItem", "codeBlock"].includes(n.type || "") ? inner + "\n" : inner;
}

type JiraFields = {
  summary?: string; updated?: string; created?: string; description?: unknown;
  status?: { name?: string }; assignee?: { displayName?: string }; priority?: { name?: string }; issuetype?: { name?: string };
};

export const IRIS_MCP_TOOLS: Record<string, Tool> = {
  iris_status: {
    description: "Estado básico del servidor MCP de IRIS (solo lectura).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    handler: async (_args, env) => ({
      service: "IRIS Enterprise",
      environment: env.IRIS_ENV || "dev",
      jira_configured: Boolean(env.JIRA_BASE_URL && env.JIRA_EMAIL && env.JIRA_API_TOKEN),
      jira_write_enabled: false,
      jira_projects: jiraProjectAllowlist(env),
      time: new Date().toISOString(),
    }),
  },
  jira_search_issues: {
    description: "Busca issues de Jira (solo lectura) en proyectos permitidos. Filtra por proyecto, estado y texto.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", pattern: PROJECT_RE.source, description: "Clave del proyecto, p. ej. IRIS" },
        status: { type: "string", maxLength: 50 },
        text: { type: "string", maxLength: 200 },
        maxResults: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["project"],
      additionalProperties: false,
    },
    handler: async (args, env, fetcher) => {
      const project = String(args.project || "").toUpperCase();
      if (!PROJECT_RE.test(project)) throw new McpToolError("Clave de proyecto inválida.");
      assertAllowedProject(project, env);
      let jql = `project = ${jqlLiteral(project)}`;
      if (args.status) jql += ` AND status = ${jqlLiteral(String(args.status))}`;
      if (args.text) jql += ` AND text ~ ${jqlLiteral(String(args.text))}`;
      jql += " ORDER BY updated DESC";
      const max = Math.min(Math.max(Number(args.maxResults) || 20, 1), 50);
      const params = new URLSearchParams({ jql, maxResults: String(max), fields: "summary,status,assignee,priority,updated" });
      const data = await jiraGet(env, fetcher, `/rest/api/3/search/jql?${params}`);
      const issues = (data.issues as Array<{ key: string; fields?: JiraFields }> | undefined) || [];
      return {
        issues: issues.map(i => ({
          key: i.key,
          summary: i.fields?.summary,
          status: i.fields?.status?.name,
          assignee: i.fields?.assignee?.displayName || null,
          priority: i.fields?.priority?.name || null,
          updated: i.fields?.updated,
        })),
      };
    },
  },
  jira_get_issue: {
    description: "Obtiene un issue de Jira por clave (solo lectura), solo de proyectos permitidos.",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string", pattern: ISSUE_RE.source } },
      required: ["key"],
      additionalProperties: false,
    },
    handler: async (args, env, fetcher) => {
      const key = String(args.key || "").toUpperCase();
      if (!ISSUE_RE.test(key)) throw new McpToolError("Clave de issue inválida.");
      assertAllowedProject(key.split("-")[0], env);
      const i = await jiraGet(env, fetcher, `/rest/api/3/issue/${key}?fields=summary,status,assignee,priority,updated,created,description,issuetype`);
      const f = (i.fields || {}) as JiraFields;
      return {
        key: i.key,
        type: f.issuetype?.name,
        summary: f.summary,
        status: f.status?.name,
        assignee: f.assignee?.displayName || null,
        priority: f.priority?.name || null,
        created: f.created,
        updated: f.updated,
        description: adfToText(f.description).slice(0, 4000),
      };
    },
  },
};

const rpcResult = (id: RpcMessage["id"], result: Json) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id: RpcMessage["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** Procesa un mensaje JSON-RPC. Devuelve null para notificaciones. */
export async function handleMcpMessage(msg: RpcMessage, env: McpEnv, fetcher: FetchLike = fetch) {
  const { id, method, params } = msg || {};
  const isNotification = id === undefined || id === null;
  switch (method) {
    case "initialize":
      return rpcResult(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: MCP_SERVER_INFO,
        instructions: "Servidor MCP de IRIS. Todas las herramientas son de solo lectura.",
      });
    case "notifications/initialized":
      return null;
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, {
        tools: Object.entries(IRIS_MCP_TOOLS).map(([name, t]) => ({
          name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true },
        })),
      });
    case "tools/call": {
      const name = String(params?.name || "");
      const tool = Object.hasOwn(IRIS_MCP_TOOLS, name) ? IRIS_MCP_TOOLS[name] : undefined;
      if (!tool) return rpcError(id, -32602, `Herramienta desconocida: ${name}`);
      try {
        const data = await tool.handler((params?.arguments as Json) || {}, env, fetcher);
        return rpcResult(id, { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data, isError: false });
      } catch (error) {
        const text = error instanceof McpToolError ? error.message : "Error al ejecutar la herramienta.";
        return rpcResult(id, { content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return isNotification ? null : rpcError(id, -32601, `Método no soportado: ${method}`);
  }
}

/** Compara el header Authorization con el token esperado en tiempo constante (vía SHA-256). */
export async function mcpTokenMatches(authorization: string | null, expectedToken: string | undefined) {
  if (!expectedToken || expectedToken.length < 32) return false; // falla cerrado
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(authorization || "")),
    crypto.subtle.digest("SHA-256", enc.encode(`Bearer ${expectedToken}`)),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Nombre de la herramienta llamada (para auditoría), o el método. */
export function mcpAuditLabel(msg: RpcMessage) {
  return msg?.method === "tools/call" ? `tools/call:${String(msg.params?.name || "").slice(0, 60)}` : String(msg?.method || "").slice(0, 60);
}
