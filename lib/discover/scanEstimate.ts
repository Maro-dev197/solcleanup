import { PublicKey } from "@solana/web3.js";
import { summarize } from "../checkSummary";
import { WSOL_MINT } from "../config";
import { excessTotals } from "../excess";
import { fetchPrices } from "../market";
import { computeTotals, type ScanResult } from "../scan";
import type { Results } from "./index";
import { protectDestinations, rewardRows, rewardUsd } from "./selection";
import { balanceAmounts, netRewards, rewardTotals } from "./totals";
import type { Balance } from "./balances";

export type ScanEstimate = Awaited<ReturnType<typeof scanEstimate>>;

/** Value the recoveries together while preserving their actual payout currencies. */
export async function scanEstimate(scan: ScanResult, results: Results, loadPrices = fetchPrices) {
  const rows = rewardRows(results);
  const rewards = netRewards(rows.flatMap((row) => row.items));
  // The app keeps reward destinations open. Their excess can still be withdrawn.
  const accounts = protectDestinations(new PublicKey(scan.owner), scan.accounts, rows, results);
  const totals = computeTotals(accounts);
  const empty = new Set(accounts.filter((a) => a.status === "empty").map((a) => a.address));
  const stranded = scan.stranded && {
    partial: scan.stranded.partial,
    items: scan.stranded.items.map((item) => ({ ...item, inRent: empty.has(item.address) })),
  };
  const additionalNet = stranded ? excessTotals(stranded).additionalNet : 0n;
  const stake = results.stake?.unavailable ? [] : results.stake?.items ?? [];
  const stakeLamports = stake.reduce((sum, item) => sum + (item.lamports ?? 0n), 0n);
  let lamports = BigInt(totals.netLamports) + additionalNet + stakeLamports;
  const tokens: Balance[] = [];
  for (const item of rewards) {
    if (item.lamports !== undefined) lamports += item.lamports;
    else if (item.mint === WSOL_MINT && item.raw !== undefined && item.decimals === 9) lamports += item.raw;
    else tokens.push(item);
  }

  const prices = new Map<string, number>();
  const needed = new Set([WSOL_MINT, ...tokens.flatMap((t) => t.mint ? [t.mint] : [])]);
  for (const account of accounts) {
    if (needed.has(account.mint) && account.priceUsd && account.priceUsd > 0) prices.set(account.mint, account.priceUsd);
  }
  if (scan.solPriceUsd && scan.solPriceUsd > 0) prices.set(WSOL_MINT, scan.solPriceUsd);
  const missing = [...needed].filter((mint) => !prices.has(mint));
  if (missing.length) {
    const quotes = await loadPrices(missing, 3500).catch(() => new Map<string, number>());
    for (const [mint, price] of quotes) if (price > 0 && Number.isFinite(price)) prices.set(mint, price);
  }
  const solPriceUsd = prices.get(WSOL_MINT) ?? null;
  const excluded: Balance[] = [];
  let tokenUsd = 0;
  for (const item of tokens) {
    const usd = item.mint ? rewardUsd([item], prices) : null;
    if (usd === null || !solPriceUsd) excluded.push(item);
    else tokenUsd += usd;
  }
  const native = Number(lamports) / 1e9;
  const { partial } = rewardTotals(results);
  return {
    summary: summarize({ ...scan, totals, solPriceUsd }),
    stranded,
    stakeLamports,
    solValue: native + (solPriceUsd ? tokenUsd / solPriceUsd : 0),
    usdValue: solPriceUsd ? native * solPriceUsd + tokenUsd : null,
    tokenEquivalent: tokenUsd > 0 || rewards.some((r) => r.mint === WSOL_MINT),
    excluded: balanceAmounts(excluded),
    partial: partial || !!stranded?.partial || !!results.rent?.warning || !!results.stake?.unavailable ||
      !!results.stake?.warning || stake.some((s) => s.lamports === undefined) || excluded.length > 0,
  };
}
