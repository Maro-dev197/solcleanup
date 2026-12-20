import type { ScannedAccount } from "./scan";
import { FEE_BPS, GROUP_SWAP_MIN_USD, SWAP_BPS, SWAP_MIN_USD, WSOL_MINT } from "./config";

export const swapRule = `Swap one balance worth at least $${SWAP_MIN_USD}, or two or more worth at least $${GROUP_SWAP_MIN_USD} each.`;
export const swapFeeFor = (lamports: bigint) => lamports * BigInt(SWAP_BPS) / 10_000n;
// Round each reviewed payout down in its original asset's smallest units.
export const rewardFeeFor = (gross: bigint) => gross * BigInt(FEE_BPS) / 10_000n;

// A pre-quote estimate only. The signing screen uses validated Jupiter minimums.
export function estimatedSwapProceeds(swaps: ScannedAccount[], solUsd?: number | null) {
  if (!solUsd || !Number.isFinite(solUsd) || solUsd <= 0) return null;
  let total = 0n;
  for (const a of swaps) {
    const lamports = Math.floor((a.valueUsd ?? 0) * 1e9 / solUsd);
    if (!Number.isSafeInteger(lamports) || lamports <= 0) return null;
    const gross = BigInt(lamports);
    total += gross - swapFeeFor(gross);
  }
  return Number.isSafeInteger(Number(total)) ? Number(total) : null;
}

// The burn boundary is independent of route support. A missing quote must never
// turn a valuable balance into a burn. NFT destruction has its own review.
export function mustPreserve(a: ScannedAccount) {
  return a.kind === "token" && a.amountRaw !== "0" && (a.valueUsd ?? 0) >= GROUP_SWAP_MIN_USD;
}

export function eligible(a: ScannedAccount) {
  return mustPreserve(a) && Number.isFinite(a.valueUsd) && a.closable && !a.frozen && !a.harvest &&
    a.mint !== WSOL_MINT && a.decimals > 0 && a.swapCandidate === true &&
    /^\d+$/.test(a.amountRaw) && BigInt(a.amountRaw) > 0n;
}

// Count only eligible, selected balances. Empty accounts and rewards cannot
// qualify a lone small balance, and a missing route never enables a burn.
export function needsSwapPartner(rows: ScannedAccount[]) {
  return rows.length === 1 && rows[0]!.valueUsd! < SWAP_MIN_USD;
}

export function splitCleanup(accounts: ScannedAccount[]) {
  const swaps: ScannedAccount[] = [];
  const closes: ScannedAccount[] = [];
  const skipped: ScannedAccount[] = [];
  for (const a of accounts) {
    if (eligible(a)) swaps.push(a);
    else if (mustPreserve(a) || !a.closable) skipped.push(a);
    else closes.push(a);
  }
  if (needsSwapPartner(swaps)) skipped.push(swaps.pop()!);
  return { swaps, closes, skipped };
}
