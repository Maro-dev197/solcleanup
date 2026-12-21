import { type Connection, PublicKey } from "@solana/web3.js";
import { buildInstructions, makeBatches, planClose, preflightCheck } from "../close";
import { shortAddress } from "../format";
import { reportReferredClaims, resolveReferrer, storedReferralCode } from "../referral";
import type { ScanResult, ScannedAccount } from "../scan";
import { protectDestinations, type RewardRow } from "./selection";
import { refundable, type Source } from "./index";
import type { Balance } from "./balances";
import { harvest, pumpClaim, withdrawStake } from "./claims";
import { creatorClaim } from "./creators";
import { positions } from "./positions";
import { reviewHarvest } from "./collect";
import { applyRewardFees } from "./rewardFees";
import { splitReward } from "./totals";
import { type Action, requireCheck, ReviewError, sol } from "./transaction";

export interface Job {
  label: string;
  swap?: ScannedAccount;
  accounts?: ScannedAccount[];
  nativeCashback?: boolean;
  includesCashback?: boolean;
  build: () => Promise<Action>;
  confirmed?: (signature: string) => void;
}

export function rewardJobs(connection: Connection, owner: PublicKey, source: Source, items: Balance[], scan?: ScanResult): Job[] {
  const item = items[0];
  requireCheck(item && (!scan || scan.owner === owner.toBase58()));
  if (source === "rent") {
    requireCheck(scan);
    return rentJobs(connection, owner, refundable(scan.accounts).filter((a) => !a.pump?.cashbackLamports));
  }
  const buildClaim = async () => {
    if (source === "pump" || source === "swap") return pumpClaim(connection, owner, source === "swap", item);
    if (source === "pumpCreator" || source === "swapCreator" || source === "launchLab")
      return creatorClaim(connection, owner, source, item);
    if (source === "raydium" || source === "farm" || source === "damm" || source === "dlmm" || source === "kamino") {
      requireCheck(scan && item.harvestId && item.account);
      const fresh = await positions(connection, owner, source, scan.accounts, item.account);
      return reviewHarvest(fresh, items);
    }
    if (source === "stake") return withdrawStake(connection, owner, item);
    const position = scan?.accounts.find((a) => a.amountRaw === "1" && a.decimals === 0 &&
      (a.kind === "token" || a.kind === "nft") && a.mint === item.positionMint);
    requireCheck(position);
    const action = await harvest(connection, owner, item, new PublicKey(position.address));
    for (const extra of items.slice(1)) action.details.push([extra.label, extra.amount]);
    return action;
  };
  return [{
    label: item.label,
    nativeCashback: source === "pump" && !!item.lamports && !item.mint,
    build: async () => {
      const action = await buildClaim();
      return source === "stake" ? action : applyRewardFees(connection, owner, action, items);
    },
  }];
}

function rentJobs(connection: Connection, owner: PublicKey, accounts: ScannedAccount[]): Job[] {
  const code = storedReferralCode();
  // Allow room for a referrer key and transfer before the code is resolved.
  return makeBatches(accounts, owner, undefined, code ? 49 : 0).map((batch) => ({
    accounts: batch.accounts,
    includesCashback: batch.accounts.some((a) => !!a.pump?.cashbackLamports),
    label: "Reclaim rent",
    build: async () => {
      const recheck = async () => {
        const [problem] = await preflightCheck(connection, owner, batch.accounts);
        if (problem) throw new ReviewError((problem.account.symbol || shortAddress(problem.account.address)) + " · " + problem.reason);
      };
      await recheck();
      const referrer = code ? await resolveReferrer(code) : null;
      const plan = await planClose(connection, owner, batch.accounts, undefined, referrer ?? undefined);
      const ready = plan.ready[0];
      requireCheck(ready && ready.accounts.length === batch.accounts.length, "The selected accounts couldn’t be closed together. Scan again.");
      const cashback = ready.accounts.find((a) => a.pump?.cashbackLamports)?.pump?.cashbackLamports ?? 0;
      // buildInstructions already adds this fee to the rent transfer.
      const payout = cashback ? splitReward({ label: "Pump.fun cashback", amount: sol(cashback), lamports: BigInt(cashback) }) : null;
      return {
        title: cashback ? "Pump.fun cashback and rent" : "Reclaim rent", recheck,
        minimumGain: BigInt(ready.rentLamports - ready.feeLamports) + (payout?.net.lamports ?? 0n),
        rewardFees: payout ? [payout.fee] : undefined,
        rentFee: ready.feeLamports,
        closeCount: ready.accounts.reduce((n, account) => n + (account.kind === "cnft" ? 0 : 1 + (account.nft?.sources.length ?? 0)), 0),
        instructions: buildInstructions(owner, ready, ready.computeUnitLimit, ready.priorityMicroLamports),
        details: [
          ...(cashback ? [["Pump.fun cashback", sol(cashback)] as [string, string]] : []),
          ["Accounts to close", String(ready.accounts.length)], ["Rent", sol(ready.rentLamports)],
        ],
      };
    },
    confirmed: (signature) => { if (code) reportReferredClaims([signature], code); },
  }));
}

// Only the slider may include explicitly selected burns in the close plan.
export function selectedJobs(connection: Connection, owner: PublicKey, scan: ScanResult, rows: RewardRow[], selected: ScannedAccount[], includeBurns = false) {
  requireCheck(scan.owner === owner.toBase58());
  const jobs = rows.flatMap(({ source, items }) => rewardJobs(connection, owner, source, items, scan));
  const safe = protectDestinations(owner, selected, rows);
  const closes = refundable(safe);
  if (includeBurns) {
    closes.push(...safe.filter((a) => a.closable && (a.burn || (a.kind === "token" && a.status === "protected" && a.amountRaw === "0" && !a.frozen))));
    requireCheck(closes.length === selected.length, "A selected account is no longer eligible. Scan again.");
  }
  const batches = rentJobs(connection, owner, closes);
  // The paired batch builds both instructions. Never claim the same SOL twice.
  const paired = batches.some((b) => b.includesCashback);
  return [...jobs.filter((j) => !paired || !j.nativeCashback), ...batches];
}
