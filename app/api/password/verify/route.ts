import { getChatGPTUser } from "../../../chatgpt-auth";
import { logAudit, provisionIrisUser } from "../../../../lib/authz";
import { issueBiometricSession } from "../../../../lib/passkeys";
import { validPasswordInput } from "../../../../lib/iris-login-core";
import { canAttemptPassword, verifyPassword } from "../../../../lib/passwords";
import { requestOriginMeta } from "../../../../lib/iris-client-ip";
import { suspendedResponse } from "../../../../lib/iris-step-up";

export async function POST(request: Request) {
  const identity = await getChatGPTUser();
  if (!identity) return Response.json({ error: "Authentication required" }, { status: 401 });
  const user = await provisionIrisUser(identity);
  const suspended = suspendedResponse(user.status);
  if (suspended) return suspended;
  if (!(await canAttemptPassword(user.email))) {
    await logAudit(user.email, "IRIS_PASSWORD_VERIFIED", "step_up_access", "DENIED", { reason: "rate_limited", ...requestOriginMeta(request) });
    return Response.json({ error: "Demasiados intentos. Espera 15 minutos." }, { status: 429 });
  }
  const body = await request.json().catch(() => ({})) as { password?: unknown };
  const verified = validPasswordInput(body.password) && await verifyPassword(user.email, body.password);
  await logAudit(user.email, "IRIS_PASSWORD_VERIFIED", "step_up_access", verified ? "SUCCESS" : "DENIED", verified ? {} : requestOriginMeta(request));
  if (!verified) return Response.json({ error: "Contraseña incorrecta." }, { status: 401 });
  await issueBiometricSession(user.email, request.url);
  return Response.json({ verified: true });
}
