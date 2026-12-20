import type { Connection } from "@solana/web3.js";
import { FEE_BPS } from "./config";

export interface Candidate {
  kind: "Mint" | "Token account";
  address: string;
  space: number;
  balance: number;
  inRent: boolean;
}

export interface Stranded {
  items: (Candidate & { excess: number })[];
  partial: boolean;
}

export async function rentFloor(connection: Connection, space: number) {
  const floor = await connection.getMinimumBalanceForRentExemption(space, "confirmed");
  // web3.js can return zero on an RPC error. Never treat the entire deposit as available.
  if (!Number.isSafeInteger(floor) || floor <= 0) throw new Error("Rent unavailable");
  return floor;
}

// Reuse the wallet scan. Token-2022 extensions can change the size of each account.
export async function findExcess(connection: Connection, candidates: Candidate[]): Promise<Stranded> {
  const result: Stranded = { items: [], partial: false };
  const floors = new Map<number, number>();
  // Prioritize the most common sizes if the endpoint is rate limited.
  const frequency = new Map<number, number>();
  for (const { space } of candidates) {
    if (Number.isSafeInteger(space) && space > 0) frequency.set(space, (frequency.get(space) ?? 0) + 1);
  }
  const queue = [...frequency.keys()].sort((a, b) => frequency.get(b)! - frequency.get(a)!).slice(0, 16);
  const reads = Promise.all(Array.from({ length: Math.min(queue.length, 3) }, async () => {
    while (queue.length) {
      const size = queue.shift()!;
      try {
        floors.set(size, await rentFloor(connection, size));
      } catch {
        // Missing floors are flagged below, including when the budget expires.
      }
    }
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([reads, new Promise<void>((resolve) => {
      timer = setTimeout(() => { queue.length = 0; resolve(); }, 6000);
    })]);
  } finally {
    clearTimeout(timer);
  }
  for (const candidate of candidates) {
    const floor = floors.get(candidate.space);
    if (!floor || !Number.isSafeInteger(candidate.balance) || candidate.balance < 0) {
      result.partial = true;
      continue;
    }
    const excess = candidate.balance - floor;
    if (excess > 0) result.items.push({ ...candidate, excess });
  }
  result.items.sort((a, b) => b.excess - a.excess);
  return result;
}

// Each standalone withdrawal is reviewed separately. Round down per source.
export function recoveryQuote(excess: number) {
  const gross = BigInt(excess);
  const fee = gross * BigInt(FEE_BPS) / 10_000n;
  return { fee, net: gross - fee };
}

export function excessTotals({ items }: Stranded) {
  let total = 0n, included = 0n, additionalNet = 0n;
  for (const item of items) {
    total += BigInt(item.excess);
    if (item.inRent) included += BigInt(item.excess);
    else additionalNet += recoveryQuote(item.excess).net;
  }
  return { total, included, additionalNet };
}
