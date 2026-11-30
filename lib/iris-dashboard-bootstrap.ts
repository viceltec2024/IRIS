import { and, desc, inArray } from "drizzle-orm";
import { headers } from "next/headers";
import { getDb } from "../db";
import { devices, trustedApplications } from "../db/schema";
import { deviceView } from "./iris-device-view";
import { irisReconnectOrigin } from "./iris-origin";
import { deviceScope, trustedScope } from "./iris-platform-access";
import { onlyVisible, type TenantContext } from "./iris-tenant-scope";

/** E1: dispositivos de la organización activa (sin atajo por ADMIN global). */
export async function dashboardDeviceBootstrap(tenant: TenantContext) {
  const headerList = await headers();
  const host = (headerList.get("x-forwarded-host") || headerList.get("host") || "").split(",")[0].trim();
  const proto = (headerList.get("x-forwarded-proto") || (host.includes("localhost") || host.startsWith("127.") || host.startsWith("[::1]") ? "http" : "https")).split(",")[0].trim();
  const pageOrigin = host ? `${proto}://${host}` : "http://127.0.0.1";
  const db = getDb();
  const deviceRows = onlyVisible(await db.select().from(devices).where(deviceScope(tenant)).orderBy(desc(devices.createdAt)), tenant, row => row.ownerEmail);
  const deviceIds = deviceRows.map(device => device.id);
  const trustedRows = deviceIds.length ? await db.select().from(trustedApplications).where(and(inArray(trustedApplications.deviceId, deviceIds), trustedScope(tenant, deviceIds))) : [];
  return {
    devices: deviceRows.map(device => deviceView(device, trustedRows.filter(row => row.deviceId === device.id).map(row => row.appName))),
    agentOrigin: irisReconnectOrigin(pageOrigin, process.env.IRIS_PUBLIC_ORIGIN || ""),
  };
}
