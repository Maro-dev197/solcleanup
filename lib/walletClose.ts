import {
  ComputeBudgetProgram, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction,
  type Connection, type SendOptions, type VersionedTransactionResponse,
} from "@solana/web3.js";
import type { BatchOutcome, SimulatedBatch } from "./close";
import { isUserRejection } from "./errors";
import { isWalletAssertion, lighthouse, WalletBlockedError } from "./walletBatch";

export type CloseSender = (tx: VersionedTransaction, connection: Connection, options: SendOptions) => Promise<string>;

// Native send has no pause between signature and broadcast. Enforce the
// reviewed minimum at execution time, before the claim and fixed transfer.
// Lighthouse AssertAccountInfo(Silent, Lamports { value, GreaterThanOrEqual }).
export function vaultBalanceGuard(vault: PublicKey, minimum: bigint) {
  const data = Buffer.alloc(12);
  data[0] = 5;
  new DataView(data.buffer, data.byteOffset, data.byteLength).setBigUint64(3, minimum, true);
  data[11] = 4;
  return new TransactionInstruction({ programId: new PublicKey(lighthouse), data,
    keys: [{ pubkey: vault, isSigner: false, isWritable: false }] });
}

type ExpectedClaim =
  | { accounts: SimulatedBatch["accounts"]; minimum: number }
  | { vault: PublicKey; gross: bigint; minimum: number };
type WalletResult =
  | { ok: true; signature: string; netLamports: number }
  | { ok: false; signature: string | null; error: string; unverified?: boolean };

// Only for comparing a confirmed receipt. Never strip instructions from a
// transaction, or use this comparison to authorize an app-side broadcast.
function claimInstructions(message: TransactionMessage, guard?: TransactionInstruction) {
  return message.instructions.filter(ix => {
    if (ix.programId.equals(ComputeBudgetProgram.programId) && !ix.keys.length &&
        ((ix.data[0] === 2 && ix.data.length === 5) || (ix.data[0] === 3 && ix.data.length === 9))) return false;
    if (guard && sameInstruction(guard, ix)) return true;
    return !(ix.programId.toBase58() === lighthouse && isWalletAssertion(ix.data, ix.keys.length));
  });
}

function sameInstruction(a: TransactionInstruction, b: TransactionInstruction) {
  return a.programId.equals(b.programId) && a.data.equals(b.data) && a.keys.length === b.keys.length &&
    a.keys.every(({ pubkey, isSigner, isWritable }, i) => {
      const key = b.keys[i]!;
      return pubkey.equals(key.pubkey) && isSigner === key.isSigner && isWritable === key.isWritable;
    });
}

function confirmedNet(receipt: VersionedTransactionResponse, review: TransactionMessage, claim: ExpectedClaim) {
  const { meta, transaction: { message } } = receipt;
  if (!meta || meta.err !== null || message.header.numRequiredSignatures !== 1 || message.addressTableLookups.length) return null;
  const landed = TransactionMessage.decompile(message);
  if (!landed.payerKey.equals(review.payerKey)) return null;
  const guard = review.instructions.find(ix => ix.programId.toBase58() === lighthouse);
  const expected = claimInstructions(review, guard);
  const actual = claimInstructions(landed, guard);
  if (actual.length !== expected.length || !expected.every((ix, i) => sameInstruction(ix, actual[i]!))) return null;
  if ("vault" in claim) {
    const index = message.staticAccountKeys.findIndex(k => k.equals(claim.vault));
    const start = meta.preBalances[index]!;
    const end = meta.postBalances[index]!;
    if (!guard || index < 1 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        end < 0 || BigInt(start) - BigInt(end) < claim.gross) return null;
  } else {
    for (const account of claim.accounts) {
      const index = message.staticAccountKeys.findIndex(k => k.toBase58() === account.address);
      if (index < 1 || (meta.preBalances[index] ?? 0) <= 0 || meta.postBalances[index] !== 0) return null;
    }
  }
  const before = meta.preBalances[0]!;
  const after = meta.postBalances[0]!;
  if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after) || after <= before ||
      !Number.isSafeInteger(meta.fee) || meta.fee < 0 || after - before + meta.fee < claim.minimum) return null;
  return after - before;
}

export async function sendWalletClose(
  connection: Connection, send: CloseSender, tx: VersionedTransaction, batch: SimulatedBatch,
  minContextSlot: number, onSubmitted: () => void,
): Promise<Extract<BatchOutcome, { ok: false }> | (Extract<BatchOutcome, { ok: true }> & { netLamports: number })> {
  const details = { index: batch.index, accounts: batch.accounts.length, rentLamports: batch.rentLamports, feeLamports: batch.feeLamports };
  const result = await sendWalletClaim(connection, send, tx, {
    accounts: batch.accounts, minimum: batch.rentLamports - batch.feeLamports,
  }, minContextSlot, onSubmitted);
  return { ...details, ...result };
}

/** The wallet owns approval and broadcast. Only receipt reads may retry. */
export async function sendWalletClaim(
  connection: Connection, send: CloseSender, tx: VersionedTransaction, claim: ExpectedClaim,
  minContextSlot: number, onSubmitted: (signature: string) => void,
): Promise<WalletResult> {
  const review = TransactionMessage.decompile(VersionedTransaction.deserialize(tx.serialize()).message);
  let signature: string | null = null;
  const unknown = (): WalletResult => ({
    ok: false, signature, unverified: true,
    error: "Couldn’t verify this claim. Check your wallet activity before trying again.",
  });
  try {
    const id = await send(tx, connection, { skipPreflight: false, preflightCommitment: "confirmed", minContextSlot });
    if (typeof id !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(id)) return unknown();
    signature = id;
  } catch (error) {
    if (error instanceof Error && /blocked|could be malicious|unsafe request/i.test(error.message)) {
      throw new WalletBlockedError("Your wallet blocked this request. Close the warning and contact support.");
    }
    if (isUserRejection(error)) throw error;
    return unknown();
  }
  onSubmitted(signature);
  const deadline = Date.now() + 75_000;
  for (let delay = 400; Date.now() < deadline; delay = Math.min(2000, delay * 2)) {
    const receipt = await connection.getTransaction(signature, {
      commitment: "confirmed", maxSupportedTransactionVersion: 0,
    }).catch(() => null);
    if (receipt?.meta) {
      if (!Number.isSafeInteger(receipt.slot) || receipt.slot < minContextSlot ||
          receipt.transaction.signatures[0] !== signature) return unknown();
      if (receipt.meta.err) return { ok: false, signature, error: "Transaction failed on-chain. A network fee may apply." };
      try {
        const netLamports = confirmedNet(receipt, review, claim);
        if (netLamports === null) return unknown();
        return { ok: true, signature, netLamports };
      } catch {
        return unknown();
      }
    }
    await new Promise(resolve => setTimeout(resolve, delay));
  }
  return unknown();
}
