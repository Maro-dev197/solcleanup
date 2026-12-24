import { ComputeBudgetProgram, type Connection, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { reviewReferral } from "../referral";
import { txByteBudget } from "../close";
import { needsSwapPartner } from "../cleanup";
import type { ScannedAccount } from "../scan";
import { SwapUnavailable } from "./sweep";
import type { Job } from "./review";
import { type Action, type Preview, requireCheck, ReviewError, simulate } from "./transaction";

export type ReviewStep = { jobs: Job[]; preview: Preview };
export type SkippedSwap = { account: ScannedAccount; reason: string };
export type PreparedReview = { steps: ReviewStep[]; skipped: SkippedSwap[] };

// Keep the same net estimate through review and wallet approval, including
// the quoted minimum for swaps and the simulated change for other actions.
export function reviewChange(steps: ReviewStep[]) {
  return steps.reduce((sum, { preview: p }) =>
    sum + (p.action.expires && p.action.minimumGain !== undefined ? p.action.minimumGain - BigInt(p.fee) : BigInt(p.change)), 0n);
}

// Native Pump cashback has no token destination or temporary signer. It can
// share a transaction with a close batch if the wallet's guard still fits.
function combine(owner: PublicKey, cashback: Action, rent: Action, batch: Job): Action | null {
  if (!batch.accounts || cashback.minimumGain === undefined || rent.minimumGain === undefined ||
      cashback.credits?.length || cashback.signer || cashback.tables || cashback.expires) return null;
  const [claimLimit, claim, ...rewardTransfers] = cashback.instructions;
  const [closeLimit, price, ...closes] = rent.instructions;
  const budget = ComputeBudgetProgram.programId;
  if (!claimLimit?.programId.equals(budget) || !closeLimit?.programId.equals(budget) ||
      !price?.programId.equals(budget) || price.data[0] !== 3 || claimLimit.data[0] !== 2 || closeLimit.data[0] !== 2 || !claim ||
      rewardTransfers.length > (cashback.referralCode ? 2 : 1) || (rewardTransfers.length && !cashback.rewardFees?.length)) return null;
  const units = claimLimit.data.readUInt32LE(1) + closeLimit.data.readUInt32LE(1);
  if (units > 1_400_000) return null;
  const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units }), price, claim, ...rewardTransfers, ...closes];
  try {
    const msg = new TransactionMessage({ payerKey: owner, recentBlockhash: PublicKey.default.toBase58(), instructions }).compileToV0Message();
    if (new VersionedTransaction(msg).serialize().length > txByteBudget(batch.accounts)) return null;
  } catch {
    return null;
  }
  return {
    title: "Pump.fun cashback and rent", instructions,
    details: [["Pump.fun cashback", cashback.details[0]![1]], ...cashback.details.slice(1), ...rent.details],
    rewardFees: cashback.rewardFees,
    rentFee: rent.rentFee,
    referralCode: cashback.referralCode ?? rent.referralCode,
    closeCount: rent.closeCount,
    minimumGain: cashback.minimumGain + rent.minimumGain,
    recheck: async () => { await cashback.recheck(); await rent.recheck(); },
  };
}

// Only read-only work overlaps. Preserve selection order even if a later
// quote finishes first, and stop scheduling work on failure or cancellation.
async function previewMap<T, R>(items: T[], active: () => boolean, run: (item: T) => Promise<R>,
  completed?: (result: R) => void): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  let stopped = false;
  async function worker() {
    try {
      while (!stopped && next < items.length) {
        requireCheck(active());
        const i = next++;
        const result = await run(items[i]!);
        if (stopped) return;
        requireCheck(active());
        results[i] = result;
        completed?.(result);
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
  }
  await Promise.all([worker(), worker()]);
  return results;
}

// Resolve quotes before grouping or simulating. An unavailable swap never
// enters a close batch. Surface every exclusion alongside the revised preview.
export async function prepareReview(connection: Connection, owner: PublicKey, requested: Job[], active = () => true,
  progress?: (done: number) => void): Promise<PreparedReview> {
  requireCheck(requested.length > 0, "Select at least one item.");
  const skipped: SkippedSwap[] = [];
  const referral = await reviewReferral(connection, owner);
  const built = await previewMap(requested, active, async (job) => {
    try {
      return { job, action: await job.build(referral) };
    } catch (error) {
      if (job.swap && !job.accounts && error instanceof SwapUnavailable) {
        return { account: job.swap, reason: error.message };
      }
      if (job.swap && error instanceof ReviewError) throw new ReviewError(`${job.label} · ${error.message}`);
      throw error;
    }
  });
  requireCheck(requested.length === 1 || !built.some(item => item.action?.closedAsset),
    "Review each OpenOrders account or Core NFT separately.");
  const quoted = built.flatMap(({ job }) => job?.swap ? [job.swap] : []);
  const needsPartner = needsSwapPartner(quoted);
  const jobs: Job[] = [], actions: Action[] = [];
  for (const item of built) {
    if (!item.job) {
      skipped.push(item);
    } else if (item.job.swap && needsPartner) {
      skipped.push({ account: item.job.swap, reason: "This balance needs another available swap." });
    } else {
      jobs.push(item.job);
      actions.push(item.action);
    }
  }
  requireCheck(active());
  let done = skipped.length;
  if (done) progress?.(done);
  if (!jobs.length) return { steps: [], skipped };
  const claimIndex = jobs.findIndex((job) => job.nativeCashback);
  const batchIndex = jobs.findIndex((job) => job.accounts?.length);
  const combined = claimIndex >= 0 && batchIndex >= 0
    ? combine(owner, actions[claimIndex]!, actions[batchIndex]!, jobs[batchIndex]!) : null;
  const plan: { jobs: Job[]; action: Action }[] = [];
  for (const [index, job] of jobs.entries()) {
    if (combined && index === batchIndex) continue;
    plan.push(combined && index === claimIndex
      ? { jobs: [job, jobs[batchIndex]!], action: combined }
      : { jobs: [job], action: actions[index]! });
  }
  requireCheck(active());
  // Share a blockhash only for previews. Approval still rechecks and simulates afresh.
  const block = plan.length > 1 ? await connection.getLatestBlockhash("confirmed") : undefined;
  const steps = await previewMap(plan, active, async (step) => {
    const { action, change, fee } = await simulate(connection, owner, step.action, block);
    return { jobs: step.jobs, preview: { action, change, fee } };
  }, (step) => {
    done += step.jobs.length;
    progress?.(done);
  });
  requireCheck(active());
  requireCheck(steps.every(({preview}) => !preview.action.expires || preview.action.expires > Date.now()),
    "A swap quote expired while preparing the selection. Review again or select fewer swaps.");
  return { steps, skipped };
}
