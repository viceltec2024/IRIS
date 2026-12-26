/**
 * Coordinación de proveedores IRIS:
 * - Claude (Anthropic) → análisis y respuestas
 * - Grok (xAI) → respuestas cuando el usuario pide Grok
 * - Edición / reescritura de texto → borrador local de IRIS
 * - ChatGPT (OpenAI) → análisis SOC con herramientas
 * - ElevenLabs → voz neural (TTS)
 * - Local mind → Wikipedia y fallback cuando no hay LLM o la pregunta no es SOC
 */

import { isSocFollowUp, isSocQuestion } from "./iris-query.ts";
import { isEditAssistRequest } from "./iris-muse.ts";
import { isGrokConfigured } from "./iris-grok.ts";

export type IrisProviderId = "openai" | "claude" | "grok" | "elevenlabs" | "local";
export type IrisRouteKind = "edit" | "agent" | "ask" | "voice";

export type IrisProviderEnv = Record<string, string | undefined>;

export type IrisProviderStatus = {
  id: IrisProviderId;
  configured: boolean;
  role: string;
  endpoint: string;
};

export type IrisRouteDecision = {
  kind: IrisRouteKind;
  provider: IrisProviderId;
  reason: string;
  model?: string;
};

function readKey(env: IrisProviderEnv, ...names: string[]) {
  for (const name of names) {
    const direct = String(env[name] || "").trim();
    if (direct) return direct;
    if (typeof process !== "undefined") {
      const fromProcess = String(process.env[name] || "").trim();
      if (fromProcess) return fromProcess;
    }
  }
  return "";
}

export function openaiConfigured(env: IrisProviderEnv = {}) {
  return Boolean(readKey(env, "OPENAI_API_KEY"));
}

export function elevenLabsConfigured(env: IrisProviderEnv = {}) {
  return Boolean(readKey(env, "ELEVENLABS_API_KEY"));
}

export function listProviderStatus(env: IrisProviderEnv = {}): IrisProviderStatus[] {
  return [
    {
      id: "openai",
      configured: openaiConfigured(env),
      role: "ChatGPT · análisis SOC y herramientas",
      endpoint: "https://api.openai.com/v1",
    },
    {
      id: "claude",
      configured: Boolean(readKey(env, "ANTHROPIC_API_KEY", "CLAUDE_API_KEY")),
      role: "Claude · análisis y respuestas",
      endpoint: "https://api.anthropic.com/v1",
    },
    {
      id: "grok",
      configured: isGrokConfigured(env),
      role: "Grok · respuestas cuando pides Grok",
      endpoint: "https://api.x.ai/v1",
    },
    {
      id: "elevenlabs",
      configured: elevenLabsConfigured(env),
      role: "ElevenLabs · voz neural",
      endpoint: "https://api.elevenlabs.io/v1",
    },
    {
      id: "local",
      configured: true,
      role: "IRIS local · mente y SOC sin LLM",
      endpoint: "local",
    },
  ];
}

/** Decide qué proveedor responde un mensaje de Ask IRIS / agent run. */
export function routeIrisTextRequest(input: {
  question: string;
  env?: IrisProviderEnv;
}): IrisRouteDecision {
  const env = input.env || {};
  if (isEditAssistRequest(input.question)) {
    return { kind: "edit", provider: "local", reason: "edit_intent_local_draft", model: "iris-local-edit" };
  }
  if (openaiConfigured(env) && (isSocQuestion(input.question) || isSocFollowUp(input.question))) {
    return { kind: "agent", provider: "openai", reason: "soc_tools", model: "gpt-5.6-sol" };
  }
  return {
    kind: "ask",
    provider: "local",
    reason: openaiConfigured(env) ? "general_wikipedia_or_mind" : "no_openai_key",
    model: "iris-local-analyst",
  };
}

/** Decide TTS: ElevenLabs si hay clave; si no, navegador. */
export function routeIrisVoice(env: IrisProviderEnv = {}): IrisRouteDecision {
  if (elevenLabsConfigured(env)) {
    return { kind: "voice", provider: "elevenlabs", reason: "elevenlabs_configured", model: "eleven_multilingual_v2" };
  }
  return { kind: "voice", provider: "local", reason: "browser_speech_synthesis", model: "speechSynthesis" };
}
