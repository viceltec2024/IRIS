import { env } from "cloudflare:workers";
import { getChatGPTUser } from "../../../chatgpt-auth";
import { provisionIrisUser } from "../../../../lib/authz";
import { listProviderStatus, routeIrisVoice } from "../../../../lib/iris-model-router";
import { probeAllProviders } from "../../../../lib/iris-provider-probe";
import { requireOrgContext } from "../../../../lib/iris-tenant";
import { recordOrgObs } from "../../../../lib/iris-obs-store";
import { requireStepUp } from "../../../../lib/iris-step-up";
import { loadBrainSnapshot } from "../../../../lib/iris-brain-store";

export const dynamic = "force-dynamic";

const PROBE_CACHE_MS = 60_000;
let probeCache: { at: number; key: string; value: Awaited<ReturnType<typeof probeAllProviders>> } | null = null;

function probeCacheKey(providers: Array<{ id: string; configured: boolean }>) {
  return providers.map(item => `${item.id}:${item.configured ? 1 : 0}`).join("|");
}

/** Estado de proveedores. `?probe=1` ejecuta sondas honestas (key ≠ live). */
export async function GET(request: Request) {
  const identity = await getChatGPTUser();
  if (!identity) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const user = await provisionIrisUser(identity);
  if (user.status !== "ACTIVE") return Response.json({ error: "IRIS access is suspended." }, { status: 403 });
  const stepUp = await requireStepUp(user.email);
  if (stepUp) return stepUp;

  const bindings = env as unknown as Record<string, string | undefined>;
  const providers = listProviderStatus(bindings);
  const brain = await loadBrainSnapshot();
  const voice = routeIrisVoice(bindings);
  const wantProbe = new URL(request.url).searchParams.get("probe") === "1";
  let probes = null as Awaited<ReturnType<typeof probeAllProviders>> | null;
  if (wantProbe) {
    const cacheKey = probeCacheKey(providers);
    const fresh = probeCache && probeCache.key === cacheKey && Date.now() - probeCache.at < PROBE_CACHE_MS;
    probes = fresh ? probeCache!.value : await probeAllProviders(bindings);
    if (!fresh) {
      probeCache = { at: Date.now(), key: cacheKey, value: probes };
    try {
      const ctx = await requireOrgContext(user.email);
      await recordOrgObs({
        organizationId: ctx.organization.id,
        actorEmail: user.email,
        kind: "provider_probe",
        value: probes.providers.filter(item => item.status === "live_ok" || item.status === "local_ready").length,
        label: "status_probe",
      });
    } catch {
      // org optional for probe snapshot
    }
    }
  }

  const probeSummary = probes
    ? {
      liveVerified: probes.providers.filter(item => item.status === "live_ok").map(item => item.id),
      configuredOnly: probes.providers.filter(item => item.configured && item.status !== "live_ok").map(item => item.id),
      notConfigured: probes.providers.filter(item => !item.configured).map(item => item.id),
      // liveVerified means a real HTTP probe succeeded; configuredOnly means
      // a key is present but no live call has proven the integration.
      providers: probes.providers.map(item => ({
        id: item.id,
        configured: item.configured,
        liveVerified: item.status === "live_ok",
        status: item.status,
        httpStatus: item.httpStatus ?? null,
        detail: item.detail,
        durationMs: item.durationMs ?? null,
      })),
    }
    : null;

  return Response.json({
    refreshedAt: new Date().toISOString(),
    providers,
    brain: { connected: brain.connected, brainName: brain.brainName, memoryCount: brain.memoryCount, syncedAt: brain.syncedAt, sharedWith: ["claude", "grok", "openai"] },
    voice,
    probes,
    probeSummary,
    honesty: {
      configuredIsNotLive: true,
      note: "Una clave configurada no prueba integración live. Usa probe=1 o POST /api/iris-coordinator probe_providers. Solo liveVerified=true (HTTP real OK) significa probado en vivo.",
    },
    coordination: {
      edit: "local",
      analysis: "openai",
      speech: voice.provider === "elevenlabs" ? "elevenlabs" : "browser",
      fallback: "local",
    },
  });
}
