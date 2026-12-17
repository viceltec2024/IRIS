/**
 * Postura calculada solo con hechos que el llamador ya comprobó.
 * Un dato ausente no se cuenta como aprobado.
 */

export type PostureCheck = {
  id: string;
  ok: boolean | null;
  scored: boolean;
  label: string;
  detail: string;
};

export type PostureInput = {
  billingLive: boolean;
  chargeEnabled: boolean;
  devSkipStepUp: boolean;
  production: boolean;
  failedLogins: number;
  guardianBlocks: number;
  devicesOnline: number;
  devicesTotal: number;
  auditChainOk: boolean | null;
  pendingLessons: number;
  approvedLessons: number;
};

export function securityPosture(input: PostureInput, language: "es" | "en" = "es") {
  const es = language === "es";
  const checks: PostureCheck[] = [
    {
      id: "billing_live",
      ok: !input.billingLive,
      scored: true,
      label: es ? "Cobro en vivo apagado" : "Live billing off",
      detail: input.billingLive
        ? (es ? "IRIS_BILLING_LIVE está activo. El código sigue sin cobrar, pero la bandera no debería estarlo." : "IRIS_BILLING_LIVE is set. Code still does not charge, but the flag should stay off.")
        : (es ? "IRIS_BILLING_LIVE no está en 1." : "IRIS_BILLING_LIVE is not 1."),
    },
    {
      id: "charge",
      ok: input.chargeEnabled === false,
      scored: true,
      label: es ? "chargeEnabled en falso" : "chargeEnabled is false",
      detail: input.chargeEnabled
        ? (es ? "El proveedor de cobro está habilitado." : "The billing provider can charge.")
        : (es ? "Ningún camino de cobro está habilitado." : "No charge path is enabled."),
    },
    {
      id: "step_up",
      ok: input.production ? !input.devSkipStepUp : null,
      scored: input.production,
      label: es ? "Step-up" : "Step-up",
      detail: input.devSkipStepUp
        ? (es ? "IRIS_DEV_SKIP_STEPUP está activo. En local es esperado; en producción no." : "IRIS_DEV_SKIP_STEPUP is on. Expected locally; not in production.")
        : (es ? "El atajo de step-up no está activo." : "The step-up bypass is not active."),
    },
    {
      id: "audit_chain",
      ok: input.auditChainOk,
      scored: input.auditChainOk !== null,
      label: es ? "Cadena de auditoría" : "Audit chain",
      detail: input.auditChainOk === null
        ? (es ? "Todavía no hay eventos con hash para verificar." : "There are no hashed events to verify yet.")
        : input.auditChainOk
          ? (es ? "Los hashes enlazados del tramo cargado coinciden." : "Linked hashes in the loaded slice match.")
          : (es ? "Un eslabón del tramo cargado no coincide." : "A link in the loaded slice does not match."),
    },
    {
      id: "failed_logins",
      ok: input.failedLogins === 0,
      scored: true,
      label: es ? "Accesos fallidos recientes" : "Recent failed sign-ins",
      detail: es ? `${input.failedLogins} en el registro cargado.` : `${input.failedLogins} in the loaded log.`,
    },
    {
      id: "agents",
      ok: input.devicesTotal === 0 ? null : input.devicesOnline > 0,
      scored: input.devicesTotal > 0,
      label: es ? "Agente con reporte fresco" : "Agent with a fresh report",
      detail: input.devicesTotal === 0
        ? (es ? "No hay dispositivos inscritos. No se finge uno en línea." : "No enrolled devices. None is pretended online.")
        : (es ? `${input.devicesOnline} de ${input.devicesTotal} en línea.` : `${input.devicesOnline} of ${input.devicesTotal} online.`),
    },
  ];
  const scored = checks.filter(item => item.scored && item.ok !== null);
  const passed = scored.filter(item => item.ok).length;
  return {
    score: scored.length ? Math.round((passed / scored.length) * 100) : null,
    passed,
    scored: scored.length,
    checks,
    guardianBlocks: input.guardianBlocks,
    lessons: { pending: input.pendingLessons, approved: input.approvedLessons },
    basis: es
      ? "Cada ítem sale de una bandera, un conteo o una verificación. Lo que no se pudo medir queda fuera del porcentaje."
      : "Each item comes from a flag, a count, or a check. What could not be measured stays out of the percentage.",
  };
}

export type ChainEvent = {
  id?: number;
  previousHash: string | null;
  eventHash: string | null;
};

/** Comprueba que cada evento apunte al hash del anterior. No rellena huecos. */
export function verifyAuditLinks(events: ChainEvent[]): { checked: number; ok: boolean | null; brokenAt: number | null } {
  const rows = events.filter(item => item.eventHash);
  if (rows.length < 2) return { checked: rows.length, ok: null, brokenAt: null };
  for (let index = 1; index < rows.length; index += 1) {
    const previous = rows[index - 1].eventHash;
    if (!previous || rows[index].previousHash !== previous) {
      return { checked: index, ok: false, brokenAt: rows[index].id ?? index };
    }
  }
  return { checked: rows.length - 1, ok: true, brokenAt: null };
}
