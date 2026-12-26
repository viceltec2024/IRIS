import { getChatGPTUser } from "../../../chatgpt-auth";
import { logAudit, provisionIrisUser } from "../../../../lib/authz";
import { validPasswordInput } from "../../../../lib/iris-login-core";
import { canAttemptPassword, changePassword } from "../../../../lib/passwords";
import { suspendedResponse } from "../../../../lib/iris-step-up";

export async function POST(request: Request) {
  const identity = await getChatGPTUser();
  if (!identity) return Response.json({ error: "Authentication required" }, { status: 401 });
  const user = await provisionIrisUser(identity);
  const suspended = suspendedResponse(user.status);
  if (suspended) return suspended;

  if (!(await canAttemptPassword(user.email))) {
    await logAudit(user.email, "IRIS_PASSWORD_CHANGED", "step_up_access", "DENIED", { reason: "rate_limited" });
    return Response.json({ error: "Demasiados intentos. Espera 15 minutos." }, { status: 429 });
  }

  const body = await request.json().catch(() => ({})) as { currentPassword?: unknown; newPassword?: unknown; confirmation?: unknown };
  if (!validPasswordInput(body.currentPassword)) {
    return Response.json({ error: "La contraseña actual es incorrecta." }, { status: 401 });
  }
  if (!validPasswordInput(body.newPassword) || !validPasswordInput(body.confirmation) || body.newPassword.length < 12 || body.newPassword !== body.confirmation) {
    return Response.json({ error: "La contraseña nueva debe tener entre 12 y 128 caracteres y coincidir." }, { status: 400 });
  }

  try {
    await changePassword(user.email, body.currentPassword, body.newPassword);
    await logAudit(user.email, "IRIS_PASSWORD_CHANGED", "step_up_access", "SUCCESS");
    return Response.json({ changed: true });
  } catch (error) {
    await logAudit(user.email, "IRIS_PASSWORD_CHANGED", "step_up_access", "DENIED");
    return Response.json({ error: error instanceof Error ? error.message : "No se pudo cambiar la contraseña." }, { status: 400 });
  }
}
