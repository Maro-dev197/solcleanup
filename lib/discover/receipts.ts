import type { Connection, ParsedTransactionWithMeta } from "@solana/web3.js";
import { reviewChange, type ReviewStep } from "./prepareReview";

export interface ClaimReceipt {
  index: number;
  ok: true;
  signature: string;
  accounts: number;
  title: string;
  netLamports: number;
  estimated: boolean;
  tokenPayout: boolean;
  swapRentLamports?: number;
}

// Keep only display data after confirmation, never transactions or temporary signers.
export function claimReceipt(step: ReviewStep, index: number, signature: string): ClaimReceipt {
  const { action } = step.preview;
  return {
    index, ok: true, signature, title: action.title,
    accounts: step.jobs.reduce((n, job) => n + (job.accounts?.length ?? 0), action.expires ? 1 : 0),
    netLamports: Number(reviewChange([step])),
    estimated: true,
    swapRentLamports: action.swapRentLamports,
    tokenPayout: !!action.credits?.length,
  };
}

// The payer's transaction-specific delta already includes cashback, rent and
// all deductions. A whole-wallet balance lookup can include unrelated activity.
export function confirmedChange(tx: ParsedTransactionWithMeta | null, owner: string, signature: string) {
  if (!tx?.meta || tx.meta.err || tx.transaction.signatures[0] !== signature ||
      tx.transaction.message.accountKeys[0]?.pubkey.toBase58() !== owner) return null;
  const before = tx.meta.preBalances[0];
  const after = tx.meta.postBalances[0];
  if (before === undefined || after === undefined || !Number.isSafeInteger(before) || !Number.isSafeInteger(after)) return null;
  return after - before;
}

export async function verifyReceipt(connection: Connection, owner: string, receipt: ClaimReceipt): Promise<ClaimReceipt> {
  try {
    const tx = await connection.getParsedTransaction(receipt.signature, {
      commitment: "confirmed", maxSupportedTransactionVersion: 0,
    });
    const netLamports = confirmedChange(tx, owner, receipt.signature);
    if (netLamports !== null) return { ...receipt, netLamports, estimated: false };
  } catch {
    // A confirmed transaction can take a moment to reach the RPC's history.
  }
  return receipt;
}
