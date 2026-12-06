/**
 * GET /api/control/claims?range=24h|7d|30d
 * Reads any new fee-wallet transactions from the chain (a few seconds at most,
 * `pending` says if more are waiting), then returns the saved claim stats and
 * every referrer with their rate.
 */
import { adminJson, requireAdmin } from "@/lib/server/adminAuth";
import { rangeFrom } from "@/lib/server/adminData";
import { syncClaims, type SyncResult } from "@/lib/server/claimSync";
import { db } from "@/lib/server/db";

export const dynamic = "force-dynamic";
export const maxDuration = 26;

/** Stay inside the host's 10-second function limit. */
const SYNC_BUDGET_MS = 6000;

export async function GET(req: Request) {
  const auth = requireAdmin(req);
  if ("response" in auth) return auth.response;
  const client = db();
  if (!client) return adminJson({ error: "Database not configured" }, 503);
  const { range, since } = rangeFrom(req);

  const sync: SyncResult = await syncClaims(SYNC_BUDGET_MS).catch((e: unknown) => {
    const msg = String(e instanceof Error ? e.message : e);
    const refused = /403|401|forbidden|unauthorized/i.test(msg);
    return {
      added: 0,
      pending: 0,
      error: refused
        ? "The Solana RPC refused the key in RPC_URL, so new claims can't be read. Put your Helius server key (no domain lock) in RPC_URL."
        : "Couldn't read new claims from the chain right now. Showing what's saved.",
    };
  });

  const [stats, referrers] = await Promise.all([
    client.rpc("admin_claims", { p_since: since, p_bucket: range === "24h" ? "hour" : "day" }),
    client.rpc("admin_top_referrers", { p_limit: 1000 }),
  ]);
  if (stats.error) return adminJson({ error: "Couldn't read claim stats" }, 500);
  return adminJson({ ...(stats.data as object), referrers: referrers.data ?? [], sync, range });
}
