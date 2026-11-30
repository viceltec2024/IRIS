import { getChatGPTUser, irisSignInPath, irisSignOutPath } from "../chatgpt-auth";
import { listRecentAudit, provisionIrisUser } from "../../lib/authz";
import { ShieldCheck } from "@phosphor-icons/react/dist/ssr";
import { redirect } from "next/navigation";
import SecurityOperations from "./security-operations";
import PasskeyGate from "./passkey-gate";
import LocalConnect from "../local-connect";
import { dashboardDeviceBootstrap } from "../../lib/iris-dashboard-bootstrap";
import { isBiometricVerified, passkeysFor } from "../../lib/passkeys";
import { passwordConfigured } from "../../lib/passwords";
import { devAuthEnabled } from "../dev-auth";
import { requireOrgContext } from "../../lib/iris-tenant";

export const dynamic = "force-dynamic";

export default async function Dashboard() {
  const identity = await getChatGPTUser();
  if (!identity) {
    if (devAuthEnabled()) return <LocalConnect returnTo="/dashboard" />;
    redirect(irisSignInPath("/dashboard"));
  }
  const user = await provisionIrisUser(identity);

  if (user.status !== "ACTIVE") {
    return <main className="blocked-state"><ShieldCheck weight="fill" /><h1>Access suspended</h1><p>Contact an IRIS administrator to restore access.</p><a href={irisSignOutPath()}>Cerrar sesión</a></main>;
  }

  // E1: el dashboard trabaja siempre dentro de la organización activa.
  const org = await requireOrgContext(user.email);
  const tenant = { organizationId: org.organization.id, email: user.email };
  const events = await listRecentAudit(user.email, { organizationId: tenant.organizationId, orgRole: org.membership.role });
  const bootstrap = await dashboardDeviceBootstrap(tenant);
  const passkeyEnrolled = (await passkeysFor(user.email)).length > 0;
  const hasPassword = await passwordConfigured(user.email);
  const skipStepUp = devAuthEnabled();
  const verified = skipStepUp ? true : (passkeyEnrolled || hasPassword ? await isBiometricVerified(user.email) : false);
  const signOutPath = skipStepUp ? "/dev/sign-out?return_to=/" : irisSignOutPath();
  return <PasskeyGate passkeyEnrolled={passkeyEnrolled} passwordConfigured={hasPassword} verified={verified} signOutPath={signOutPath} devSkipStepUp={skipStepUp}>
    <SecurityOperations user={{ email: user.email, displayName: user.displayName || user.email, role: user.role }} auditCount={events.length} signOutPath={signOutPath} initialDevices={bootstrap.devices} initialAgentOrigin={bootstrap.agentOrigin} />
  </PasskeyGate>;
}
