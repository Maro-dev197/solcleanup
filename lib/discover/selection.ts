import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { WSOL_MINT } from "../config";
import { PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID } from "../pump";
import type { Stranded } from "../excess";
import type { ScannedAccount } from "../scan";
import type { Results, Source } from "./index";
import type { Balance } from "./balances";
import { earnings } from "./totals";

export type RewardRow = {
  kind: "reward";
  id: string;
  source: typeof earnings[number];
  items: Balance[];
};

export type RecoveryRow = { kind: "stranded"; id: string; item: Stranded["items"][number] };
export type TableRow = ScannedAccount | RewardRow | RecoveryRow;
export const rowKey = (row: TableRow) => "id" in row ? row.id : row.address;

export function recoveryRows(data?: Stranded): RecoveryRow[] {
  return data?.items.map(item => ({ kind: "stranded", id: "stranded:" + item.address, item })) ?? [];
}

// Only the two actions on the same account conflict. The other sources stay selected.
export function toggleSelection(selected: Set<string>, id: string) {
  const next = new Set(selected);
  if (!next.delete(id)) {
    next.delete(id.startsWith("stranded:") ? id.slice("stranded:".length) : "stranded:" + id);
    next.add(id);
  }
  return next;
}

// Bulk SOL recovery must never opt a wallet into burning a token or NFT.
export const bulkEligible = (row: TableRow) => row.kind === "reward" ||
  (row.kind === "stranded" ? !row.item.inRent : row.closable && !row.burn && row.status === "empty");

// Empty and Burn tab counts omit manual-only closes and NFT burns.
export function hasTableActions(accounts: ScannedAccount[], claims: RewardRow[]) {
  return claims.length > 0 || accounts.some(a => a.closable);
}

// One checkbox per atomic claim, even when the instruction pays several assets.
export function groups(id: Source, items: Balance[]) {
  const grouped = new Map<string, Balance[]>();
  items.forEach((item, index) => {
    const key = item.harvestId ?? (id === "fees" ? item.account! : String(index));
    grouped.set(key, [...(grouped.get(key) ?? []), item]);
  });
  return [...grouped.values()];
}

export function rewardRows(results: Results): RewardRow[] {
  return earnings.flatMap((source) => {
    const result = results[source];
    if (!result || result.unavailable) return [];
    return groups(source, result.items).filter((group) => !group.some((i) => i.feeUnavailable)).map((items, index): RewardRow => ({
      kind: "reward", source, id: `claim:${source}:${items[0]?.harvestId ?? index}`, items,
    }));
  });
}

function pairsWithCashback(a: ScannedAccount, rows: RewardRow[]) {
  if (a.kind !== "pump" || a.programId !== PUMP_PROGRAM_ID || !a.pump?.cashbackLamports) return false;
  const pump = rows.filter((r) => r.source === "pump");
  const item = pump[0]?.items[0];
  return pump.length === 1 && pump[0]?.items.length === 1 && !item?.mint && !item?.incentive &&
    item?.account === a.address && item.lamports === BigInt(a.pump.cashbackLamports);
}

export function defaultSelection(accounts: ScannedAccount[], rows: RewardRow[], recoveries: RecoveryRow[] = []) {
  return new Set([
    ...accounts.filter((a) => !a.burn && !a.frozen && (a.pump?.cashbackLamports ? pairsWithCashback(a, rows) : a.closable && a.status === "empty")).map((a) => a.address),
    ...rows.map((r) => r.id),
    ...recoveries.filter(bulkEligible).map(r => r.id),
  ]);
}

// A payout can turn an empty account into a funded one. Don't promise its
// rent or offer to burn/swap it as part of the same selection.
export function protectDestinations(owner: PublicKey, accounts: ScannedAccount[], rows: RewardRow[], results: Results = {}) {
  const mints = new Set(rows.flatMap((r) => r.items.map((i) => i.mint)));
  // A position stays valuable even with zero pending fees or an unchecked reward.
  const positions = new Set([
    ...Object.values(results).flatMap(r => [...(r.positionMints ?? []), ...r.items.map(i => i.positionMint)]),
    ...rows.flatMap(r => r.items.map(i => i.positionMint)),
  ]);
  const unverified = results.fees?.unavailable || results.raydium?.unavailable || results.damm?.unavailable;
  const programs = new Set<string | null>(rows.map((r) => r.source === "pump" ? PUMP_PROGRAM_ID :
    r.source === "swap" ? PUMP_AMM_PROGRAM_ID : null));
  return accounts.map((a): ScannedAccount => {
    if ((a.kind === "token" || a.kind === "nft") && a.amountRaw !== "0" &&
        (positions.has(a.mint) || (unverified && a.decimals === 0 && a.amountRaw === "1"))) {
      return { ...a, status: "protected", closable: false, burn: false, swapCandidate: false,
        reasons: [positions.has(a.mint) ? "DeFi position" : "Could not rule out a DeFi position"] };
    }
    if (a.pump?.cashbackLamports) {
      return pairsWithCashback(a, rows)
        ? { ...a, symbol: "Pump.fun account rent", status: "empty", closable: true, reasons: [] }
        : { ...a, status: "protected", closable: false, reasons: ["Select Pump.fun cashback to recover this rent"] };
    }
    if (!a.closable) return a;
    const needed = a.kind === "pump" ? programs.has(a.programId) :
      a.kind === "token" && mints.has(a.mint) &&
      getAssociatedTokenAddressSync(new PublicKey(a.mint), owner, true, new PublicKey(a.programId)).toBase58() === a.address;
    return needed ? { ...a, status: "protected", closable: false, reasons: ["Needed for selected rewards"] } : a;
  });
}

export function rewardUsd(items: Balance[], prices: Map<string, number>) {
  let total = 0;
  for (const item of items) {
    const price = prices.get(item.mint ?? WSOL_MINT);
    const raw = item.lamports ?? item.raw;
    const decimals = item.mint ? item.decimals : 9;
    if (!price || raw === undefined || decimals === undefined) return null;
    total += Number(raw) / 10 ** decimals * price;
  }
  return Number.isFinite(total) ? total : null;
}
