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

class Limited extends Error {}

// Pass the original host headers to the same trusted parser used in middleware.
async function callerRequest(): Promise<Request> {
  return new Request("https://check.internal/", { headers: await headers() });
}

const publicMainnet = "https://api.mainnet-beta.solana.com";

async function readCheck(owner: PublicKey, deadline: number, signal: AbortSignal): Promise<Summary | { skip: "account" }> {
  const address = owner.toBase58();
  const rpc = serverRpcUrl();
  const connect = (url: string) => new Connection(url, {
    commitment: "confirmed", disableRetryOnRateLimit: true,
    fetch: (input, init) => fetch(input, { ...init, signal, cache: "no-store" }),
  });
  const primary = connect(rpc);
  const probe = (connection: Connection) => connection.getAccountInfo(owner, { dataSlice: { offset: 0, length: 0 } });
  let connection = primary;
  const info = await probe(primary).catch((error: unknown) => {
    // Some providers restrict the configured endpoint to browser requests.
    // Only inspect the shared address on public mainnet. Never run a wallet
    // scan there on behalf of a failed private endpoint or retry rate limits.
    if (rpc === publicMainnet || !(error instanceof Error) || !/\b(401|403)\b/.test(error.message)) throw error;
    connection = connect(publicMainnet);
    return probe(connection);
  });
  if (info && [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].includes(info.owner.toBase58())) {
    const item = await inspectAddress(connection, owner);
    if (item?.kind !== "Mint") return { skip: "account" };
    // Allow an optional ticker lookup only if there's time left to render.
    const budget = Math.min(650, deadline - Date.now() - 150);
    const meta = mintSymbol(address) || budget <= 0 ? undefined : (await fetchTokenMeta([address], budget, signal)).get(address);
    return { kind: "mint", mint: summarizeMint(item, meta?.verified ? meta.symbol : undefined) };
  }
  if (connection !== primary) throw new Error("Wallet scan unavailable");
  return { kind: "wallet", summary: summarize(await scanWallet(connection, owner, undefined, "scan", false, signal)) };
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
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), budgetMs);
      try {
        const result = await readCheck(owner, Date.now() + budgetMs, controller.signal);
        controller.signal.throwIfAborted();
        return result;
      } catch (e) {
        // Remember that this wallet is too large to scan here; the browser scans it instead.
        if (controller.signal.aborted) return { skip: "timeout" };
        throw e;
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    },
    ["check-summary-v5", owner.toBase58()],
    { revalidate: CHECK_REVALIDATE_SECONDS },
  );
  try {
    const r = await cached();
    return "skip" in r ? { ok: false, reason: r.skip } : { ok: true, ...r };
  } catch (e) {
    return { ok: false, reason: e instanceof Limited ? "limited" : "error" };
  }
}

/** For the page and its metadata: deduplicated within one request. */
export const checkForPage = cache((address: string) => checkAddress(address, LIMITS.checkPage, 5_000));

/** For the preview image (fetched separately by link unfurlers). */
export const checkForImage = (address: string) => checkAddress(address, LIMITS.checkImage, 6_000);
