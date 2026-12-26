import { getChatGPTUser } from "../../../chatgpt-auth";
import { logAudit, provisionIrisUser } from "../../../../lib/authz";
import { issueBiometricSession } from "../../../../lib/passkeys";
import { validPasswordInput } from "../../../../lib/iris-login-core";
import { createPassword } from "../../../../lib/passwords";
import { requireFactorEnrollment, suspendedResponse } from "../../../../lib/iris-step-up";

export async function POST(request: Request) {
  const identity = await getChatGPTUser();
  if (!identity) return Response.json({ error: "Authentication required" }, { status: 401 });
  const user = await provisionIrisUser(identity);
  const suspended = suspendedResponse(user.status);
  if (suspended) return suspended;
  const enrollment = await requireFactorEnrollment(user.email);
  if (enrollment) {
    await logAudit(user.email, "STEP_UP_FACTOR_ENROLLMENT", "step_up_access", "DENIED", { reason: "existing_factor_not_verified" });
    return enrollment;
  }
  const body = await request.json().catch(() => ({})) as { password?: unknown; confirmation?: unknown };
  if (!validPasswordInput(body.password) || !validPasswordInput(body.confirmation) || body.password.length < 12) {
    return Response.json({ error: "La contraseña debe tener entre 12 y 128 caracteres." }, { status: 400 });
  }
  if (body.password !== body.confirmation) return Response.json({ error: "Las contraseñas no coinciden." }, { status: 400 });
  try {
    await createPassword(user.email, body.password);
    await issueBiometricSession(user.email, request.url);
    await logAudit(user.email, "IRIS_PASSWORD_CREATED", "step_up_access", "SUCCESS");
    return Response.json({ configured: true });
  } catch (error) {
    await logAudit(user.email, "IRIS_PASSWORD_CREATED", "step_up_access", "DENIED");
    return Response.json({ error: error instanceof Error ? error.message : "No se pudo crear la contraseña." }, { status: 400 });
  }
}
