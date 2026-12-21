import { adminJson, requireAdmin } from "@/lib/server/adminAuth";
import { db } from "@/lib/server/db";
import { canonicalIp, clientIp } from "@/lib/security/detect";

export const dynamic = "force-dynamic";

/** POST { action: "ban", ip, reason?, hours? } | { action: "unban", ip } */
export async function POST(req: Request) {
  const auth = requireAdmin(req);
  if ("response" in auth) return auth.response;
  const client = db();
  if (!client) return adminJson({ error: "Database not configured" }, 503);
  const body = (await req.json().catch(() => null)) as { action?: unknown; ip?: unknown; reason?: unknown; hours?: unknown } | null;
  const ip = typeof body?.ip === "string" ? canonicalIp(body.ip) : null;
  if (!ip) return adminJson({ error: "That isn't an IP address" }, 400);

  if (body?.action === "unban") {
    const { error } = await client.from("banned_ips").delete().eq("ip", ip);
    return error ? adminJson({ error: "Couldn't unban" }, 500) : adminJson({ ok: true });
  }
  if (body?.action !== "ban") return adminJson({ error: "Unknown action" }, 400);
  if (ip === clientIp(req.headers)) return adminJson({ error: "That's your own IP. Banning it would lock you out" }, 400);
  const hours = typeof body.hours === "number" && body.hours > 0 && body.hours <= 24 * 365 ? body.hours : null;
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 200) : null;
  const { error } = await client.from("banned_ips").upsert({
    ip,
    reason,
    created_at: new Date().toISOString(),
    expires_at: hours ? new Date(Date.now() + hours * 3600e3).toISOString() : null,
  });
  return error ? adminJson({ error: "Couldn't ban" }, 500) : adminJson({ ok: true, note: "Takes effect within a minute everywhere." });
}
