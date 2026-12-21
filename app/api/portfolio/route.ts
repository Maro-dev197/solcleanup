/**
 * A wallet's SolCleanup history, with an optional fast preview from the existing claim index.
 *   GET ?wallet=<addr>  →  { claims: PortfolioClaim[] }
 *
 * Start with the wallet's indexed receipts and check newer fee signatures.
 * When the index isn't usable, intersect the two public signature lists.
 */
import { NextResponse } from "next/server";
import {
  type ConfirmedSignatureInfo,
  type Connection,
  PublicKey,
} from "@solana/web3.js";
import { db } from "@/lib/server/db";
import { portfolioConnection } from "@/lib/server/historyRpc";
import { LIMITS, rateLimit } from "@/lib/server/rateLimit";
import { FEE_WALLET } from "@/lib/config";
import { additionalActivity, readClaim, type PortfolioClaim } from "@/lib/portfolio";
export type { PortfolioClaim } from "@/lib/portfolio";

export const dynamic = "force-dynamic";
const PAGE = 1000;
const MAX_PAGES = 5;
const MAX_RECEIPTS = 100;
const RETRY_MS = 30_000;
const HISTORY_TIMEOUT_MS = 10000;
const WALLET_CACHE_MS = 60_000;
const FEE_REFRESH_MS = 15_000;

/* ---------- fee wallet index (all SolCleanup claims), refreshed incrementally ---------- */

const feeIndex = { sigs: new Set<string>(), newest: null as string | null, oldestTime: Number.POSITIVE_INFINITY, at: 0 };

// Resume capped backfills without committing the newest signature too early.
let backfill: { before: string; newest: string | null } | undefined;
let refreshing: Promise<void> | undefined;

async function refreshFeeIndex(c: Connection) {
  if (Date.now() - feeIndex.at < FEE_REFRESH_MS && (feeIndex.newest || backfill)) return;
  refreshing ??= readFeePages(c).finally(() => { refreshing = undefined; });
  return refreshing;
}

async function readFeePages(c: Connection) {
  const fee = new PublicKey(FEE_WALLET);
  // Keep the previous cursor until every page succeeds. Advancing on page
  // one would permanently skip the rest of the history after an RPC failure.
  const until = feeIndex.newest ?? undefined;
  let newest = backfill?.newest ?? feeIndex.newest;
  let before = backfill?.before;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page: ConfirmedSignatureInfo[] = await c.getSignaturesForAddress(fee, { limit: PAGE, before, until }, "confirmed");
    if (page.length === 0) break;
    for (const s of page) {
      feeIndex.sigs.add(s.signature);
      if (s.blockTime) feeIndex.oldestTime = Math.min(feeIndex.oldestTime, s.blockTime);
    }
    if (before === undefined) newest = page[0]?.signature ?? newest;
    if (page.length < PAGE) break;
    if (page.at(-1)!.signature === before) throw new Error("Repeated fee cursor");
    before = page.at(-1)!.signature;
    if (i + 1 === MAX_PAGES) {
      backfill = { before, newest };
      feeIndex.at = Date.now();
      return;
    }
  }
  backfill = undefined;
  feeIndex.newest = newest;
  feeIndex.at = Date.now();
}

type Result = { claims: PortfolioClaim[]; partial?: boolean };
const walletCache = new Map<string, { at: number; result: Result }>();
const pending = new Map<string, Promise<Result>>();

// Only the public transaction facts for this wallet. The admin index's
// account count includes other operations and it doesn't record burns.
async function snapshot(key: string, signal?: AbortSignal): Promise<PortfolioClaim[] | null> {
  const client = db();
  if (!client) return null;
  const claims: PortfolioClaim[] = [];
  // Quick preview reads the first page. The refresh continues through the
  // full index, including wallets with more than 1,000 claims.
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await client.from("fee_wallet_txs")
      .select("signature,block_time,net_lamports")
      .eq("wallet", key).eq("is_claim", true)
      .order("block_time", { ascending: false }).order("signature")
      .range(offset, offset + PAGE - 1)
      .abortSignal(signal ?? AbortSignal.timeout(1600));
    if (error || !data) return null;
    for (const row of data) claims.push({
      signature: row.signature, time: Math.floor(Date.parse(row.block_time) / 1000),
      receivedLamports: row.net_lamports, closed: null, burned: null,
    });
    if (!signal || data.length < PAGE) return claims;
  }
}

