# Remediation Reference

## Remediation Reference (Next.js Headers + Path Denial Middleware)

`next.config.ts` `headers()` attaches response headers only—it does **not** block access to sensitive paths. Pair `next.config.ts` with `proxy.ts` (Next.js 16+; named `middleware.ts` with `export function middleware` on 15.x and earlier, migrate with `npx @next/codemod@canary middleware-to-proxy .`), or with upstream Nginx/Cloudflare rules, to deny access to hidden repository metadata and lockfiles while preserving intentional public discovery endpoints:

```typescript
// 1) next.config.ts — baseline perimeter response headers & source map hardening
import type { NextConfig } from "next";

// Add "; includeSubDomains" only after confirming every subdomain supports HTTPS.
// Add "; preload" only as an explicit decision per https://hstspreload.org/ requirements.
const HSTS_POLICY =
  process.env.HSTS_ENABLE_PRELOAD === "true"
    ? "max-age=63072000; includeSubDomains; preload"
    : process.env.HSTS_INCLUDE_SUBDOMAINS === "true"
      ? "max-age=31536000; includeSubDomains"
      : "max-age=31536000";

const securityHeaders = [
  { key: "Strict-Transport-Security", value: HSTS_POLICY },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // App Router pages: Next.js sets its own Vary (RSC, Next-Router-State-Tree, ...) after these
  // headers, so on App Router page responses this value is replaced, not merged. A Vary set in
  // proxy.ts is replaced the same way. If those pages vary by Origin, add it at the CDN or reverse
  // proxy in front of Next.js. Route Handlers keep this value and append their own Response Vary.
  { key: "Vary", value: "Accept-Encoding, Origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
```

```typescript
// 2) proxy.ts (middleware.ts on Next.js <=15) — deny dotfiles, git metadata, registry configs, node_modules, and lockfiles while preserving public /.well-known endpoints
import { NextResponse, type NextRequest } from "next/server";

const PUBLIC_WELL_KNOWN_PATHS = new Set([
  "/.well-known/security.txt",
  "/.well-known/agent-card.json",
]);

const BLOCKED_PATH_PREFIXES = [
  "/.git",
  "/.npmrc",
  "/.yarnrc.yml",
  "/node_modules",
  "/package.json",
  "/package-lock.json",
  "/pnpm-lock.yaml",
  "/yarn.lock",
];

export function proxy(request: NextRequest) {
  // Match on a decoded form: the raw pathname keeps %2e, %2F and repeated slashes,
  // so "/%2egit/HEAD" or "//.git/HEAD" would otherwise slip past the prefix checks.
  let pathname: string;
  try {
    pathname = decodeURIComponent(request.nextUrl.pathname);
  } catch {
    return new NextResponse(null, { status: 400 }); // malformed percent-encoding
  }
  // Reject what decoding can smuggle in, before matching, for Next.js and any server behind it:
  // - backslashes and control characters (NUL, tab);
  // - anything still percent-encoded after one decode: double or deeper encoding such as
  //   "%252e", "%25252e" (a server that decodes again would see "." or "/").
  //   Known cost: a route whose decoded value holds a literal "%" plus two hex digits ("/coupon/50%25AB") also gets 400.
  if (/[\\\x00-\x1f\x7f]/.test(pathname) || /%[0-9a-f]{2}/i.test(pathname)) {
    return new NextResponse(null, { status: 400 });
  }
  // Match on two readings of ";" and ":", so "/package.json;x" and "/;x/.git/HEAD" are caught while
  // "/wiki/Category:Physics" or "/users/urn:uuid:1" still route:
  // - cut: each segment cut at ";" or ":" (Tomcat/Jetty drop ";x" path parameters, NTFS reads
  //   "file::$DATA" as "file"). A cut can empty a whole segment ("/;x/.git/HEAD" -> "//.git/HEAD"),
  //   so repeated slashes are collapsed after the cut;
  // - split: ";" and ":" read as "/" ("/;.git/HEAD" -> "/.git/HEAD").
  const lower = pathname.toLowerCase();
  const cut = lower
    .split("/")
    .map((s) => s.replace(/[;:].*$/, ""))
    .join("/")
    .replace(/\/{2,}/g, "/");
  const split = lower.replace(/[;:]/g, "/").replace(/\/{2,}/g, "/");
  // Pieces ending in "." or whitespace: ".." decoded from "..%2f" (never resolved by the URL
  // parser), "..;" and Windows-stripped forms ("/package.json.", "/package.json%09").
  // Also NTFS 8.3 short names: at most 8 characters before the dot, ending in "~" and a number.
  // NTFS gives every long name one, dotfiles included ("/GIT~1/HEAD" is "/.git/HEAD",
  // "/PACKAG~1.JSO" is "/package-lock.json", "/ENV~1" is "/.env").
  // Known cost: a segment of that shape ("/v~2", "/draft~1.pdf") also gets 400; "/users/~alice" routes.
  const shortName = /^(?=[^.]{2,8}(\.|$))[^.]*~\d+(\.|$)/;
  if (split.split("/").some((s) => /[.\s]$/.test(s) || shortName.test(s))) {
    return new NextResponse(null, { status: 400 });
  }
  const blocked = (p: string) =>
    (p.startsWith("/.") && !PUBLIC_WELL_KNOWN_PATHS.has(p)) ||
    BLOCKED_PATH_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
  if (blocked(cut) || blocked(split)) {
    return new NextResponse(null, { status: 404 });
  }
  return NextResponse.next();
}
```
