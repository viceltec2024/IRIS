"use client";

/* eslint-disable react-hooks/set-state-in-effect -- the panel loads pending data and grants on mount */
import { useEffect, useState } from "react";
import { LockKey, ShieldCheck, Warning } from "@phosphor-icons/react";
import type { Language } from "./dashboard-i18n";

/**
 * E1 · Datos sin organización (reclamación) y acceso excepcional (break-glass).
 * No maneja secretos. Toda decisión se valida y audita en el servidor.
 */

type PendingDevice = { id: string; name: string; platform: string; createdAt: string };
type Grant = {
  id: string;
  organizationId: string;
  platformActorEmail: string;
  reason: string;
  ticket: string | null;
  status: string;
  effectiveStatus: string;
  approvedBy: string | null;
  expiresAt: string | null;
  createdAt: string;
};
type ClaimsPayload = { canClaim?: boolean; pendingDevices?: PendingDevice[] };
type AccessPayload = { platformRole?: string | null; maxHours?: number; organizationGrants?: Grant[]; myRequests?: Grant[] };

export default function IrisTenantPanel({ language }: { language: Language }) {
  const es = language === "es";
  const [claims, setClaims] = useState<ClaimsPayload>({});
  const [access, setAccess] = useState<AccessPayload>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [request, setRequest] = useState({ organizationId: "", reason: "", ticket: "" });

  async function refresh() {
    const [claimsResponse, accessResponse] = await Promise.all([
      fetch("/api/iris-tenant-claims", { cache: "no-store" }),
      fetch("/api/iris-platform-access", { cache: "no-store" }),
    ]);
    if (claimsResponse.ok) setClaims(await claimsResponse.json() as ClaimsPayload);
    if (accessResponse.ok) setAccess(await accessResponse.json() as AccessPayload);
  }

  useEffect(() => { void refresh(); }, []);

  async function post(url: string, body: Record<string, unknown>, ok: string) {
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json() as { error?: string };
      setNotice(response.ok ? ok : (data.error || (es ? "No se pudo completar la acción." : "Action failed.")));
      await refresh();
    } catch {
      setNotice(es ? "No se pudo contactar con IRIS." : "Could not reach IRIS.");
    } finally {
      setBusy(false);
    }
  }

  const pending = claims.pendingDevices || [];
  const orgGrants = access.organizationGrants || [];
  const myRequests = access.myRequests || [];

  return <div className="iris-tenant-panel">
    <h3>{es ? "Datos sin organización" : "Data without organization"}</h3>
    {pending.length === 0
      ? <p className="iris-org-note">{es ? "No tienes dispositivos pendientes de asignar." : "You have no devices pending assignment."}</p>
      : <>
        <p className="iris-org-note">{es
          ? "Estos dispositivos existían antes del aislamiento por organización y no se pudieron asignar sin ambigüedad. Solo tú los ves. Reclamarlos los asigna a la organización activa de forma irreversible."
          : "These devices predate organization isolation and could not be assigned unambiguously. Only you see them. Claiming assigns them to the active organization irreversibly."}</p>
        <ul className="creator-findings">
          {pending.map(device => <li key={device.id}>
            <input type="checkbox" aria-label={device.name} checked={selected.includes(device.id)} disabled={!claims.canClaim || busy} onChange={event => setSelected(current => event.target.checked ? [...current, device.id] : current.filter(id => id !== device.id))} />
            <span>{device.name} · {device.platform}</span>
          </li>)}
        </ul>
        {claims.canClaim
          ? <button type="button" className="tenant-action" disabled={busy || selected.length === 0} onClick={() => {
            if (!window.confirm(es ? "La reclamación es irreversible. ¿Continuar?" : "Claiming is irreversible. Continue?")) return;
            void post("/api/iris-tenant-claims", { deviceIds: selected, confirm: true }, es ? "Dispositivos asignados a la organización." : "Devices assigned to the organization.").then(() => setSelected([]));
          }}>{es ? "Reclamar para esta organización" : "Claim for this organization"}</button>
          : <p className="iris-org-note"><Warning /> {es ? "Solo un OWNER o ADMIN puede reclamarlos." : "Only an OWNER or ADMIN can claim them."}</p>}
      </>}

    <h3>{es ? "Acceso excepcional de la plataforma" : "Platform exceptional access"}</h3>
    <p className="iris-org-note"><LockKey /> {es
      ? `Solo lectura, máximo ${access.maxHours || 4} horas, aprobado por el OWNER y registrado en la auditoría de la organización.`
      : `Read-only, at most ${access.maxHours || 4} hours, approved by the OWNER and recorded in the organization audit.`}</p>
    {orgGrants.length === 0
      ? <p className="iris-org-note">{es ? "Sin solicitudes sobre esta organización." : "No requests for this organization."}</p>
      : <ul className="creator-findings">
        {orgGrants.map(grant => <li key={grant.id}>
          <ShieldCheck />
          <span>{grant.platformActorEmail} · {grant.effectiveStatus}{grant.expiresAt ? ` · ${es ? "caduca" : "expires"} ${new Date(grant.expiresAt).toLocaleString(es ? "es-ES" : "en-US")}` : ""}<br />{grant.reason}{grant.ticket ? ` (${grant.ticket})` : ""}</span>
          {grant.status === "REQUESTED" && <>
            <button type="button" disabled={busy} onClick={() => void post("/api/iris-platform-access", { action: "approve", grantId: grant.id, hours: 1 }, es ? "Acceso aprobado por 1 hora." : "Access approved for 1 hour.")}>{es ? "Aprobar 1 h" : "Approve 1 h"}</button>
            <button type="button" disabled={busy} onClick={() => void post("/api/iris-platform-access", { action: "deny", grantId: grant.id }, es ? "Solicitud denegada." : "Request denied.")}>{es ? "Denegar" : "Deny"}</button>
          </>}
          {grant.effectiveStatus === "APPROVED" && <button type="button" disabled={busy} onClick={() => void post("/api/iris-platform-access", { action: "revoke", grantId: grant.id }, es ? "Acceso revocado." : "Access revoked.")}>{es ? "Revocar" : "Revoke"}</button>}
        </li>)}
      </ul>}

    {access.platformRole && <>
      <h3>{es ? "Solicitar acceso (rol de plataforma)" : "Request access (platform role)"}</h3>
      <div className="creator-compose">
        <input placeholder={es ? "ID de organización" : "Organization ID"} value={request.organizationId} onChange={event => setRequest({ ...request, organizationId: event.target.value })} />
        <input placeholder={es ? "Motivo (mínimo 20 caracteres)" : "Reason (at least 20 characters)"} value={request.reason} onChange={event => setRequest({ ...request, reason: event.target.value })} />
        <input placeholder={es ? "Incidente / ticket (opcional)" : "Incident / ticket (optional)"} value={request.ticket} onChange={event => setRequest({ ...request, ticket: event.target.value })} />
        <button type="button" disabled={busy || request.reason.trim().length < 20 || !request.organizationId} onClick={() => void post("/api/iris-platform-access", { action: "request", ...request }, es ? "Solicitud enviada al OWNER." : "Request sent to the OWNER.")}>{es ? "Solicitar" : "Request"}</button>
      </div>
      {myRequests.length > 0 && <ul className="creator-findings">
        {myRequests.map(grant => <li key={grant.id}><span>{grant.organizationId} · {grant.effectiveStatus}</span>
          {(grant.effectiveStatus === "APPROVED" || grant.status === "REQUESTED") && <button type="button" disabled={busy} onClick={() => void post("/api/iris-platform-access", { action: "revoke", grantId: grant.id }, es ? "Solicitud retirada." : "Request withdrawn.")}>{es ? "Retirar" : "Withdraw"}</button>}
        </li>)}
      </ul>}
    </>}
    {notice && <p className="iris-org-notice">{notice}</p>}
  </div>;
}
