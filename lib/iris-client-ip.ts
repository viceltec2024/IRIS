/** IP y país que ya trae la petición. No consulta servicios externos. */

const IP_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+$/i;

export function clientIp(request: Request): string | null {
  const cf = request.headers.get("cf-connecting-ip")?.trim() || "";
  if (IP_RE.test(cf)) return cf;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "";
  if (IP_RE.test(forwarded)) return forwarded;
  return null;
}

export function clientCountry(request: Request): string | null {
  const code = (request.headers.get("cf-ipcountry") || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return null;
  return code;
}

export function requestOriginMeta(request: Request) {
  return { ip: clientIp(request), country: clientCountry(request) };
}
