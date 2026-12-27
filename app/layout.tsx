import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "IRIS Enterprise — Secure Access",
  description: "Identity-aware secure access for IRIS Enterprise AI.",
  other: {
    "codex-preview": "development",
  },
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

// El Worker pone la CSP con el nonce de esta petición en las cabeceras de la
// petición. React no añade ese nonce a un <script> propio, así que se lee aquí.
async function requestScriptNonce(): Promise<string | undefined> {
  const csp = (await headers()).get("content-security-policy") || "";
  const match = csp.match(/'nonce-([A-Za-z0-9+/=_-]+)'/);
  return match ? match[1] : undefined;
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const nonce = await requestScriptNonce();
  return (
    <html lang="es">
      <body className="antialiased">
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: `(function(){function hide(){document.querySelectorAll("vite-error-overlay").forEach(function(n){n.remove();});}window.addEventListener("unhandledrejection",function(e){var m=String(e.reason&&e.reason.message||e.reason||"");if(m.indexOf("send was called before connect")!==-1){e.preventDefault();hide();}});hide();})();` }} />
        {children}
      </body>
    </html>
  );
}
