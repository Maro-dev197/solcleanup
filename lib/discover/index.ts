import type { Connection, PublicKey } from "@solana/web3.js";
import { scanWallet, type ScanResult } from "../scan";
import { type Result, units } from "./balances";
import { orcaBalances } from "./orca";
import { pumpBalances } from "./pump";
import { stakeBalances } from "./stake";
import { creatorBalances, creatorSources, type CreatorSource } from "./creators";
import { positions, positionSources, type PositionSource } from "./positions";
import { quoteHarvests } from "./collect";
import { checkRewardDestinations } from "./rewardFees";

export type Source = CreatorSource | PositionSource | "pump" | "swap" | "fees" | "lp" | "stake" | "rent";
export type Results = Partial<Record<Source, Result>>;

async function bounded<T>(task: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Read timed out")), 25_000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function scanRewards(connection: Connection, owner: PublicKey, publish: (source: Source, result: Result) => void, scan?: Promise<ScanResult>) {
  const wallet = scan ?? scanWallet(connection, owner, undefined, "scan");
  const orca = wallet.then(({ accounts }) => orcaBalances(connection, accounts
    .filter((t) => (t.kind === "nft" || t.kind === "token") && t.decimals === 0 && t.amountRaw === "1").map((t) => t.mint)));
  // The rent scan already verified the PDA, its reserve, and the absence
  // of other pending rewards. Use one snapshot for both sides of this pair.
  const pump = wallet.then(({ accounts }): Result | Promise<Result> => {
    const paired = accounts.find((a) => a.kind === "pump" && a.pump?.cashbackLamports);
    if (!paired?.pump?.cashbackLamports) return pumpBalances(connection, owner, false);
    const lamports = BigInt(paired.pump.cashbackLamports);
    return { items: [{ label: "Cashback", account: paired.address, lamports, amount: units(lamports, 9) + " SOL" }] };
  });
  const rent = wallet.then(({ accounts }) => rentResult(accounts));
  const check = async (source: Source, work: Promise<Result>) => {
    const result = await bounded(work.then((r) => checkRewardDestinations(connection, r)))
      .catch(() => ({ items: [], unavailable: true }));
    publish(source, result);
  };
  const creators = creatorBalances(connection, owner);
  await Promise.all([
    ...creatorSources.map((id) => check(id, creators.then((results) => results[id]))),
    ...positionSources.map((id) => check(id, wallet.then(async ({ accounts }) =>
      quoteHarvests(connection, owner, await positions(connection, owner, id, accounts))))),
    check("pump", pump),
    check("swap", pumpBalances(connection, owner, true)),
    check("fees", orca.then((r) => r.fees)),
    check("lp", orca.then((r) => r.lp)),
    check("stake", stakeBalances(connection, owner)),
    check("rent", rent),
  ]);
}

export function refundable(accounts: ScanResult["accounts"]) {
  return accounts.filter((a) => (a.kind === "token" || (a.kind === "pump" && a.pump && !a.reasons.length)) && !a.frozen && a.status === "empty" && a.closable && !a.burn && a.amountRaw === "0");
}

export function rentResult(accounts: ScanResult["accounts"]): Result {
  const empty = refundable(accounts);
  const count = empty.length;
  const lamports = empty.reduce((total, a) => total + BigInt(a.lamports), 0n);
  const incomplete = accounts.some((a) => a.reasons.includes("Mint could not be verified"));
  return {
    items: count ? [{ label: count === 1 ? "1 empty account" : `${count} empty accounts`, lamports, amount: units(lamports, 9) + " SOL" }] : [],
    warning: incomplete ? "Some token mints couldn’t be verified and were excluded." : undefined,
  };
}
