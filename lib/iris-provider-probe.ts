/**
 * Honest provider probes. Never invents a successful live connection.
 * Without a key, status is disabled/missing. With a key, a real HTTP probe
 * may upgrade to live_ok or live_failed — never "ready" without a response.
 * Probes never authorize self_modify_core and never bypass human Guardian gates.
 */

import { redactSecrets } from "./iris-secret-hygiene.ts";

export type ProviderProbeId = "openai" | "claude" | "grok" | "elevenlabs" | "cloudflare_ai" | "local";

export type ProviderProbeResult = {
  id: ProviderProbeId;
  endpoint: string;
  configured: boolean;
  status: "disabled" | "skipped_no_key" | "live_ok" | "live_failed" | "local_ready";
  httpStatus?: number;
  /** Milisegundos de la llamada HTTP real. Ausente si no hubo red. */
  durationMs?: number;
  detail: string;
  checkedAt: string;
};

export type ProviderProbeEnv = Record<string, string | undefined> & {
  AI?: unknown;
};

function keyOf(env: ProviderProbeEnv, name: string) {
  return String(env[name] || "").trim();
}

export async function probeOpenAI(env: ProviderProbeEnv, now = new Date().toISOString()): Promise<ProviderProbeResult> {
  const endpoint = "https://api.openai.com/v1/models";
  const apiKey = keyOf(env, "OPENAI_API_KEY");
  if (!apiKey) {
    return {
      id: "openai",
      endpoint,
      configured: false,
      status: "skipped_no_key",
      detail: "OPENAI_API_KEY ausente. Ask IRIS usa analista local.",
      checkedAt: now,
    };
  }
  const started = Date.now();
  try {
    const response = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const durationMs = Date.now() - started;
    if (!response.ok) {
      return {
        id: "openai",
        endpoint,
        configured: true,
        status: "live_failed",
        httpStatus: response.status,
        durationMs,
        detail: `OpenAI respondió HTTP ${response.status}. Integración no operativa.`,
        checkedAt: now,
      };
    }
    return {
      id: "openai",
      endpoint,
      configured: true,
      status: "live_ok",
      httpStatus: response.status,
      durationMs,
      detail: "OpenAI Models API respondió OK.",
      checkedAt: now,
    };
  } catch (error) {
    return {
      id: "openai",
      endpoint,
      configured: true,
      status: "live_failed",
      durationMs: Date.now() - started,
      detail: redactSecrets(error instanceof Error ? error.message : "OpenAI network error"),
      checkedAt: now,
    };
  }
}

export async function probeGrok(env: ProviderProbeEnv, now = new Date().toISOString()): Promise<ProviderProbeResult> {
  const endpoint = "https://api.x.ai/v1/models";
  const apiKey = keyOf(env, "XAI_API_KEY") || keyOf(env, "GROK_API_KEY");
  if (!apiKey) {
    return {
      id: "grok",
      endpoint: "https://api.x.ai/v1",
      configured: false,
      status: "skipped_no_key",
      detail: "XAI_API_KEY ausente. Grok no responde en Ask IRIS.",
      checkedAt: now,
    };
  }
  const started = Date.now();
  try {
    const response = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const durationMs = Date.now() - started;
    if (!response.ok) {
      return {
        id: "grok",
        endpoint: "https://api.x.ai/v1",
        configured: true,
        status: "live_failed",
        httpStatus: response.status,
        durationMs,
        detail: `Grok probe HTTP ${response.status}. No se declara operativo.`,
        checkedAt: now,
      };
    }
    return {
      id: "grok",
      endpoint: "https://api.x.ai/v1",
      configured: true,
      status: "live_ok",
      httpStatus: response.status,
      durationMs,
      detail: "xAI API OK.",
      checkedAt: now,
    };
  } catch (error) {
    return {
      id: "grok",
      endpoint: "https://api.x.ai/v1",
      configured: true,
      status: "live_failed",
      durationMs: Date.now() - started,
      detail: redactSecrets(error instanceof Error ? error.message : "Grok network error"),
      checkedAt: now,
    };
  }
}

