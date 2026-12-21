/**
 * Runs before every page and API request (not static files):
 *   1. Banned IPs get a 403.
 *   2. Requests that look like attacks (SQL injection, XSS, path traversal,
 *      hacking tools) get a 403 and are logged; scans for files this site
 *      doesn't have (/.env, /wp-admin…) are logged and 404 as usual.
 *   3. /check/<address>: a malformed address gets a real 404 status before
 *      the page starts streaming (once streaming starts, the status is fixed
 *      at 200). The page validates again with PublicKey.
 */
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { clientIp, geoFromHeaders, inspectRequest, trustedPlatform } from "@/lib/security/detect";
import { isBanned, logEventEdge } from "@/lib/security/edgeDb";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** True when `s` is base58 that decodes to exactly 32 bytes (a Solana public key). */
function isPublicKey(s: string): boolean {
  if (s.length < 32 || s.length > 44) return false;
  const bytes: number[] = [];
  for (const ch of s) {
    let carry = ALPHABET.indexOf(ch);
    if (carry < 0) return false;
    for (let i = 0; i < bytes.length; i++) {
      carry += (bytes[i] as number) * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let zeros = 0;
  while (s[zeros] === "1") zeros++;
  return bytes.length + zeros === 32;
}

const forbidden = () =>
  new NextResponse("Forbidden", { status: 403, headers: { "content-type": "text/plain", "cache-control": "no-store" } });

export async function middleware(req: NextRequest, event: NextFetchEvent) {
  const ip = clientIp(req.headers);
  const { pathname, search } = req.nextUrl;
  const userAgent = req.headers.get("user-agent") ?? "";

  if (ip !== "unknown") {
    if (await isBanned(ip)) return forbidden();
  } else {
    // A missing Netlify edge context must not take down the public site.
    // Server routes independently resolve the function IP for rate limits,
    // sharing the "unknown" bucket if it is unavailable there too.
    const platform = trustedPlatform();
    const admin = /^\/(?:api\/control|control-room)(?:\/|$)/.test(pathname);
    const readOnly = req.method === "GET" || req.method === "HEAD";
    if (platform && (platform !== "netlify" || admin || !readOnly)) return forbidden();
  }

  const threat = inspectRequest(pathname, search, userAgent);
  if (threat) {
    event.waitUntil(
      logEventEdge({
        ip,
        kind: threat.kind,
        severity: threat.severity,
        method: req.method,
        path: pathname,
        detail: threat.detail,
        userAgent,
        geo: geoFromHeaders(req.headers),
      }),
    );
    if (threat.block) return forbidden();
  }

  if (pathname.startsWith("/check/")) {
    const segment = pathname.split("/")[2] ?? "";
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      /* keep raw */
    }
    if (segment !== "" && !isPublicKey(decoded)) {
      return NextResponse.rewrite(new URL("/_not-found", req.url), { status: 404 });
    }
  }
  return NextResponse.next();
}

export const config = {
  // Everything except Next's own assets and plain static files.
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|css|js|map|txt|xml|webmanifest)$).*)"],
};
