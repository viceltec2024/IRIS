import vinext from "vinext";
import { defineConfig, loadEnv, type Plugin } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { sites } from "./build/sites-vite-plugin";

function irisHmrBehindProxy(): Plugin {
  return {
    name: "iris-hmr-behind-proxy",
    apply: "serve",
    transform(code, id) {
      if (!id.includes("vite/dist/client/client")) return;
      let next = code.replace(
        "const hmrPort = __HMR_PORT__;",
        `const pageUrl = new URL(import.meta.url);\nconst hmrPort = pageUrl.port || (pageUrl.protocol === "https:" ? "443" : "80");`,
      );
      next = next.replace(
        "else throw new Error(\"send was called before connect\");",
        "else return;",
      );
      next = next.replace(
        "else throw new Error(\"invoke was called before connect\");",
        "else return undefined;",
      );
      return next === code ? undefined : next;
    },
  };
}

/**
 * El servidor de desarrollo no entrega por HTTP los archivos generados del
 * servidor, los registros ni los volcados de compilación. server.fs.deny no
 * cubría /dist/server/index.js, que se servía con 200/500 y el bundle dentro.
 */
function irisDenyGeneratedFiles(): Plugin {
  const blocked = [
    /^\/dist\/server(\/|$)/,
    /^\/\.sites-runtime(\/|$)/,
    /^\/\.wrangler(\/|$)/,
    /\.log$/,
    /\.tsbuildinfo$/,
    /^\/\.dev-server\.pid$/,
  ];
  return {
    name: "iris-deny-generated-files",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        let pathname = (req.url || "/").split("?")[0];
        try { pathname = decodeURIComponent(pathname); } catch { /* keep raw */ }
        pathname = pathname.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/\.\//g, "/");
        if (pathname.startsWith("/@fs/")) pathname = pathname.slice(4);
        const rooted = pathname.startsWith("/workspace/iris-app/") ? pathname.slice("/workspace/iris-app".length) : pathname;
        if (blocked.some(rule => rule.test(rooted) || rule.test(pathname))) {
          res.statusCode = 403;
          res.setHeader("Content-Type", "text/plain");
          res.setHeader("Cache-Control", "no-store");
          res.end("Forbidden");
          return;
        }
        next();
      });
    },
  };
}

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSandbox = Boolean(process.env.CODEX_SANDBOX);
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

const localBindingConfig = {
  main: "./worker/index.ts",
  compatibility_flags: ["nodejs_compat"],
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: "site-creator-d1",
          database_id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
};

export default defineConfig(async ({ command, mode }) => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  const localEnv = loadEnv(mode, process.cwd(), "");
  const allowLocalAuth = command === "serve" && (localEnv.IRIS_DEV_SKIP_STEPUP === "1" || isCodexSandbox);
  const publicOrigin = localEnv.IRIS_PUBLIC_ORIGIN || process.env.IRIS_PUBLIC_ORIGIN || "";
  if (publicOrigin) process.env.IRIS_PUBLIC_ORIGIN = publicOrigin;
  const define: Record<string, string> = {};
  if (publicOrigin) define["process.env.IRIS_PUBLIC_ORIGIN"] = JSON.stringify(publicOrigin);
  if (allowLocalAuth) {
    define["process.env.IRIS_DEV_SKIP_STEPUP"] = JSON.stringify("1");
    define["process.env.IRIS_DEV_EMAIL"] = JSON.stringify(localEnv.IRIS_DEV_EMAIL || "owner@iris.local");
    define["process.env.IRIS_OWNER_EMAIL"] = JSON.stringify(localEnv.IRIS_OWNER_EMAIL || "owner@iris.local");
    define["process.env.IRIS_DEV_WALLET"] = JSON.stringify(localEnv.IRIS_DEV_WALLET || "0x49BeAEc30C7431235c3262a2B1C0C5d8b5a0d3E1");
  }

  const localVars: Record<string, string> = {};
  const openaiKey = localEnv.OPENAI_API_KEY || process.env.OPENAI_API_KEY || "";
  const grokKey = localEnv.XAI_API_KEY || process.env.XAI_API_KEY || "";
  const claudeKey = localEnv.ANTHROPIC_API_KEY || localEnv.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY || "";
  const claudeModel = localEnv.ANTHROPIC_MODEL || process.env.ANTHROPIC_MODEL || "";
  const elevenKey = localEnv.ELEVENLABS_API_KEY || process.env.ELEVENLABS_API_KEY || "";
  const elevenVoice = localEnv.ELEVENLABS_VOICE_ID || process.env.ELEVENLABS_VOICE_ID || "";
  const elevenModel = localEnv.ELEVENLABS_MODEL_ID || process.env.ELEVENLABS_MODEL_ID || "";
  const billingTest = localEnv.IRIS_BILLING_TEST || process.env.IRIS_BILLING_TEST || "";
  const billingLive = localEnv.IRIS_BILLING_LIVE || process.env.IRIS_BILLING_LIVE || "";
  const stripeSecret = localEnv.STRIPE_SECRET_KEY || process.env.STRIPE_SECRET_KEY || "";
  if (openaiKey) localVars.OPENAI_API_KEY = openaiKey;
  if (grokKey) localVars.XAI_API_KEY = grokKey;
  if (claudeKey) localVars.ANTHROPIC_API_KEY = claudeKey;
  if (claudeModel) localVars.ANTHROPIC_MODEL = claudeModel;
  if (elevenKey) localVars.ELEVENLABS_API_KEY = elevenKey;
  if (elevenVoice) localVars.ELEVENLABS_VOICE_ID = elevenVoice;
  if (elevenModel) localVars.ELEVENLABS_MODEL_ID = elevenModel;
  // Billing: only inject flags/keys into local worker vars. Live charging stays blocked in code.
  if (billingTest) localVars.IRIS_BILLING_TEST = billingTest;
  if (billingLive) localVars.IRIS_BILLING_LIVE = billingLive;
  if (stripeSecret) localVars.STRIPE_SECRET_KEY = stripeSecret;

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: {
      // Solo esta máquina. Escuchar en todas las interfaces permitía llegar al
      // panel desde la red local y, cambiando la cabecera Host a localhost,
      // entrar como propietario local. El agente del Mac usa por defecto la URL
      // de producción, así que no necesita la red local contra este servidor.
      host: "127.0.0.1",
      // Vite rechaza cabeceras Host ajenas (protección contra DNS rebinding),
      // también en los archivos que sirve directamente.
      allowedHosts: ["localhost", "127.0.0.1", "[::1]"],
      headers: {
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
      fs: {
        // Keep Vite defaults, and block the generated Wrangler config.
        // That file holds the local provider keys and was downloadable at /dist/server/wrangler.json.
        // También se ocultan registros, volcados de compilación y el bundle del servidor.
        deny: [
          ".env", ".env.*", "*.{crt,pem}", "**/.git/**",
          "dist/server/wrangler.json", "**/dist/server/wrangler.json", "**/.wrangler/**",
          "*.log", "**/*.log", "*.tsbuildinfo", ".dev-server.pid",
          "dist/server/**", ".sites-runtime/**",
        ],
      },
      hmr: {
        overlay: false,
      },
      ...(isCodexSandbox || isCodexSeatbeltSandbox
        ? { watch: { useFsEvents: false, usePolling: true } }
        : {}),
    },
    define,
    plugins: [
      irisHmrBehindProxy(),
      irisDenyGeneratedFiles(),
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        inspectorPort: false,
        config: {
          ...localBindingConfig,
          ...(Object.keys(localVars).length ? { vars: localVars } : {}),
        },
      }),
    ],
  };
});