export async function probeElevenLabs(env: ProviderProbeEnv, now = new Date().toISOString()): Promise<ProviderProbeResult> {
  const endpoint = "https://api.elevenlabs.io/v1/user";
  const apiKey = keyOf(env, "ELEVENLABS_API_KEY");
  if (!apiKey) {
    return {
      id: "elevenlabs",
      endpoint: "https://api.elevenlabs.io/v1",
      configured: false,
      status: "skipped_no_key",
      detail: "ELEVENLABS_API_KEY ausente. Solo speechSynthesis del navegador.",
      checkedAt: now,
    };
  }
  const started = Date.now();
  try {
    const response = await fetch(endpoint, {
      headers: { "xi-api-key": apiKey },
    });
    const durationMs = Date.now() - started;
    if (!response.ok) {
      return {
        id: "elevenlabs",
        endpoint,
        configured: true,
        status: "live_failed",
        httpStatus: response.status,
        durationMs,
        detail: `ElevenLabs HTTP ${response.status}. Voz neural no operativa.`,
        checkedAt: now,
      };
    }
    return {
      id: "elevenlabs",
      endpoint,
      configured: true,
      status: "live_ok",
      httpStatus: response.status,
      durationMs,
      detail: "ElevenLabs user endpoint OK.",
      checkedAt: now,
    };
  } catch (error) {
    return {
      id: "elevenlabs",
      endpoint,
      configured: true,
      status: "live_failed",
      durationMs: Date.now() - started,
      detail: redactSecrets(error instanceof Error ? error.message : "ElevenLabs network error"),
      checkedAt: now,
    };
  }
}

export function probeCloudflareAi(env: ProviderProbeEnv, now = new Date().toISOString()): ProviderProbeResult {
  const ready = Boolean(env.AI);
  return {
    id: "cloudflare_ai",
    endpoint: "workers_ai_binding",
    configured: ready,
    status: ready ? "live_ok" : "skipped_no_key",
    detail: ready
      ? "Binding AI presente en el worker (STT fallback disponible)."
      : "Binding AI no declarado en este entorno.",
    checkedAt: now,
  };
}

export function probeLocal(now = new Date().toISOString()): ProviderProbeResult {
  return {
    id: "local",
    endpoint: "local",
    configured: true,
    status: "local_ready",
    detail: "IRIS local mind operativo sin clave externa.",
    checkedAt: now,
  };
}


export async function probeClaude(env: ProviderProbeEnv, now = new Date().toISOString()): Promise<ProviderProbeResult> {
  const endpoint = "https://api.anthropic.com/v1/models";
  const apiKey = keyOf(env, "ANTHROPIC_API_KEY") || keyOf(env, "CLAUDE_API_KEY");
  if (!apiKey) {
    return {
      id: "claude",
      endpoint: "https://api.anthropic.com/v1",
      configured: false,
      status: "skipped_no_key",
      detail: "ANTHROPIC_API_KEY ausente. Claude no responde en Ask IRIS.",
      checkedAt: now,
    };
  }
  const started = Date.now();
  try {
    const response = await fetch(endpoint, {
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    });
    const durationMs = Date.now() - started;
    if (!response.ok) {
      return {
        id: "claude",
        endpoint: "https://api.anthropic.com/v1",
        configured: true,
        status: "live_failed",
        httpStatus: response.status,
        durationMs,
        detail: `Claude probe HTTP ${response.status}. No se declara operativo.`,
        checkedAt: now,
      };
    }
    return {
      id: "claude",
      endpoint: "https://api.anthropic.com/v1",
      configured: true,
      status: "live_ok",
      httpStatus: response.status,
      durationMs,
      detail: "Claude API OK.",
      checkedAt: now,
    };
  } catch (error) {
    return {
      id: "claude",
      endpoint: "https://api.anthropic.com/v1",
      configured: true,
      status: "live_failed",
      durationMs: Date.now() - started,
      detail: redactSecrets(error instanceof Error ? error.message : "Claude network error"),
      checkedAt: now,
    };
  }
}

export async function probeAllProviders(env: ProviderProbeEnv, now = new Date().toISOString()) {
  const [openai, claude, grok, elevenlabs] = await Promise.all([
    probeOpenAI(env, now),
    probeClaude(env, now),
    probeGrok(env, now),
    probeElevenLabs(env, now),
  ]);
  return {
    checkedAt: now,
    providers: [
      probeLocal(now),
      openai,
      claude,
      grok,
      elevenlabs,
      probeCloudflareAi(env, now),
    ],
  };
}