// Read the sync cursor first so claims indexed during this request also
// appear in the on-chain delta. The admin index has a narrower definition
// of a claim, so recheck unclassified signatures as well.
async function indexedPlan(key: string, c: Connection, signal: AbortSignal) {
  const client = db();
  if (!client) return null;
  const head = await client.from("fee_wallet_txs").select("signature")
    .order("slot", { ascending: false }).limit(1).abortSignal(signal).maybeSingle();
  if (!head.data) return null;
  const limit = 25;
  const [saved, other, recent] = await Promise.all([
    snapshot(key, signal),
    client.from("fee_wallet_txs").select("signature").eq("is_claim", false).limit(limit).abortSignal(signal),
    c.getSignaturesForAddress(new PublicKey(FEE_WALLET), { until: head.data.signature, limit }, "confirmed"),
  ]);
  if (!saved || !other.data || other.data.length >= limit || recent.length >= limit) return null;
  const signatures = new Set<string>([
    ...recent.filter(item => !item.err).map(item => item.signature),
    ...other.data.map(item => item.signature),
    ...saved.map(item => item.signature),
  ]);
  // Unclassified treasury entries usually belong to unrelated payers.
  // Intersect first instead of consuming the transaction quota on them.
  let partial = false;
  if (signatures.size > saved.length) {
    const candidates = new Set(signatures);
    for (const row of saved) candidates.delete(row.signature);
    let before: string | undefined;
    const wallet = new PublicKey(key);
    for (let i = 0; candidates.size; i++) {
      if (i >= MAX_PAGES) { partial = true; break; }
      const page = await c.getSignaturesForAddress(wallet, { limit: PAGE, before }, "confirmed");
      for (const row of page) if (!row.err) candidates.delete(row.signature);
      if (page.length < PAGE) break;
      if (before === page.at(-1)!.signature) throw new Error("Duplicate cursor");
      before = page.at(-1)!.signature;
    }
    for (const sig of candidates) signatures.delete(sig);
  }
  return { signatures, saved, partial };
}

// No database or the index is behind. Intersect the public signature lists.
async function chainPlan(wallet: PublicKey, c: Connection) {
  await refreshFeeIndex(c);
  const signatures = new Set<string>();
  let before: string | undefined;
  let partial = !!backfill;
  for (let i = 0; feeIndex.sigs.size; i++) {
    if (i >= MAX_PAGES) { partial = true; break; }
    const page = await c.getSignaturesForAddress(wallet, { limit: PAGE, before }, "confirmed");
    for (const s of page) if (!s.err && feeIndex.sigs.has(s.signature)) signatures.add(s.signature);
    const last = page.at(-1);
    if (page.length < PAGE || !last || (last.blockTime != null && Number.isFinite(feeIndex.oldestTime) && last.blockTime < feeIndex.oldestTime)) break;
    if (last.signature === before) throw new Error("Repeated history page");
    before = last.signature;
  }
  return { signatures, saved: [], partial };
}

