/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { apiBodyTooLarge, crossSiteMutationBlocked, isPublicAgentPath, localDevHostBlocked, trustedIdentityHosts, withoutUntrustedIdentity } from "../lib/iris-origin";
import { enforceRateLimit } from "../lib/rate-limit";

interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  IRIS_TRUSTED_HOSTS?: string;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  /**
   * Optional cron hook. Durable agent ticks are primarily drained request-scoped
   * via Creator GET / process_ticks. A Sites cron can call that path later without
   * auto-applying repo changes.
   */
  async scheduled(event: { cron?: string; scheduledTime?: number }, env: Env, ctx: ExecutionContext) {
    // Intentionally no self-modify / no repo apply. Request-scoped drains remain the source of truth.
    void event;
    void env;
    void ctx;
    return;
  },

  async fetch(incoming: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Las cabeceras de identidad de Sites solo cuentan si la petición llega
    // por un host de confianza (ver withoutUntrustedIdentity).
    const request = withoutUntrustedIdentity(
      incoming,
      trustedIdentityHosts(String(env.IRIS_TRUSTED_HOSTS || process.env.IRIS_TRUSTED_HOSTS || "")),
      // En desarrollo tampoco se confía en las cabeceras de identidad solo
      // porque el host sea loopback: el acceso local usa su propia identidad.
      false,
    );
    const url = new URL(request.url);

    // Acceso local de desarrollo: solo desde esta máquina (ver localDevHostBlocked).
    const localDevAuth = process.env.NODE_ENV !== "production" && String(process.env.IRIS_DEV_SKIP_STEPUP || "") === "1";
    if (localDevHostBlocked(request, localDevAuth)) {
      return withSecurityHeaders(new Response("Forbidden", { status: 403, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } }), url.pathname);
    }
    // CSRF central para POST/PUT/PATCH/DELETE (ver crossSiteMutationBlocked).
    if (crossSiteMutationBlocked(request)) {
      return withSecurityHeaders(Response.json({ error: "Origen no permitido." }, { status: 403, headers: { "Cache-Control": "no-store" } }), url.pathname);
    }
    // Tamaño máximo del cuerpo en las rutas de API.
    if (apiBodyTooLarge(request)) {
      return withSecurityHeaders(Response.json({ error: "Solicitud demasiado grande." }, { status: 413, headers: { "Cache-Control": "no-store" } }), url.pathname);
    }
    // Límite común de escrituras por ruta. Las rutas con su propio límite siguen aplicándolo.
    if (await mutationRateLimited(request, url.pathname)) {
      return withSecurityHeaders(Response.json({ error: "Demasiadas solicitudes." }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } }), url.pathname);
    }

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
    }

    if (request.method === "OPTIONS" && isPublicAgentPath(url.pathname)) {
      return new Response(null, { status: 204, headers: agentCorsHeaders() });
    }

    // Nonce por petición. Vinext lee el nonce de la CSP de la PETICIÓN y lo
    // pone en los scripts que genera. Se sobrescribe cualquier CSP que venga
    // del cliente para que el nonce sea siempre el nuestro.
    const nonce = createCspNonce();
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("Content-Security-Policy", contentSecurityPolicy(nonce));
    const response = await handler.fetch(new Request(request, { headers: requestHeaders }), env, ctx);
    return withSecurityHeaders(response, url.pathname, nonce);
  },
};

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Límite común: 240 escrituras por minuto y ruta. Las rutas públicas del agente
 * y MCP ya tienen su propio límite. Si la base de datos no responde, no se
 * bloquea la petición: las comprobaciones de sesión siguen aplicándose.
 */
async function mutationRateLimited(request: Request, pathname: string): Promise<boolean> {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) return false;
  if (!pathname.startsWith("/api/")) return false;
  if (isPublicAgentPath(pathname) || pathname === "/api/mcp") return false;
  try {
    return !(await enforceRateLimit(`mutation:${pathname}`, 240, 60 * 1000));
  } catch {
    return false;
  }
}

function createCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

// script-src ya no lleva 'unsafe-inline': cada respuesta HTML recibe un nonce
// nuevo y Vinext y el layout lo ponen en sus scripts inline. Las respuestas
// tempranas (403, 413, 429) no llevan nonce porque no incluyen scripts.
// jsdelivr + wasm-unsafe-eval siguen solo para el respaldo de Whisper en el navegador.
const SCRIPT_SRC_BASE = "script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net";
function contentSecurityPolicy(nonce: string): string {
  const nonceSource = nonce ? ` 'nonce-${nonce}'` : "";
  return [
      "default-src 'self'",
      SCRIPT_SRC_BASE.replace("script-src 'self'", "script-src 'self'" + nonceSource),
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob:",
      "media-src 'self' blob: data:",
      "connect-src 'self' ws: wss: https://cdn.jsdelivr.net https://huggingface.co https://*.huggingface.co https://*.hf.co https://mainnet.base.org",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; ");
}

function withSecurityHeaders(response: Response, pathname: string, nonce = ""): Response {
    const headers = new Headers(response.headers);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    headers.set("X-Frame-Options", "DENY");
    headers.set("Permissions-Policy", "camera=(), geolocation=(), payment=()");
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("X-Permitted-Cross-Domain-Policies", "none");
    // Las respuestas no deben poder incrustarse desde otro origen.
    // Las rutas públicas del agente conservan su CORS propio.
    if (!isPublicAgentPath(pathname)) headers.set("Cross-Origin-Resource-Policy", "same-origin");
    headers.set("Content-Security-Policy", contentSecurityPolicy(nonce));
    if (isPublicAgentPath(pathname)) {
      for (const [key, value] of Object.entries(agentCorsHeaders())) headers.set(key, value);
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function agentCorsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Iris-Timestamp, X-Iris-Nonce, X-Iris-Signature",
    "Cache-Control": "no-store",
  };
}

export default worker;
