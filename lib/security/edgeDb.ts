/**
 * Minimal Supabase access for the middleware (edge runtime): plain fetch to
 * the database functions, using the server's secret key. Never imported by
 * client code. Every call fails soft: a database problem never blocks a
 * visitor and never breaks a page.
 */
import { canonicalIp, eventRpcArgs, type SecurityEventInput } from "./detect";

const url = () => process.env.SUPABASE_URL;
const key = () => process.env.SUPABASE_SECRET_KEY;

async function rpc(name: string, args: Record<string, unknown>, timeoutMs: number): Promise<Response | null> {
  const base = url()?.replace(/\/+$/, "");
  const secret = key();
  if (!base || !secret) return null;
  try {
    return await fetch(`${base}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: secret, authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
      cache: "no-store",
    });
  } catch {
    return null;
  }
}

const recent = new Map<string, number>();
let windowEnd = 0;
let writes = 0;

export async function logEventEdge(e: SecurityEventInput): Promise<void> {
  const now = Date.now();
  const id = e.ip + "|" + e.kind;
  if (now >= windowEnd) { windowEnd = now + 60_000; writes = 0; }
  if (writes >= 300 || (recent.get(id) ?? 0) > now) return;
  writes++;
  recent.delete(id);
  if (recent.size >= 1024) recent.delete(recent.keys().next().value!);
  recent.set(id, now + 60_000);
  await rpc("log_security_event", eventRpcArgs(e), 3000);
}

/* Banned IPs, cached per edge instance for a minute. */
let bans: Set<string> = new Set();
let nextRefresh = 0;
let loading: Promise<void> | null = null;
const BANS_TTL_MS = 60_000;

async function loadBans(): Promise<void> {
  const res = await rpc("active_bans", {}, 800);
  if (res?.ok) {
    const rows = (await res.json().catch(() => null)) as unknown;
    if (Array.isArray(rows)) {
      const ips = rows.map(r => typeof r === "string" ? r : r?.active_bans)
        .map(ip => typeof ip === "string" ? canonicalIp(ip) : null);
      if (ips.every((ip): ip is string => ip !== null)) {
        bans = new Set(ips);
        nextRefresh = Date.now() + BANS_TTL_MS;
        return;
      }
    }
  }
  // Keep the last good snapshot during outages.
  nextRefresh = Date.now() + 5_000;
}

/** Successful snapshots last a minute. Failed reads retry after five seconds. */
export async function isBanned(ip: string): Promise<boolean> {
  if (Date.now() >= nextRefresh) {
    loading ??= loadBans().finally(() => {
      loading = null;
    });
    await loading;
  }
  return bans.has(ip);
}