async function readHistory(wallet: PublicKey, previous: PortfolioClaim[], signal: AbortSignal): Promise<Result> {
  const key = wallet.toBase58();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(HISTORY_TIMEOUT_MS)]);
  let publicFallback = false;
  const c = portfolioConnection(deadline, () => { publicFallback = true; });
  const indexed = await indexedPlan(key, c, deadline).catch(() => null);
  // A stale treasury cursor can force a full signature scan. Keep the
  // wallet's indexed receipts in that case too, even on a cold instance.
  const [plan, saved] = indexed ? [indexed, indexed.saved] as const : await Promise.all([
    chainPlan(wallet, c),
    snapshot(key, deadline).catch(() => null),
  ]);
  const known = new Map<string, PortfolioClaim>();
  for (const claim of saved ?? []) if (plan.partial || plan.signatures.has(claim.signature)) known.set(claim.signature, claim);
  for (const claim of previous) if ((plan.partial || plan.signatures.has(claim.signature)) && !known.has(claim.signature))
    known.set(claim.signature, claim);
  // Only discover new claims here. The details endpoint already reads the
  // indexed transactions progressively on both private and public RPCs.
  const missing = [...plan.signatures].filter(sig => !known.has(sig));
  const options = { maxSupportedTransactionVersion: 0, commitment: "confirmed" } as const;
  let partial = plan.partial || missing.length > MAX_RECEIPTS;
  if (partial) missing.splice(MAX_RECEIPTS);
  let batchSize = publicFallback ? 4 : 10;
  for (let i = 0; i < missing.length;) {
    if (deadline.aborted) { partial = true; break; }
    const group = missing.slice(i, i + batchSize);
    try {
      const txs = group.length === 1
        ? [await c.getParsedTransaction(group[0]!, options)]
        : await c.getParsedTransactions(group, options);
      // A provider can return batch results out of order.
      const bySignature = new Map(txs.map(tx => [tx?.transaction.signatures[0], tx]));
      for (const sig of group) {
        const tx = bySignature.get(sig);
        if (!tx) { partial = true; continue; }
        const claim = readClaim(key, sig, tx);
        if (claim) known.set(sig, claim);
      }
      i += group.length;
    } catch (error) {
      // Some providers only support single transaction requests.
      if (group.length > 1 && !deadline.aborted && !/429|rate limit|too many requests/i.test(String(error))) {
        batchSize = 1;
        continue;
      }
      partial = true;
      break;
    }
  }
  const claims = [...known.values()].sort((a, b) => b.time - a.time);
  if (partial && !claims.length) throw new Error("Incomplete history");
  return partial ? { claims, partial } : { claims };
}

// Keep verified public receipts across development route recompiles.
const store = globalThis as typeof globalThis & { portfolioReceipts?: Map<string, PortfolioClaim> };
const receipts = store.portfolioReceipts ??= new Map<string, PortfolioClaim>();
const signaturePattern = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

function withReceipts(wallet: string, result: Result & { refresh?: boolean }) {
  const claims = result.claims.map(row => {
    const cached = receipts.get(wallet + ":" + row.signature);
    return cached?.receivedLamports === row.receivedLamports ? cached : row;
  });
  return NextResponse.json({ ...result, claims });
}

async function details(wallet: string, params: URLSearchParams, signal: AbortSignal) {
  const signatures = [...new Set(params.getAll("sig"))];
  if (!signatures.length || signatures.length > 4 || signatures.some(s => !signaturePattern.test(s)))
    return NextResponse.json({ error: "Invalid receipt batch" }, { status: 400 });
  const id = (sig: string) => wallet + ":" + sig;
  const missing = signatures.filter(sig => !receipts.has(id(sig)));
  let publicRpc = false;
  let throttled = false;
  if (missing.length) {
    const rpc = portfolioConnection(signal, () => { publicRpc = true; });
    const options = { commitment: "confirmed", maxSupportedTransactionVersion: 0 } as const;
    // A single batch error discards the successful replies in web3.js.
    // Cache each successful receipt and retry just the rate-limited ones.
    const txs = await Promise.all(missing.map(async signature => {
      try {
        const tx = await rpc.getParsedTransaction(signature, options);
        if (!tx) throttled = true;
        return tx;
      } catch {
        throttled = true;
        return null;
      }
    }));
    for (const tx of txs) {
      const sig = tx?.transaction.signatures[0];
      if (!sig || !missing.includes(sig)) continue;
      // The UI requests only indexed or locally confirmed signatures. Never
      // add a caller-provided signature to the shared claim index.
      const claim = readClaim(wallet, sig, tx, true);
      if (!claim) continue;
      if (receipts.size >= 5000) receipts.delete(receipts.keys().next().value!);
      receipts.set(id(sig), claim);
    }
  }
  const claims = signatures.flatMap(sig => receipts.get(id(sig)) ?? []);
  return NextResponse.json({ claims, publicRpc, throttled, partial: claims.length !== signatures.length });
}

