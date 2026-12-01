import { logAudit } from "../../../lib/authz";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { handleMcpMessage, mcpAuditLabel, mcpTokenMatches, type McpEnv } from "../../../lib/iris-mcp";

// Servidor MCP de IRIS (solo lectura). Cliente esperado: conector personalizado de Claude.
// Auth: "Authorization: Bearer <IRIS_MCP_TOKEN>" (secreto, mínimo 32 caracteres).

const MCP_ACTOR = "mcp-connector";

function mcpEnv(): McpEnv {
  return {
    IRIS_ENV: process.env.IRIS_ENV,
    JIRA_BASE_URL: process.env.JIRA_BASE_URL,
    JIRA_EMAIL: process.env.JIRA_EMAIL,
    JIRA_API_TOKEN: process.env.JIRA_API_TOKEN,
    IRIS_JIRA_PROJECT_ALLOWLIST: process.env.IRIS_JIRA_PROJECT_ALLOWLIST,
  };
}

const noStore = { "Cache-Control": "no-store" };

async function authorize(request: Request) {
  if (await mcpTokenMatches(request.headers.get("authorization"), process.env.IRIS_MCP_TOKEN)) return null;
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  await logAudit(MCP_ACTOR, "MCP_AUTH_FAILED", "iris_mcp", "DENIED", { ip }).catch(() => {});
  return new Response("Unauthorized", { status: 401, headers: { ...noStore, "WWW-Authenticate": "Bearer" } });
}

export async function POST(request: Request) {
  const denied = await authorize(request);
  if (denied) return denied;

  if (!(await enforceRateLimit("mcp:connector", 120, 60_000))) {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Demasiadas solicitudes" } }, { status: 429, headers: noStore });
  }

  let body: unknown;
  try { body = await request.json(); }
  catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } }, { status: 400, headers: noStore }); }

  const messages = (Array.isArray(body) ? body : [body]).slice(0, 20) as Parameters<typeof handleMcpMessage>[0][];
  const env = mcpEnv();
  const results = [];
  for (const msg of messages) {
    const res = await handleMcpMessage(msg, env);
    if (msg?.method === "tools/call") {
      const isError = Boolean((res as { result?: { isError?: boolean } } | null)?.result?.isError);
      await logAudit(MCP_ACTOR, "MCP_TOOL_CALL", mcpAuditLabel(msg), isError ? "DENIED" : "SUCCESS").catch(() => {});
    }
    if (res) results.push(res);
  }
  if (!results.length) return new Response(null, { status: 202, headers: noStore });
  return Response.json(Array.isArray(body) ? results : results[0], { headers: noStore });
}

// Sin stream SSE: el cliente usa solo POST.
export async function GET(request: Request) {
  const denied = await authorize(request);
  if (denied) return denied;
  return new Response("Method Not Allowed", { status: 405, headers: { ...noStore, Allow: "POST" } });
}

export async function DELETE(request: Request) {
  const denied = await authorize(request);
  if (denied) return denied;
  return new Response(null, { status: 204, headers: noStore });
}
