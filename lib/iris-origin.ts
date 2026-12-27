export const IRIS_PRODUCTION_ORIGIN = "https://iris-secure-access.taylor-667.chatgpt.site";

export function isLoopbackHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local");
}

export function isPrivateLanHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "");
  return /^(10|192\.168|172\.(1[6-9]|2\d|3[0-1]))\./.test(host);
}

export function irisReconnectOrigin(pageOrigin: string, publicOrigin = "") {
  const configured = publicOrigin.trim().replace(/\/$/, "");
  let configuredOrigin = "";
  if (configured) {
    try { configuredOrigin = new URL(configured).origin; } catch { /* ignore invalid override */ }
  }
  try {
    const page = new URL(pageOrigin);
    const loopback = isLoopbackHost(page.hostname);
    const lan = isPrivateLanHost(page.hostname);
    if (!loopback && !lan) return page.origin;
    if (configuredOrigin) return configuredOrigin;
    if (lan) return page.origin;
    return IRIS_PRODUCTION_ORIGIN;
  } catch {
    return configuredOrigin || IRIS_PRODUCTION_ORIGIN;
  }
}

export function passkeyRelyingParty(requestUrl: string) {
  const url = new URL(requestUrl);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const rpID = hostname === "::1" ? "localhost" : hostname;
  return { rpID, origin: url.origin, secureCookie: url.protocol === "https:" };
}

export function isPublicAgentPath(pathname: string) {
  return pathname === "/api/agent/check-in" || pathname.startsWith("/iris-agent-macos.sh");
}

/** Cabeceras de identidad que pone el proxy de ChatGPT Sites. */
export const IRIS_IDENTITY_HEADERS = [
  "oai-authenticated-user-email",
  "oai-authenticated-user-full-name",
  "oai-authenticated-user-full-name-encoding",
] as const;

/**
 * Hosts en los que se confía en las cabeceras de identidad. Por defecto solo
 * el host de producción de Sites; IRIS_TRUSTED_HOSTS (lista separada por
 * comas) lo sustituye, por ejemplo para un dominio propio detrás de Sites.
 */
export function trustedIdentityHosts(configured = ""): string[] {
  const hosts = configured.split(",").map(item => item.trim().toLowerCase()).filter(Boolean);
  return hosts.length ? hosts : [new URL(IRIS_PRODUCTION_ORIGIN).hostname];
}

export function identityHeadersTrusted(hostname: string, trustedHosts: string[], allowLoopback: boolean): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (trustedHosts.includes(host)) return true;
  return allowLoopback && isLoopbackHost(host);
}

/**
 * Quita las cabeceras de identidad si la petición no llega por un host de
 * confianza. Solo el proxy de Sites puede ponerlas; si el Worker se alcanza
 * por otra URL (p. ej. *.workers.dev), cualquiera podría enviarlas y entrar
 * como otro usuario, incluido ADMIN.
 */
export function withoutUntrustedIdentity(request: Request, trustedHosts: string[], allowLoopback: boolean): Request {
  const present = IRIS_IDENTITY_HEADERS.some(name => request.headers.has(name));
  if (!present) return request;
  if (identityHeadersTrusted(new URL(request.url).hostname, trustedHosts, allowLoopback)) return request;
  const headers = new Headers(request.headers);
  for (const name of IRIS_IDENTITY_HEADERS) headers.delete(name);
  return new Request(request, { headers });
}

/** Nombre de host de la petición, sin puerto y en minúsculas. */
export function requestHostname(request: Request): string {
  const raw = (request.headers.get("host") || new URL(request.url).host).split(",")[0].trim().toLowerCase();
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end > 0 ? raw.slice(1, end) : raw.slice(1);
  }
  const colon = raw.indexOf(":");
  return colon >= 0 ? raw.slice(0, colon) : raw;
}

function strictLoopback(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

/**
 * Con el acceso local de desarrollo activo, cualquier petición sin cookie
 * entra como el propietario. Por eso solo se acepta si llega por localhost /
 * 127.0.0.1 / ::1. Así se bloquea el acceso desde la red local (el servidor
 * escucha en todas las interfaces) y el DNS rebinding (un dominio ajeno que
 * resuelve a 127.0.0.1). El agente del Mac puede seguir usando la IP de la
 * red local, pero solo en sus rutas públicas firmadas.
 */
export function localDevHostBlocked(request: Request, localDevAuth: boolean): boolean {
  if (!localDevAuth) return false;
  const hostname = requestHostname(request);
  if (strictLoopback(hostname)) return false;
  if (isPublicAgentPath(new URL(request.url).pathname) && isPrivateLanHost(hostname)) return false;
  return true;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF para todas las rutas que cambian estado, no solo las que llaman a
 * sameOriginRequest. Bloquea si el navegador marca la petición como
 * cross-site, si Origin es "null" o si Origin no coincide con el host.
 * Sin Origin (clientes que no son navegador, como el agente firmado) se deja
 * pasar: esos clientes no llevan cookies del navegador.
 * Las rutas públicas del agente y MCP usan firma o token propio, no cookies.
 */
export function crossSiteMutationBlocked(request: Request): boolean {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return false;
  const pathname = new URL(request.url).pathname;
  if (isPublicAgentPath(pathname) || pathname === "/api/mcp") return false;
  const site = (request.headers.get("sec-fetch-site") || "").toLowerCase();
  if (site === "cross-site") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  if (origin === "null") return true;
  try {
    const incoming = new URL(origin);
    const url = new URL(request.url);
    if (incoming.origin === url.origin) return false;
    // Detrás de un proxy el esquema puede cambiar; el host debe coincidir.
    const host = (request.headers.get("host") || url.host).split(",")[0].trim().toLowerCase();
    return incoming.host.toLowerCase() !== host;
  } catch {
    return true;
  }
}

/**
 * Algunas rutas GET guardan estado (latidos del creador, propuestas de compra,
 * billetera local). El filtro CSRF solo mira POST/PUT/PATCH/DELETE, así que una
 * página externa podría provocar esas escrituras con un GET. Si el navegador
 * marca la petición como cross-site o same-site, o trae un Referer de otro
 * origen, la ruta responde igual pero no guarda nada. Sin esas cabeceras
 * (clientes que no son navegador) se mantiene el comportamiento anterior.
 */
export function crossSiteReadSideEffect(request: Request): boolean {
  const site = (request.headers.get("sec-fetch-site") || "").toLowerCase();
  if (site === "cross-site" || site === "same-site") return true;
  const referer = request.headers.get("referer");
  if (!referer) return false;
  try {
    const from = new URL(referer);
    const url = new URL(request.url);
    if (from.origin === url.origin) return false;
    const host = (request.headers.get("host") || url.host).split(",")[0].trim().toLowerCase();
    return from.host.toLowerCase() !== host;
  } catch {
    return true;
  }
}

/** Tamaño máximo del cuerpo de una petición a la API (la transcripción admite audio de hasta 2 MB). */
export const IRIS_MAX_API_BODY_BYTES = 4 * 1024 * 1024;

export function apiBodyTooLarge(request: Request, maxBytes = IRIS_MAX_API_BODY_BYTES): boolean {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  if (!new URL(request.url).pathname.startsWith("/api/")) return false;
  const declared = Number(request.headers.get("content-length") || "");
  return Number.isFinite(declared) && declared > maxBytes;
}
