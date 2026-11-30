import { and, desc, eq, inArray } from "drizzle-orm";
import { getChatGPTUser } from "../../chatgpt-auth";
import { getDb } from "../../../db";
import { agentRequestNonces, appSettings, devices, incidentStates, remediationPlans, responseActions, securityAlerts, trustedApplications } from "../../../db/schema";
import { listAgentCommandsForDevices, queueAgentCommands } from "../../../lib/iris-agent-commands";
import { type AgentTelemetry, deviceView } from "../../../lib/iris-device-view";
import { commandsForAlert } from "../../../lib/iris-live-soc";
import { irisReconnectOrigin } from "../../../lib/iris-origin";
import { listRecentAudit, logAudit, provisionIrisUser } from "../../../lib/authz";
import { parseWalletSessionValue } from "../../../lib/iris-chain";
import { approveProposal, parsePurchaseDesk, rejectProposal } from "../../../lib/iris-purchases";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { onlyVisible, rowVisible } from "../../../lib/iris-tenant-scope";
import {
  TenantAccessError,
  alertScope,
  assertTenantAction,
  deviceScope,
  incidentStateScope,
  remediationScope,
  resolveSocContext,
  responseActionScope,
  trustedScope,
  type SocContext,
} from "../../../lib/iris-platform-access";

const WALLET_KEY = "iris_local_wallet_session";
const DESK_KEY = "iris_purchase_desk";

async function currentUser() {
  const identity = await getChatGPTUser();
  if (!identity) return null;
  return provisionIrisUser(identity);
}

/**
 * E1: todo acceso al SOC pasa por el contexto de organización (o break-glass
 * de solo lectura). Devuelve una respuesta de error lista si no hay acceso.
 */
async function socFor(email: string, breakGlassOrganizationId?: string | null): Promise<SocContext | Response> {
  try {
    return await resolveSocContext(email, { breakGlassOrganizationId });
  } catch (error) {
    const status = error instanceof TenantAccessError ? error.status : 403;
    return Response.json({ error: error instanceof TenantAccessError ? error.message : "No tienes acceso a una organización activa." }, { status });
  }
}

function deniedResponse(error: unknown) {
  if (error instanceof TenantAccessError) return Response.json({ error: error.message }, { status: error.status });
  throw error;
}

async function visibleDevice(soc: SocContext, deviceId: string) {
  const [device] = await getDb().select().from(devices).where(and(eq(devices.id, deviceId), deviceScope(soc.ctx))).limit(1);
  return device && rowVisible({ organizationId: device.organizationId, legacyOwnerEmail: device.ownerEmail }, soc.ctx) ? device : null;
}

async function visibleAlert(soc: SocContext, alertId: string) {
  const [alert] = await getDb().select().from(securityAlerts).where(and(eq(securityAlerts.id, alertId), alertScope(soc.ctx))).limit(1);
  return alert && rowVisible({ organizationId: alert.organizationId, legacyOwnerEmail: alert.ownerEmail }, soc.ctx) ? alert : null;
}

