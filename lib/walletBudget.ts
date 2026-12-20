import { ComputeBudgetProgram, type TransactionInstruction, type VersionedTransaction } from "@solana/web3.js";
import { CU_PADDING_FLAT, CU_PADDING_PER_CLOSE, CU_SIMULATION_LIMIT, TX_BYTES_HEADROOM,
  WALLET_GUARD_BASE_BYTES, WALLET_GUARD_BYTES_PER_CLOSE } from "./config";

// App-side reserves for wallet checks. The wallet still makes its own safety decision.
export const V0_PACKET_BYTES = 1232;
export const walletByteLimit = (closes = 0) => V0_PACKET_BYTES -
  Math.max(TX_BYTES_HEADROOM, WALLET_GUARD_BASE_BYTES + WALLET_GUARD_BYTES_PER_CLOSE * closes);

export function sizeIssue(tx: VersionedTransaction, closes = 0) {
  const limit = walletByteLimit(closes);
  try {
    const bytes = tx.serialize().length; // includes all signature slots and lookup references
    if (bytes <= limit) return null;
    return `Too large for wallet checks (${bytes} bytes, app limit ${limit}).`;
  } catch {
    return "Couldn’t serialize this transaction for wallet review.";
  }
}

export function computeIssue(limit: number, used: number | undefined, closes = 0) {
  if (limit > CU_SIMULATION_LIMIT) return "The requested compute budget exceeds the network limit.";
  if (used === undefined) return null; // some RPCs omit the optional measurement
  const reserve = CU_PADDING_FLAT + closes * CU_PADDING_PER_CLOSE;
  return Number.isSafeInteger(used) && used >= 0 && used + reserve <= limit ? null :
    `Insufficient compute for wallet checks (${used} of ${limit} units used).`;
}

export function explicitLimit(instructions: TransactionInstruction[]) {
  const ix = instructions.find(i => i.programId.equals(ComputeBudgetProgram.programId) && i.data[0] === 2);
  return ix?.data.readUInt32LE(1);
}

// Make both fields explicit before the first simulation. Wallets otherwise
// have to choose a price or limit after the app has already shown a quote.
export function reviewBudget(instructions: TransactionInstruction[]) {
  const budget = instructions.filter(ix => ix.programId.equals(ComputeBudgetProgram.programId));
  const limit = budget.find(ix => ix.data[0] === 2);
  const price = budget.find(ix => ix.data[0] === 3);
  if (limit && price) return instructions;
  return [
    limit ?? ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    price ?? ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }),
    ...instructions.filter(ix => ix !== limit && ix !== price),
  ];
}
