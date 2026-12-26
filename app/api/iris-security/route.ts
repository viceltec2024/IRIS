import { and, desc, eq, ne } from "drizzle-orm";
import { cookies } from "next/headers";
import { getChatGPTUser } from "../../chatgpt-auth";
import { devAuthEnabled } from "../../dev-auth";
import { getDb } from "../../../db";
import { auditEvents, biometricSessions, devices } from "../../../db/schema";
import { provisionIrisUser } from "../../../lib/authz";
import { getBillingProvider } from "../../../lib/iris-billing-core";
import { loadOrgDeskValue } from "../../../lib/iris-org-store";
import { parseMemoryStore } from "../../../lib/iris-memory";
import { requireOrgContext } from "../../../lib/iris-tenant";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { requireStepUp } from "../../../lib/iris-step-up";
import { securityPosture, verifyAuditLinks } from "../../../lib/iris-security-posture";
import { BIOMETRIC_COOKIE } from "../../../lib/passkeys";
import { sameOriginRequest } from "../../../lib/iris-login-core";
import workerSource from "../../../worker/index.ts?raw";

export const dynamic = "force-dynamic";

const ONLINE_MS = 5 * 60 * 1000;

async function digest(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function currentUser() {
  const identity = await getChatGPTUser();
  if (!identity) return null;
  const user = await provisionIrisUser(identity);
  return user.status === "ACTIVE" ? user : null;
}

export async function GET() {
  const user = await currentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (user.status !== "ACTIVE") return Response.json({ error: "El acceso a IRIS está suspendido." }, { status: 403 });
  const stepUp = await requireStepUp(user.email);
  if (stepUp) return stepUp;
  if (!(await enforceRateLimit(`iris-security:${user.email}`, 30, 60 * 1000))) {
    return Response.json({ error: "Demasiadas consultas de seguridad." }, { status: 429 });
  }

  const db = getDb();
  const chainRows = await db.select({
    id: auditEvents.id,
    previousHash: auditEvents.previousHash,
    eventHash: auditEvents.eventHash,
  }).from(auditEvents).orderBy(desc(auditEvents.id)).limit(40);
  const chain = verifyAuditLinks([...chainRows].reverse());
  const audit = await db.select().from(auditEvents).where(eq(auditEvents.actorEmail, user.email)).orderBy(desc(auditEvents.id)).limit(40);
  const failedLogins = audit.filter(row => /LOGIN|PASSWORD|PASSKEY/i.test(row.action) && row.outcome === "DENIED").length;
  const guardianBlocks = audit.filter(row => /GUARDIAN/i.test(row.action)).length;
  const owned = await db.select().from(devices).where(eq(devices.ownerEmail, user.email));
  const now = Date.now();
  const devicesOnline = owned.filter(device => {
    const seen = Date.parse(device.lastSeenAt || "");
    return device.status === "ONLINE" && Number.isFinite(seen) && now - seen < ONLINE_MS;
  }).length;
  let pendingLessons = 0;
  let approvedLessons = 0;
  try {
    const ctx = await requireOrgContext(user.email);
    const loaded = await loadOrgDeskValue({ kind: "memory", organizationId: ctx.organization.id, email: user.email });
    const memory = loaded.value ? parseMemoryStore(loaded.value) : { records: [] as { kind: string; promotion: string }[] };
    for (const record of memory.records || []) {
      if (record.kind !== "lesson") continue;
      if (record.promotion === "approved") approvedLessons += 1;
      if (record.promotion === "pending" || record.promotion === "none") pendingLessons += 1;
    }
  } catch {
    pendingLessons = 0;
    approvedLessons = 0;
  }
  const billing = getBillingProvider(process.env);
  const sessions = await db.select({
    createdAt: biometricSessions.createdAt,
    expiresAt: biometricSessions.expiresAt,
  }).from(biometricSessions).where(eq(biometricSessions.ownerEmail, user.email));
  const posture = securityPosture({
    billingLive: process.env.IRIS_BILLING_LIVE === "1" || billing.mode === "blocked_live",
    chargeEnabled: billing.chargeEnabled,
    devSkipStepUp: devAuthEnabled(),
    production: process.env.NODE_ENV === "production",
    failedLogins,
    guardianBlocks,
    devicesOnline,
    devicesTotal: owned.length,
    auditChainOk: chain.ok,
    pendingLessons,
    approvedLessons,
    // Se lee el código del Worker que atiende las peticiones, no una bandera aparte.
    crossSiteGuard: /crossSiteMutationBlocked\(request\)/.test(workerSource),
    localHostGuard: /localDevHostBlocked\(request, localDevAuth\)/.test(workerSource),
    cspScriptSrc: workerSource.match(/"(script-src [^"]*)"/)?.[1] || "",
  });
  return Response.json({ posture, chain, sessions, billing: { mode: billing.mode, chargeEnabled: billing.chargeEnabled } });
}

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (user.status !== "ACTIVE") return Response.json({ error: "El acceso a IRIS está suspendido." }, { status: 403 });
  const stepUp = await requireStepUp(user.email);
  if (stepUp) return stepUp;
  if (!sameOriginRequest(request.url, request.headers.get("origin"))) {
    return Response.json({ error: "Origen no permitido." }, { status: 403 });
  }
  const body = await request.json().catch(() => ({})) as { action?: string };
  if (body.action !== "revoke_other_sessions") {
    return Response.json({ error: "Acción no permitida." }, { status: 400 });
  }
  const raw = (await cookies()).get(BIOMETRIC_COOKIE)?.value || "";
  if (!raw) return Response.json({ revoked: 0, detail: "No hay una sesión biométrica que conservar." });
  const current = await digest(raw);
  const removed = await getDb().delete(biometricSessions).where(and(
    eq(biometricSessions.ownerEmail, user.email),
    ne(biometricSessions.tokenHash, current),
  )).returning({ tokenHash: biometricSessions.tokenHash });
  return Response.json({ revoked: removed.length, detail: "Se cerraron las otras sesiones. La actual sigue." });
}
