/** Grok (xAI) para Ask IRIS. Sin clave, no se llama a xAI. */

export const GROK_BASE_URL = "https://api.x.ai/v1";
export const GROK_MODEL = "grok-4.7";

export type GrokEnv = Record<string, string | undefined>;

export function grokApiKey(env: GrokEnv = {}) {
  const fromEnv = env.XAI_API_KEY || env.GROK_API_KEY;
  const fromProcess = typeof process !== "undefined"
    ? process.env.XAI_API_KEY || process.env.GROK_API_KEY
    : undefined;
  return String(fromEnv || fromProcess || "").trim();
}

export function grokModel(env: GrokEnv = {}) {
  const named = String(env.XAI_MODEL || (typeof process !== "undefined" ? process.env.XAI_MODEL : "") || "").trim();
  return named || GROK_MODEL;
}

export function isGrokConfigured(env: GrokEnv = {}) {
  return Boolean(grokApiKey(env));
}

export async function runGrokAnswer(input: {
  apiKey: string;
  model?: string;
  system: string;
  prompt: string;
}) {
  const model = input.model || GROK_MODEL;
  const response = await fetch(`${GROK_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 1100,
      messages: [
        { role: "system", content: input.system },
        { role: "user", content: input.prompt },
      ],
    }),
  });
  const payload = await response.json() as {
    error?: { message?: string } | string;
    choices?: Array<{ message?: { content?: string | null } }>;
    model?: string;
  };
  if (!response.ok) {
    const message = typeof payload.error === "string" ? payload.error : payload.error?.message;
    throw new Error(message || `Grok request failed (HTTP ${response.status}).`);
  }
  const answer = String(payload.choices?.[0]?.message?.content || "").trim();
  if (!answer) throw new Error("Grok returned an empty analysis.");
  return { answer, model: payload.model || model, source: "grok" as const };
}
