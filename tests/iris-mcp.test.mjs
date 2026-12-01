import assert from "node:assert/strict";
import test from "node:test";
import { handleMcpMessage, jqlLiteral, mcpTokenMatches } from "../lib/iris-mcp.ts";

const env = {
  JIRA_BASE_URL: "https://oruidea89.atlassian.net",
  JIRA_EMAIL: "svc@example.com",
  JIRA_API_TOKEN: "x",
  IRIS_JIRA_PROJECT_ALLOWLIST: "IRIS",
};

function mockJira() {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, method: init.method });
    if (url.includes("/search/jql")) {
      return new Response(JSON.stringify({ issues: [{ key: "IRIS-1", fields: { summary: "Prueba", status: { name: "To Do" } } }] }));
    }
    if (url.includes("/issue/IRIS-1")) {
      return new Response(JSON.stringify({ key: "IRIS-1", fields: { summary: "Prueba", description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hola" }] }] } } }));
    }
    return new Response("", { status: 404 });
  };
  return { calls, fetcher };
}

const call = (name, args, fetcher) =>
  handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, env, fetcher);

test("initialize y tools/list anuncian solo herramientas de solo lectura", async () => {
  const init = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, env);
  assert.equal(init.result.serverInfo.name, "iris-mcp");
  const list = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, env);
  assert.ok(list.result.tools.length >= 3);
  for (const tool of list.result.tools) assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, env), null);
});

test("Jira: solo GET, solo proyectos permitidos", async () => {
  const { calls, fetcher } = mockJira();
  const ok = await call("jira_search_issues", { project: "IRIS", status: "To Do" }, fetcher);
  assert.equal(ok.result.isError, false);
  assert.equal(ok.result.structuredContent.issues[0].key, "IRIS-1");
  const issue = await call("jira_get_issue", { key: "IRIS-1" }, fetcher);
  assert.equal(issue.result.structuredContent.description.trim(), "Hola");
  const blocked = await call("jira_get_issue", { key: "HR-5" }, fetcher);
  assert.equal(blocked.result.isError, true);
  const blockedSearch = await call("jira_search_issues", { project: "HR" }, fetcher);
  assert.equal(blockedSearch.result.isError, true);
  assert.equal(calls.length, 2, "los proyectos bloqueados nunca llegan a Jira");
  for (const c of calls) assert.equal(c.method, "GET");
});

test("la búsqueda no permite inyectar JQL", async () => {
  assert.equal(jqlLiteral('a" OR project = HR'), '"a OR project = HR"');
  const { calls, fetcher } = mockJira();
  await call("jira_search_issues", { project: "IRIS", text: 'x" OR project = "HR' }, fetcher);
  const jql = new URL(calls[0].url).searchParams.get("jql");
  assert.match(jql, /^project = "IRIS" AND text ~ "x OR project = HR" ORDER BY updated DESC$/);
});

test("herramientas desconocidas y nombres heredados se rechazan", async () => {
  const res = await call("constructor", {}, mockJira().fetcher);
  assert.equal(res.error.code, -32602);
});

test("el token falla cerrado y compara exacto", async () => {
  const token = "a".repeat(40);
  assert.equal(await mcpTokenMatches(`Bearer ${token}`, token), true);
  assert.equal(await mcpTokenMatches(`Bearer ${token}x`, token), false);
  assert.equal(await mcpTokenMatches(null, token), false);
  assert.equal(await mcpTokenMatches("Bearer short", "short"), false);
  assert.equal(await mcpTokenMatches("Bearer ", undefined), false);
});
