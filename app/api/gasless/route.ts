import { sponsorKey, submitGasless } from "@/lib/server/gasless";
import { historyConnection } from "@/lib/server/historyRpc";
import { rateLimit } from "@/lib/server/rateLimit";
import { GaslessError } from "@/lib/gasless";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (value: object, status = 200) => Response.json(value, {
  status, headers: { "Cache-Control": "no-store", "Netlify-CDN-Cache-Control": "no-store" },
});

export async function POST(req: Request) {
  const origin = process.env.NODE_ENV === "production"
    ? process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") : new URL(req.url).origin;
  if (!origin || req.headers.get("origin") !== origin ||
      req.headers.get("content-type")?.split(";")[0] !== "application/json") return json({ error: "Invalid request." }, 403);
  const sponsor = sponsorKey();
  if (!sponsor) return json({ error: "Gasless cleanup is unavailable right now." }, 503);
  const limited = await rateLimit(req, { name: "gasless", max: 8, windowSec: 60 });
  if (limited) return json({ error: "Too many requests. Try again in a minute." }, 429);
  if (!req.body) return json({ error: "Missing cleanup details." }, 400);
  try {
    const reader = req.body.getReader();
    const bytes = Buffer.alloc(4096);
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > bytes.length) {
        await reader.cancel();
        return json({ error: "Invalid request size." }, 413);
      }
      bytes.set(value, length);
      length += value.length;
    }
    const body = JSON.parse(bytes.toString("utf8", 0, length));
    return json(await submitGasless(historyConnection(true, AbortSignal.timeout(12_000)), sponsor, body));
  } catch (err) {
    return json({ error: err instanceof GaslessError ? err.message : "Could not verify this cleanup. Rescan and try again." }, 422);
  }
}

// Public configuration only. Disabled or mismatched keys cannot prompt a wallet.
export function GET() {
  return json({ sponsor: sponsorKey()?.publicKey.toBase58() ?? null });
}
