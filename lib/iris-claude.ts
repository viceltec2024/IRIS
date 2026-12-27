/** Claude (Anthropic) para Ask IRIS. Sin clave, no se llama a Anthropic. */

export const CLAUDE_BASE_URL = "https://api.anthropic.com/v1";
export const CLAUDE_MODEL = "claude-sonnet-5";

export type ClaudeEnv = Record<string, string | undefined>;

export function claudeApiKey(env: ClaudeEnv = {}) {
  const fromEnv = env.ANTHROPIC_API_KEY || env.CLAUDE_API_KEY;
  const fromProcess = typeof process !== "undefined"
    ? process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY
    : undefined;
  return String(fromEnv || fromProcess || "").trim();
}

export function claudeModel(env: ClaudeEnv = {}) {
  const named = String(env.ANTHROPIC_MODEL || (typeof process !== "undefined" ? process.env.ANTHROPIC_MODEL : "") || "").trim();
  return named || CLAUDE_MODEL;
}

export function isClaudeConfigured(env: ClaudeEnv = {}) {
  return Boolean(claudeApiKey(env));
}

export async function runClaudeAnswer(input: {
  apiKey: string;
  model?: string;
  system: string;
  prompt: string;
}) {
  const model = input.model || CLAUDE_MODEL;
  const response = await fetch(`${CLAUDE_BASE_URL}/messages`, {
    method: "POST",
    headers: {
      "x-api-key": input.apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 1100,
      system: input.system,
      messages: [{ role: "user", content: input.prompt }],
    }),
  });
  const payload = await response.json() as {
    error?: { message?: string };
    content?: Array<{ type?: string; text?: string }>;
    model?: string;
  };
  if (!response.ok) throw new Error(payload.error?.message || "Claude request failed.");
  const answer = (payload.content || [])
    .filter(item => item.type === "text")
    .map(item => item.text || "")
    .join("\n")
    .trim();
  if (!answer) throw new Error("Claude returned an empty analysis.");
  return { answer, model: payload.model || model, source: "claude" as const };
}
