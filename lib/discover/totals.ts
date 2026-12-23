import type { Results } from "./index";
import { rewardFeeFor } from "../cleanup";
import { units, rewardSymbol, type Balance } from "./balances";

export const earnings = ["pump", "swap", "fees", "lp", "raydium", "farm", "damm", "dlmm", "kamino", "pumpCreator", "swapCreator", "launchLab"] as const;

// Keep the original scan balances for protocol rechecks. Only display and price
// the net copies when estimating what the wallet will receive.
export function splitReward(item: Balance) {
  const gross = item.lamports ?? item.raw;
  if (gross === undefined) throw new Error("Missing reward amount");
  const portion = (amount: bigint): Balance => {
    const result = item.mint ? { ...item, raw: amount } : { ...item, lamports: amount };
    return { ...result, amount: balanceAmounts([result])[0]! };
  };
  const fee = rewardFeeFor(gross);
  return { fee: portion(fee), net: portion(gross - fee) };
}

export function netRewards(items: Balance[]) {
  return items.flatMap((item) => (item.lamports ?? item.raw) === undefined ? [] : [splitReward(item).net]);
}

export function incompleteRewards(results: Results) {
  return earnings.filter((source) => {
    const r = results[source];
    return !r || r.warning || r.unavailable || r.items.some((i) => (i.lamports ?? i.raw) === undefined);
  });
}

// Sum exact base units by mint. Stake principal and refundable deposits aren't earnings.
export function rewardTotals(results: Results) {
  const partial = incompleteRewards(results).length > 0;
  const amounts = balanceAmounts(earnings.flatMap((id) => results[id]?.items ?? []));
  return { amounts, partial };
}

export function balanceAmounts(items: Balance[]) {
  const totals = new Map<string, { raw: bigint; decimals?: number }>();
  for (const item of items) {
    const mint = item.mint ?? "SOL";
    const raw = item.lamports ?? item.raw;
    if (raw === undefined) continue;
    const previous = totals.get(mint);
    totals.set(mint, { raw: (previous?.raw ?? 0n) + raw, decimals: mint === "SOL" ? 9 : item.decimals ?? previous?.decimals });
  }
  return Array.from(totals, ([mint, { raw, decimals }]) => {
    const asset = mint === "SOL" ? "SOL" : rewardSymbol(mint);
    return decimals === undefined ? `${raw} base units of ${asset}` : `${units(raw, decimals)} ${asset}`;
  });
}
