/**
 * Attack detection and request metadata, shared by the middleware (edge) and
 * the API routes (Node). No Node-only imports here.
 *
 * Rules only: each rule names what it saw in plain words, so the admin
 * dashboard can explain why an IP was flagged.
 */

export type EventKind =
  | "probe"
  | "injection"
  | "xss"
  | "traversal"
  | "scanner"
  | "rate_limit"
  | "fake_claim"
  | "spoof"
  | "admin_login"
  | "bad_input"
  | "banned";

export interface Threat {
  kind: EventKind;
  severity: number;
  detail: string;
  /** Blocked with 403 instead of being served. */
  block: boolean;
}

/** Files and admin panels that only exist on other stacks: asking for them is a scan. */
const PROBES: [RegExp, string][] = [
  [/^\/\.env/i, "looked for the secret .env file"],
  [/^\/\.git(\/|$)/i, "looked for the source code (.git)"],
  [/^\/\.(aws|ssh|docker|npmrc|htaccess|htpasswd|vscode|idea)/i, "looked for hidden config files"],
  [/\/wp-(admin|login|content|includes|config)|\/xmlrpc\.php/i, "scanned for WordPress"],
  [/^\/(admin|administrator|adminpanel|admin-panel|admin_area|cpanel|controlpanel|backend|manager|moderator|webadmin|siteadmin|panel|login|signin|dashboard\/admin)(\/|$)/i, "looked for an admin panel"],
  [/phpmyadmin|\/pma(\/|$)|\/adminer/i, "looked for a database admin panel"],
  [/\.(php\d?|asp|aspx|jsp|cgi|env|ini|sql|bak|old|swp|log)$/i, "requested a server file type this site doesn't have"],
  [/\/cgi-bin\/|\/actuator|\/server-status|\/solr\/|\/jenkins|\/manager\/html/i, "scanned for known admin endpoints"],
  [/\/vendor\/|\/node_modules\//i, "looked for library folders"],
  [/^\/(config|credentials|secrets?|settings|database|db)\.(json|ya?ml|js|ts|xml)$/i, "looked for a config file"],
  [/^\/(package(-lock)?\.json|next\.config\.\w+|tsconfig\.json|\.next\/)/i, "looked for build files"],
  [/\.(zip|tar|gz|rar|7z)$/i, "looked for a backup archive"],
  [/\/\.DS_Store$/i, "looked for a folder listing"],
];

const INJECTION = /(\bunion[\s+]+(?:all[\s+]+)?select\b|information_schema|pg_sleep|sleep\s*\(\s*\d|benchmark\s*\(|waitfor\s+delay|'\s*or\s*'?\d'?\s*=\s*'?\d|"\s*or\s*"?\d"?\s*=|;\s*(drop|delete|insert|update)\s+|\bor\s+1\s*=\s*1\b|--\s*$|xp_cmdshell|load_file\s*\()/i;
const XSS = /(<\s*script|javascript\s*:|on(error|load|mouseover|focus)\s*=|<\s*(svg|img|iframe|body)[^>]*on\w+\s*=|document\.cookie|alert\s*\()/i;
const TRAVERSAL = /(\.\.[\\/]|\/etc\/(passwd|shadow|hosts)|c:\\|\\windows\\|\/proc\/self)/i;
const SCANNERS = /(sqlmap|nikto|nmap|masscan|zgrab|nuclei|wpscan|acunetix|dirbuster|gobuster|ffuf|feroxbuster|whatweb|netsparker|openvas|burp|havij|hydra|zap\/)/i;

function decode(s: string): string {
  let out = s;
  // Twice, to catch double-encoded payloads.
  for (let i = 0; i < 2; i++) {
    try {
      out = decodeURIComponent(out.replace(/\+/g, " "));
    } catch {
      break;
    }
  }
  return out;
}

/** Look at a request's path, query and user agent. Null when nothing looks wrong. */
export function inspectRequest(pathname: string, search: string, userAgent: string): Threat | null {
  const path = decode(pathname.slice(0, 2048));
  const query = decode(search.slice(0, 2048));
  const target = `${path}${query}`;

  // SQL comments were already blocked on their own. No nested parsing needed.
  if (target.includes("/*") || INJECTION.test(target)) return { kind: "injection", severity: 45, detail: "tried SQL injection in the URL", block: true };
  if (XSS.test(target)) return { kind: "xss", severity: 40, detail: "tried to inject a script (XSS) in the URL", block: true };
  if (TRAVERSAL.test(target)) return { kind: "traversal", severity: 40, detail: "tried to read server files (path traversal)", block: true };
  const scanner = SCANNERS.exec(userAgent.slice(0, 512));
  if (scanner) return { kind: "scanner", severity: 40, detail: `uses the hacking tool "${scanner[1]}"`, block: true };
  for (const [re, detail] of PROBES) {
    if (re.test(path)) return { kind: "probe", severity: 15, detail, block: false };
  }
  return null;
}

export function trustedPlatform() {
  return process.env.TRUSTED_PROXY_PLATFORM?.trim().toLowerCase() ||
    (process.env.VERCEL === "1" ? "vercel" : process.env.NETLIFY === "true" ? "netlify" : "");
}

export function canonicalIp(value?: string | null): string | null {
  const raw = value?.trim();
  if (!raw || raw.length > 45) return null;
  if (!raw.includes(":")) {
    const parts = raw.split(".");
    return parts.length === 4 && parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255) ? raw : null;
  }
  if (!/^[0-9a-f:.]+$/i.test(raw)) return null;
  try {
    const ip = new URL("http://[" + raw + "]/").hostname.slice(1, -1);
    const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(ip);
    if (!mapped) return ip;
    return mapped.slice(1).flatMap(part => [parseInt(part, 16) >> 8, parseInt(part, 16) & 255]).join(".");
  } catch { return null; }
}

export function clientIp(headers: Headers): string {
  const host = trustedPlatform();
  if (host === "netlify") {
    // Next 15 does not copy the adapter's request.ip onto NextRequest.
    // Netlify exposes the connection IP on the invocation context at the
    // edge, and via a platform header in its serverless functions.
    const runtime = globalThis as typeof globalThis & {
      Netlify?: { context?: { ip?: string } | null };
    };
    return canonicalIp(runtime.Netlify?.context?.ip)
      ?? canonicalIp(headers.get("x-nf-client-connection-ip"))
      ?? "unknown";
  }
  const raw = host === "vercel" ? headers.get("x-vercel-forwarded-for") ?? headers.get("x-real-ip")
    : host === "cloudflare" ? headers.get("cf-connecting-ip")
    : host === "forwarded" ? headers.get("x-forwarded-for")?.split(",").at(-1)
    : null;
  return canonicalIp(raw) ?? "unknown";
}

export interface Geo {
  countryCode: string | null;
  country: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
}

const NO_GEO: Geo = { countryCode: null, country: null, city: null, lat: null, lon: null };

function base64ToText(b64: string): string {
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

const clip = (s: unknown, n: number): string | null => (typeof s === "string" && s.trim() ? s.trim().slice(0, n) : null);
const coord = (n: unknown, max: number): number | null =>
  typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= max ? Math.round(n * 10) / 10 : null;

/**
 * Country and city from the host's geolocation header (Netlify: x-nf-geo,
 * base64 JSON). Coordinates are rounded to ~10 km: enough for a globe, not
 * enough to find anyone.
 */
export function geoFromHeaders(headers: Headers): Geo {
  const host = trustedPlatform();
  if (host === "vercel" || host === "cloudflare") {
    const code = headers.get(host === "vercel" ? "x-vercel-ip-country" : "cf-ipcountry");
    const countryCode = code && /^[a-z]{2}$/i.test(code) ? code.toUpperCase() : null;
    if (host === "cloudflare") return { ...NO_GEO, countryCode };
    const city = headers.get("x-vercel-ip-city");
    return {
      ...NO_GEO, countryCode, city: city ? clip(decode(city.slice(0, 300)), 80) : null,
      lat: coord(Number(headers.get("x-vercel-ip-latitude") || NaN), 90),
      lon: coord(Number(headers.get("x-vercel-ip-longitude") || NaN), 180),
    };
  }
  const raw = host === "netlify" && headers.get("x-nf-geo");
  if (raw && raw.length <= 4096) {
    try {
      const text = raw.trim().startsWith("{") ? raw : base64ToText(raw);
      const g = JSON.parse(text) as {
        city?: string;
        country?: { code?: string; name?: string };
        latitude?: number;
        longitude?: number;
      };
      const code = clip(g.country?.code, 2);
      return {
        countryCode: code ? code.toUpperCase() : null,
        country: clip(g.country?.name, 80),
        city: clip(g.city, 80),
        lat: coord(g.latitude, 90),
        lon: coord(g.longitude, 180),
      };
    } catch {
      /* fall through */
    }
  }
  return NO_GEO;
}

export interface SecurityEventInput {
  ip: string;
  kind: EventKind;
  severity: number;
  method: string;
  path: string;
  detail: string;
  userAgent: string;
  geo: Geo;
}

/** Arguments for the log_security_event database function. */
export const eventRpcArgs = (e: SecurityEventInput) => ({
  p_ip: e.ip.slice(0, 64),
  p_kind: e.kind,
  p_severity: Math.max(0, Math.min(100, Math.round(e.severity))),
  p_method: e.method.slice(0, 10),
  p_path: e.path.slice(0, 300),
  p_detail: e.detail.slice(0, 300),
  p_user_agent: e.userAgent.slice(0, 200),
  p_country_code: e.geo.countryCode,
  p_country: e.geo.country,
  p_city: e.geo.city,
});
