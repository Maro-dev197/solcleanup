/**
 * Server-side wallet and mint summaries for /check/[address] and its previews.
 *
 *  - Cached per address for 5 minutes, so repeat loads and link unfurls don't
 *    touch the RPC.
 *  - Rate limited per IP, counted only when a real scan runs (cache misses).
 *  - Time-boxed: very large wallets fall back to the in-browser scan rather
 *    than holding a serverless function open.
 *  - Nothing is stored beyond the 5-minute cache of the aggregate numbers.
 */
import { Connection, PublicKey } from "@solana/web3.js";
import { unstable_cache } from "next/cache";
import { headers } from "next/headers";
import { cache } from "react";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@/lib/config";
import { scanWallet } from "@/lib/scan";
import { summarize, type CheckSummary } from "@/lib/checkSummary";
import { inspectAddress } from "@/lib/discover/stranded";
import { fetchTokenMeta } from "@/lib/market";
import { mintSymbol, summarizeMint, type MintPreview } from "@/lib/mintPreview";
import { serverRpcUrl } from "./db";
import { LIMITS, rateLimit, type Limit } from "./rateLimit";

type Summary = { kind: "wallet"; summary: CheckSummary } | { kind: "mint"; mint: MintPreview };
export type CheckOutcome = ({ ok: true } & Summary) | { ok: false; reason: "limited" | "timeout" | "error" | "account" };

export const CHECK_REVALIDATE_SECONDS = 300;

class Timeout extends Error {}
class Limited extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Timeout("Scan took too long")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/** A Request carrying the caller's IP, for the shared rate limiter. */
async function callerRequest(): Promise<Request> {
  const h = await headers();
  const ip =
    h.get("x-nf-client-connection-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? "unknown";
  return new Request("https://check.internal/", { headers: { "x-forwarded-for": ip } });
}

const publicMainnet = "https://api.mainnet-beta.solana.com";

async function readCheck(owner: PublicKey, deadline: number): Promise<Summary | { skip: "account" }> {
  const address = owner.toBase58();
  const rpc = serverRpcUrl();
  const primary = new Connection(rpc, "confirmed");
  const probe = (connection: Connection) => connection.getAccountInfo(owner, { dataSlice: { offset: 0, length: 0 } });
  let connection = primary;
  const info = await probe(primary).catch((error: unknown) => {
    // Some providers restrict the configured endpoint to browser requests.
    // Only inspect the shared address on public mainnet. Never run a wallet
    // scan there on behalf of a failed private endpoint or retry rate limits.
    if (rpc === publicMainnet || !(error instanceof Error) || !/\b(401|403)\b/.test(error.message)) throw error;
    connection = new Connection(publicMainnet, { commitment: "confirmed", disableRetryOnRateLimit: true });
    return probe(connection);
  });
  if (info && [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].includes(info.owner.toBase58())) {
    const item = await inspectAddress(connection, owner);
    if (item?.kind !== "Mint") return { skip: "account" };
    // Allow an optional ticker lookup only if there's time left to render.
    const budget = Math.min(650, deadline - Date.now() - 150);
    const meta = mintSymbol(address) || budget <= 0 ? undefined : (await fetchTokenMeta([address], budget)).get(address);
    return { kind: "mint", mint: summarizeMint(item, meta?.verified ? meta.symbol : undefined) };
  }
  if (connection !== primary) throw new Error("Wallet scan unavailable");
  return { kind: "wallet", summary: summarize(await scanWallet(connection, owner, undefined, "scan")) };
}

async function checkAddress(address: string, limit: Limit, budgetMs: number): Promise<CheckOutcome> {
  let owner: PublicKey;
  try {
    owner = new PublicKey(address);
  } catch {
    return { ok: false, reason: "error" };
  }
  const req = await callerRequest();
  const cached = unstable_cache(
    async (): Promise<Summary | { skip: "timeout" | "account" }> => {
      if (await rateLimit(req, limit)) throw new Limited();
      try {
        return await withTimeout(readCheck(owner, Date.now() + budgetMs), budgetMs);
      } catch (e) {
        // Remember that this wallet is too large to scan here; the browser scans it instead.
        if (e instanceof Timeout) return { skip: "timeout" };
        throw e;
      }
    },
    ["check-summary-v4", owner.toBase58()],
    { revalidate: CHECK_REVALIDATE_SECONDS },
  );
  try {
    const r = await cached();
    return "skip" in r ? { ok: false, reason: r.skip } : { ok: true, ...r };
  } catch (e) {
    return { ok: false, reason: e instanceof Limited ? "limited" : e instanceof Timeout ? "timeout" : "error" };
  }
}

/** For the page and its metadata: deduplicated within one request. */
export const checkForPage = cache((address: string) => checkAddress(address, LIMITS.checkPage, 5_000));

/** For the preview image (fetched separately by link unfurlers). */
export const checkForImage = (address: string) => checkAddress(address, LIMITS.checkImage, 6_000);
