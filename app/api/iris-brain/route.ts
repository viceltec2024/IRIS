import { getChatGPTUser } from "../../chatgpt-auth";
import { provisionIrisUser } from "../../../lib/authz";
import { requireStepUp } from "../../../lib/iris-step-up";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { loadBrainSnapshot } from "../../../lib/iris-brain-store";

export const dynamic = "force-dynamic";

/** Estado real de la copia local de Brain Memory. Solo lectura. */
export async function GET() {
  const identity = await getChatGPTUser();
  const user = identity ? await provisionIrisUser(identity) : null;
  if (!user || user.status !== "ACTIVE") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const stepUp = await requireStepUp(user.email);
  if (stepUp) return stepUp;
  if (!(await enforceRateLimit(`iris-brain:${user.email}`, 40, 60 * 1000))) {
    return Response.json({ error: "Demasiadas consultas. Espera un momento." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const snapshot = await loadBrainSnapshot();
  return Response.json({
    ...snapshot,
    source: "brain-memory",
    mode: "local-snapshot",
    credentialsStored: false,
  }, { headers: { "Cache-Control": "no-store" } });
}