// Keep wallet-specific replies, including errors and rate limits, off shared caches.
export async function GET(req: Request) {
  const response = await getPortfolio(req);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Netlify-CDN-Cache-Control", "no-store");
  response.headers.set("Netlify-Vary", "query");
  return response;
}

const retries = new Map<string, number>();
function cooldown(key: string) {
  if (retries.size >= 512) retries.delete(retries.keys().next().value!);
  retries.set(key, Date.now() + RETRY_MS);
}

async function getPortfolio(req: Request) {
  const params = new URL(req.url).searchParams;
  const view = params.get("view");
  const limited = await rateLimit(req, view === "details" ? LIMITS.receipts : LIMITS.portfolio);
  if (limited) return limited;
  let wallet: PublicKey;
  try {
    wallet = new PublicKey(params.get("wallet") ?? "");
  } catch {
    return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  }
  const key = wallet.toBase58();
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(view === "rewards" ? 10000 : 11000)]);
  try {
    if (view === "details") return await details(key, params, signal);
    if (view === "wallet") {
      const before = params.get("before") ?? undefined;
      if (before !== undefined && !signaturePattern.test(before))
        return NextResponse.json({ error: "Invalid cursor" }, { status: 400 });
      const page = await portfolioConnection(signal).getSignaturesForAddress(wallet, { before, limit: PAGE }, "confirmed");
      return NextResponse.json({
        transactions: page.map(({ signature, blockTime, err, slot }) => ({
          signature, time: blockTime ?? null, failed: !!err, slot,
        })),
        next: page.length === PAGE ? page.at(-1)!.signature : null,
      });
    }
    if (view === "rewards") {
      if ((retries.get("reward:" + key) ?? 0) > Date.now())
        return NextResponse.json({ claims: [], partial: true });
      const claims: PortfolioClaim[] = [];
      const complete = await additionalActivity(portfolioConnection(signal), key, signal, batch => claims.push(...batch));
      if (!complete) cooldown("reward:" + key);
      return NextResponse.json(complete ? { claims } : { claims, partial: true });
    }
  } catch (error) {
    if (view === "rewards" && !req.signal.aborted) cooldown("reward:" + key);
    if (/429|rate limit|too many requests/i.test(String(error))) {
      return NextResponse.json({ error: "Busy history provider" }, { status: 429, headers: { "Retry-After": "11" } });
    }
    return NextResponse.json({ error: "History temporarily unavailable" }, { status: 502 });
  }
  const hit = walletCache.get(key);
  if ((retries.get(key) ?? 0) > Date.now()) return NextResponse.json({ error: "History temporarily unavailable" }, { status: 502 });
  if (hit && Date.now() - hit.at < (hit.result.partial ? RETRY_MS : WALLET_CACHE_MS)) return withReceipts(key, hit.result);

  // An empty or unavailable index is never evidence of an empty wallet.
  if (params.get("view") === "quick") {
    const claims = hit?.result.claims.length ? hit.result.claims : await snapshot(key).catch(() => []);
    if (claims?.length) return withReceipts(key, { claims, refresh: true });
  }
  try {
    let request = pending.get(key);
    if (!request) {
      request = readHistory(wallet, hit?.result.claims ?? [], signal).then(result => {
        if (walletCache.size >= 256) walletCache.delete(walletCache.keys().next().value!);
        walletCache.set(key, { at: Date.now(), result });
        return result;
      }).finally(() => pending.delete(key));
      pending.set(key, request);
    }
    return withReceipts(key, await request);
  } catch {
    const claims = hit?.result.claims.length ? hit.result.claims : await snapshot(key).catch(() => null);
    if (claims?.length) {
      const result = { claims, partial: true };
      if (walletCache.size >= 256) walletCache.delete(walletCache.keys().next().value!);
      walletCache.set(key, { at: Date.now(), result });
      return withReceipts(key, result);
    }
    if (!req.signal.aborted) cooldown(key);
    return NextResponse.json({ error: "Couldn't read this wallet's history right now" }, { status: 502 });
  }
}