export async function GET(request: Request) {
  const user = await currentUser();
  if (!user || user.status !== "ACTIVE") return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await enforceRateLimit(`security-state:get:${user.email}`, 120, 60 * 1000))) {
    return Response.json({ error: "Demasiadas consultas. Espera un momento." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  // Break-glass (solo lectura): ?breakGlassOrg=<id> exige rol de plataforma y grant vigente.
  const breakGlassOrg = new URL(request.url).searchParams.get("breakGlassOrg");
  const soc = await socFor(user.email, breakGlassOrg);
  if (soc instanceof Response) return soc;
  const { ctx } = soc;
  const db = getDb();
  const deviceRows = onlyVisible(
    await db.select().from(devices).where(deviceScope(ctx)).orderBy(desc(devices.createdAt)),
    ctx,
    row => row.ownerEmail,
  );
  const deviceIds = deviceRows.map(device => device.id);
  const trustedRows = deviceIds.length ? (await db.select().from(trustedApplications).where(and(inArray(trustedApplications.deviceId, deviceIds), trustedScope(ctx, deviceIds)))) : [];
  const alerts = deviceIds.length
    ? onlyVisible(await db.select().from(securityAlerts).where(and(inArray(securityAlerts.deviceId, deviceIds), alertScope(ctx))).orderBy(desc(securityAlerts.lastSeenAt)).limit(100), ctx, row => row.ownerEmail)
    : [];
  const remediations = deviceIds.length
    ? onlyVisible(await db.select().from(remediationPlans).where(and(inArray(remediationPlans.deviceId, deviceIds), remediationScope(ctx))).orderBy(desc(remediationPlans.approvedAt)).limit(100), ctx, row => row.ownerEmail)
    : [];
  const agentCommands = deviceIds.length
    ? (await listAgentCommandsForDevices(deviceIds)).slice(0, 60)
    : [];
  const incidents = onlyVisible(await db.select().from(incidentStates).where(incidentStateScope(ctx)), ctx, row => row.updatedBy);
  const actions = onlyVisible(await db.select().from(responseActions).where(responseActionScope(ctx)).orderBy(desc(responseActions.createdAt)).limit(30), ctx, row => row.actorEmail);
  const audit = await listRecentAudit(user.email, { organizationId: ctx.organizationId, orgRole: soc.orgRole }, 40);
  // Cartera y compras son datos PERSONALES del usuario (no de la organización); en break-glass no se exponen.
  const personal = soc.mode === "member";
  const [walletRow] = personal ? await db.select().from(appSettings).where(eq(appSettings.key, `${WALLET_KEY}:${user.email}`)).limit(1) : [];
  const wallet = parseWalletSessionValue(walletRow?.value || "");
  const [deskRow] = personal ? await db.select().from(appSettings).where(eq(appSettings.key, `${DESK_KEY}:${user.email}`)).limit(1) : [];
  const purchases = parsePurchaseDesk(deskRow?.value || "").proposals.filter(item => item.status === "awaiting_approval");
  return Response.json({
    live: true,
    organizationId: ctx.organizationId,
    accessMode: soc.mode,
    agentOrigin: irisReconnectOrigin(new URL(request.url).origin, process.env.IRIS_PUBLIC_ORIGIN || ""),
    incidents,
    actions,
    alerts,
    remediations,
    agentCommands,
    audit,
    purchases,
    wallet: wallet ? { connected: true, address: wallet.address, mode: wallet.mode } : { connected: false, address: "", mode: "watch" },
    devices: deviceRows.map(device => deviceView(device, trustedRows.filter(row => row.deviceId === device.id).map(row => row.appName))),
  });
}

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user || user.status !== "ACTIVE") return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await enforceRateLimit(`security-state:write:${user.email}`, 60, 60 * 1000))) {
    return Response.json({ error: "Demasiadas acciones. Espera un momento." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const soc = await socFor(user.email);
  if (soc instanceof Response) return soc;
  const orgId = soc.ctx.organizationId;
  const body = await request.json().catch(() => ({})) as { type?: string; name?: string; platform?: string; deviceId?: string; appName?: string };
  if (body.type === "trust_application" && body.deviceId && body.appName) {
    try { await assertTenantAction(soc, "application.trust", body.deviceId); } catch (error) { return deniedResponse(error); }
    const db = getDb();
    const device = await visibleDevice(soc, body.deviceId);
    if (!device) return Response.json({ error: "Device not found" }, { status: 404 });
    let telemetry: AgentTelemetry = {};
    try { telemetry = JSON.parse(device.telemetry || "{}"); } catch { telemetry = {}; }
    const appName = String(body.appName).trim().slice(0, 100);
    if (!(telemetry.riskyApplications || []).includes(appName)) return Response.json({ error: "Application is not awaiting review" }, { status: 400 });
    await db.insert(trustedApplications).values({ id: crypto.randomUUID(), deviceId: device.id, appName, approvedBy: user.email, organizationId: device.organizationId }).onConflictDoNothing();
    await logAudit(user.email, "APPLICATION_TRUSTED", device.id, "SUCCESS", { appName }, orgId);
    const trustedRows = await db.select().from(trustedApplications).where(and(eq(trustedApplications.deviceId, device.id), trustedScope(soc.ctx, [device.id])));
    return Response.json({ device: deviceView(device, trustedRows.map(row => row.appName)) });
  }
  if (body.type === "rotate_device_code" && body.deviceId) {
    try { await assertTenantAction(soc, "device.rotate_code", body.deviceId); } catch (error) { return deniedResponse(error); }
    const device = await visibleDevice(soc, body.deviceId);
    if (!device) return Response.json({ error: "Device not found" }, { status: 404 });
    const enrollmentCode = crypto.randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase();
    const [updated] = await getDb().update(devices).set({ enrollmentCode, agentTokenHash: null, agentTokenIssuedAt: null, agentTokenExpiresAt: null, status: "PENDING", risk: "UNKNOWN", lastSeenAt: null, telemetry: "{}" }).where(eq(devices.id, device.id)).returning();
    await logAudit(user.email, "DEVICE_ENROLLMENT_ROTATED", device.id, "SUCCESS", {}, orgId);
    return Response.json({ device: deviceView(updated) });
  }
  if (body.type !== "device_enrollment") return Response.json({ error: "Unsupported request" }, { status: 400 });
  try { await assertTenantAction(soc, "device.enroll", "device_enrollment"); } catch (error) { return deniedResponse(error); }
  const name = String(body.name || "My Mac").trim().slice(0, 80);
  const platform = String(body.platform || "macOS").trim().slice(0, 40);
  const id = crypto.randomUUID();
  const enrollmentCode = crypto.randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase();
  // E1: todo dispositivo nuevo nace dentro de la organización activa.
  const [created] = await getDb().insert(devices).values({ id, ownerEmail: user.email, name, platform, enrollmentCode, organizationId: orgId }).returning();
  await logAudit(user.email, "DEVICE_ENROLLMENT_CREATED", id, "SUCCESS", { name, platform }, orgId);
  return Response.json({ device: deviceView(created) }, { status: 201 });
}

export async function DELETE(request: Request) {
  const user = await currentUser();
  if (!user || user.status !== "ACTIVE") return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await enforceRateLimit(`security-state:write:${user.email}`, 60, 60 * 1000))) {
    return Response.json({ error: "Demasiadas acciones. Espera un momento." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const soc = await socFor(user.email);
  if (soc instanceof Response) return soc;
  const body = await request.json().catch(() => ({})) as { deviceId?: string };
  if (!body.deviceId) return Response.json({ error: "Device ID is required" }, { status: 400 });
  try { await assertTenantAction(soc, "device.delete", body.deviceId); } catch (error) { return deniedResponse(error); }

  const db = getDb();
  const device = await visibleDevice(soc, body.deviceId);
  if (!device) {
    return Response.json({ error: "Device not found" }, { status: 404 });
  }

  await db.delete(trustedApplications).where(eq(trustedApplications.deviceId, device.id));
  await db.delete(securityAlerts).where(eq(securityAlerts.deviceId, device.id));
  await db.delete(remediationPlans).where(eq(remediationPlans.deviceId, device.id));
  await db.delete(agentRequestNonces).where(eq(agentRequestNonces.deviceId, device.id));
  await db.delete(devices).where(eq(devices.id, device.id));
  await logAudit(user.email, "DEVICE_DELETED", device.id, "SUCCESS", { name: device.name, platform: device.platform }, soc.ctx.organizationId);
  return Response.json({ deleted: true, deviceId: device.id });
}

export async function PATCH(request: Request) {
  const user = await currentUser();
  if (!user || user.status !== "ACTIVE") return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await enforceRateLimit(`security-state:write:${user.email}`, 60, 60 * 1000))) {
    return Response.json({ error: "Demasiadas acciones. Espera un momento." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  const soc = await socFor(user.email);
  if (soc instanceof Response) return soc;
  const orgId = soc.ctx.organizationId;
  const body = await request.json().catch(() => ({})) as { type?: string; alertId?: string; alertStatus?: "ACKNOWLEDGED" | "RESOLVED"; incidentId?: string; decision?: "approve" | "reject"; language?: "es" | "en" };
  if (body.type === "start_remediation" && body.alertId) {
    try { await assertTenantAction(soc, "remediation.approve", body.alertId); } catch (error) { return deniedResponse(error); }
    const db = getDb();
    const alert = await visibleAlert(soc, body.alertId);
    if (!alert || alert.status === "RESOLVED") return Response.json({ error: "Active alert not found" }, { status: 404 });
    const now = new Date().toISOString();
    const [plan] = await db.insert(remediationPlans).values({ id: crypto.randomUUID(), alertId: alert.id, deviceId: alert.deviceId, ownerEmail: alert.ownerEmail, actionCode: alert.code, status: "VERIFYING", approvedBy: user.email, approvedAt: now, lastCheckedAt: now, organizationId: alert.organizationId }).onConflictDoUpdate({ target: remediationPlans.alertId, set: { status: "VERIFYING", approvedBy: user.email, approvedAt: now, lastCheckedAt: now, verifiedAt: null } }).returning();
    await db.update(securityAlerts).set({ status: "ACKNOWLEDGED", updatedBy: user.email }).where(eq(securityAlerts.id, alert.id));
    await logAudit(user.email, "SAFE_REMEDIATION_APPROVED", alert.deviceId, "SUCCESS", { alertId: alert.id, actionCode: alert.code, execution: "USER_GUIDED_AGENT_VERIFIED" }, orgId);
    return Response.json({ remediation: plan });
  }
  if (body.type === "alert_action" && body.alertId && ["ACKNOWLEDGED", "RESOLVED"].includes(body.alertStatus || "")) {
    try { await assertTenantAction(soc, "alert.update", body.alertId); } catch (error) { return deniedResponse(error); }
    const db = getDb();
    const alert = await visibleAlert(soc, body.alertId);
    if (!alert) return Response.json({ error: "Alert not found" }, { status: 404 });
    const now = new Date().toISOString();
    const [updated] = await db.update(securityAlerts).set({ status: body.alertStatus!, updatedBy: user.email, resolvedAt: body.alertStatus === "RESOLVED" ? now : null }).where(eq(securityAlerts.id, alert.id)).returning();
    await logAudit(user.email, body.alertStatus === "RESOLVED" ? "SECURITY_ALERT_RESOLVED" : "SECURITY_ALERT_ACKNOWLEDGED", alert.deviceId, "SUCCESS", { alertId: alert.id, code: alert.code }, orgId);
    return Response.json({ alert: updated });
  }
  if (!body.incidentId || !["approve", "reject"].includes(body.decision || "")) return Response.json({ error: "Invalid action" }, { status: 400 });
  const approved = body.decision === "approve";
  const now = new Date().toISOString();
  const db = getDb();
  const language = body.language === "en" ? "en" : "es";

  if (body.incidentId.startsWith("purchase:")) {
    const proposalId = body.incidentId.slice("purchase:".length);
    const deskKey = `${DESK_KEY}:${user.email}`;
    const [deskRow] = await db.select().from(appSettings).where(eq(appSettings.key, deskKey)).limit(1);
    const desk = parsePurchaseDesk(deskRow?.value || "");
    try {
      if (approved) {
        const result = approveProposal(desk, proposalId);
        await db.insert(appSettings).values({ key: deskKey, value: JSON.stringify(result.state), updatedBy: user.email, updatedAt: now }).onConflictDoUpdate({
          target: appSettings.key,
          set: { value: JSON.stringify(result.state), updatedBy: user.email, updatedAt: now },
        });
        await db.insert(incidentStates).values({ incidentId: body.incidentId, status: "Contained", updatedBy: user.email, updatedAt: now }).onConflictDoUpdate({ target: incidentStates.incidentId, set: { status: "Contained", updatedBy: user.email, updatedAt: now } });
        await db.insert(responseActions).values({ incidentId: body.incidentId, actorEmail: user.email, action: "APPROVE_PURCHASE", outcome: "COMPLETED", mode: "LIVE" });
        await logAudit(user.email, "IRIS_PURCHASE_APPROVED", result.proposal.id, "SUCCESS", { mode: "LIVE", checkoutUrl: result.proposal.checkoutUrl });
        return Response.json({ incidentId: body.incidentId, status: "Contained", decision: "approve", checkoutUrl: result.proposal.checkoutUrl, mode: "LIVE" });
      }
      rejectProposal(desk, proposalId);
      await db.insert(appSettings).values({ key: deskKey, value: JSON.stringify(desk), updatedBy: user.email, updatedAt: now }).onConflictDoUpdate({
        target: appSettings.key,
        set: { value: JSON.stringify(desk), updatedBy: user.email, updatedAt: now },
      });
      await db.insert(responseActions).values({ incidentId: body.incidentId, actorEmail: user.email, action: "REJECT_PURCHASE", outcome: "REJECTED", mode: "LIVE" });
      await logAudit(user.email, "IRIS_PURCHASE_REJECTED", proposalId, "SUCCESS", { mode: "LIVE" });
      return Response.json({ incidentId: body.incidentId, status: null, decision: "reject", mode: "LIVE" });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "Purchase decision failed" }, { status: 400 });
    }
  }

  try { await assertTenantAction(soc, "incident.decide", body.incidentId); } catch (error) { return deniedResponse(error); }

  if (body.incidentId.startsWith("device:")) {
    const deviceId = body.incidentId.slice("device:".length);
    const device = await visibleDevice(soc, deviceId);
    if (!device) return Response.json({ error: "Device not found" }, { status: 404 });
    if (approved) await db.insert(incidentStates).values({ incidentId: body.incidentId, status: "Contained", updatedBy: user.email, updatedAt: now, organizationId: device.organizationId }).onConflictDoUpdate({ target: incidentStates.incidentId, set: { status: "Contained", updatedBy: user.email, updatedAt: now } });
    await db.insert(responseActions).values({ incidentId: body.incidentId, actorEmail: user.email, action: approved ? "ACKNOWLEDGE_OFFLINE_AGENT" : "REJECT_RESPONSE_PLAN", outcome: approved ? "COMPLETED" : "REJECTED", mode: "LIVE", organizationId: device.organizationId });
    await logAudit(user.email, approved ? "INCIDENT_RESPONSE_APPROVED" : "INCIDENT_RESPONSE_REJECTED", body.incidentId, "SUCCESS", { mode: "LIVE", kind: "device" }, orgId);
    return Response.json({ incidentId: body.incidentId, status: approved ? "Contained" : null, decision: body.decision, mode: "LIVE" });
  }

  const alert = await visibleAlert(soc, body.incidentId);
  if (!alert) return Response.json({ error: "Live incident not found" }, { status: 404 });
  if (approved) {
    const [plan] = await db.insert(remediationPlans).values({ id: crypto.randomUUID(), alertId: alert.id, deviceId: alert.deviceId, ownerEmail: alert.ownerEmail, actionCode: alert.code, status: "VERIFYING", approvedBy: user.email, approvedAt: now, lastCheckedAt: now, organizationId: alert.organizationId }).onConflictDoUpdate({ target: remediationPlans.alertId, set: { status: "VERIFYING", approvedBy: user.email, approvedAt: now, lastCheckedAt: now, verifiedAt: null } }).returning();
    await db.update(securityAlerts).set({ status: "ACKNOWLEDGED", updatedBy: user.email }).where(eq(securityAlerts.id, alert.id));
    const queued = await queueAgentCommands(alert.deviceId, user.email, commandsForAlert(alert.code, language), alert.id);
    await db.insert(incidentStates).values({ incidentId: alert.id, status: "Investigating", updatedBy: user.email, updatedAt: now, organizationId: alert.organizationId }).onConflictDoUpdate({ target: incidentStates.incidentId, set: { status: "Investigating", updatedBy: user.email, updatedAt: now } });
    await db.insert(responseActions).values({ incidentId: alert.id, actorEmail: user.email, action: "DISPATCH_AGENT_COMMANDS", outcome: "COMPLETED", mode: "LIVE", organizationId: alert.organizationId });
    await logAudit(user.email, "INCIDENT_RESPONSE_APPROVED", alert.id, "SUCCESS", { mode: "LIVE", actionCode: alert.code, commands: queued.map(item => item.code) }, orgId);
    return Response.json({ incidentId: alert.id, status: "Investigating", decision: "approve", mode: "LIVE", remediation: plan, commands: queued.map(item => item.code) });
  }
  await db.insert(responseActions).values({ incidentId: alert.id, actorEmail: user.email, action: "REJECT_RESPONSE_PLAN", outcome: "REJECTED", mode: "LIVE", organizationId: alert.organizationId });
  await logAudit(user.email, "INCIDENT_RESPONSE_REJECTED", alert.id, "SUCCESS", { mode: "LIVE" }, orgId);
  return Response.json({ incidentId: alert.id, status: null, decision: "reject", mode: "LIVE" });
}
