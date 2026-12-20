import { type Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackAccount } from "@solana/spl-token";
import { accounts, keyAt, u64 } from "./balances";
import { type Harvest, type Discovery, instruction, memoProgram, payout, pda, ro, rw, signer, verifyNft } from "./collect";
import { farms } from "./programs";
import { requireCheck } from "./transaction";

export const clmm = new PublicKey("CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK");
const int32 = (n: number, be = false) => {
  const data = Buffer.alloc(4);
  if (be) data.writeInt32BE(n); else data.writeInt32LE(n);
  return data;
};

// raydium-io/raydium-sdk-V2 src/raydium/clmm/{layout,instrument,libraries/pda}.ts
// decrease_liquidity_v2 with exactly ZERO liquidity. This collects accrued fees and
// all initialized rewards together. Never close the position or change its range.
export function clmmHarvest(connection: Connection, owner: PublicKey, mint: PublicKey, proof: PublicKey,
  account: PublicKey, position: Buffer, pool: PublicKey, data: Buffer): Harvest {
  requireCheck(keyAt(position, 9).equals(mint) && keyAt(position, 41).equals(pool) && pda(clmm, "position", mint).equals(account));
  const lower = position.readInt32LE(73);
  const upper = position.readInt32LE(77);
  const spacing = data.readUInt16LE(235);
  requireCheck(lower < upper && spacing > 0 && lower % spacing === 0 && upper % spacing === 0);
  const width = spacing * 60;
  const ticks = [lower, upper].map((n) => Math.floor(n / width));
  const arrays = ticks.map((n) => rw(pda(clmm, "tick_array", pool, int32(n * width, true))));
  const bitmap = ticks.some((n) => n < -512 || n >= 512)
    ? [rw(pda(clmm, "pool_tick_array_bitmap_extension", pool))] : [];
  const protocol = pda(clmm, "position", pool, int32(lower), int32(upper));
  const a = keyAt(data, 73), b = keyAt(data, 105);
  const rewards = [0, 1, 2].map((i) => 397 + i * 169)
    .map((offset) => ({ mint: keyAt(data, offset + 57), vault: keyAt(data, offset + 89) }))
    .filter((r) => !r.mint.equals(PublicKey.default));
  const label = "Raydium fees and rewards";
  return { id: account.toBase58(), account, label, build: () =>
    payout(connection, owner, label, [a, b, ...rewards.map((r) => r.mint)], verifyNft(connection, owner, mint, proof), (dest) =>
      instruction(clmm, "3a7fbc3e4f52c460", [
        signer(owner), ro(proof), rw(account), rw(pool), ro(protocol), rw(keyAt(data, 137)), rw(keyAt(data, 169)),
        ...arrays, rw(dest[0]!.address), rw(dest[1]!.address), ro(TOKEN_PROGRAM_ID), ro(TOKEN_2022_PROGRAM_ID),
        ro(memoProgram), ro(a), ro(b), ...bitmap,
        ...rewards.flatMap((r, i) => [rw(r.vault), rw(dest[i + 2]!.address), ro(r.mint)]),
      ], Buffer.alloc(32))),
  };
}

// Raydium farm.harvestAllRewards uses the version-specific withdraw instruction
// with amount = 0. Check both the wallet ledger PDA and farm vault authorities.
type Farm = typeof farms[number];
function farmPlan(connection: Connection, owner: PublicKey, farm: Farm, account: PublicKey, ledger: Buffer): Harvest {
  const { version, size, offset } = farm;
  const program = new PublicKey(farm.program);
  const v6 = version === 6;
  const pool = keyAt(ledger, offset - 32);
  const authority = pda(program, pool);
  const seed = v6 ? "farmer_info_associated_seed" : "staker_info_v2_associated_seed";
  requireCheck(ledger.length === size && keyAt(ledger, offset).equals(owner) && pda(program, pool, owner, seed).equals(account));
  const label = "Raydium farm V" + version;
  const recheck = async () => {
    const current = await connection.getAccountInfo(account, "confirmed");
    requireCheck(current?.owner.equals(program) && current.data.length === size && keyAt(current.data, offset).equals(owner) &&
      keyAt(current.data, offset - 32).equals(pool) && u64(current.data, offset + 32) === u64(ledger, offset + 32));
  };
  return { label, id: account.toBase58(), account, build: async () => {
    const state = await connection.getAccountInfo(pool, "confirmed");
    requireCheck(state && state.owner.equals(program));
    const data = state.data;
    const lp = keyAt(data, v6 ? 104 : 16);
    const vaults = v6 ? [0, 1, 2, 3, 4].map((i) => 136 + i * 304)
      .filter((start) => u64(data, start) !== 0n).map((start) => keyAt(data, start + 80))
      : [keyAt(data, 48), ...(version === 5 && !keyAt(data, 113).equals(PublicKey.default) ? [keyAt(data, 113)] : [])];
    requireCheck(vaults.length);
    const keys = [lp, ...vaults];
    const infos = await connection.getMultipleAccountsInfo(keys, "confirmed");
    const mints = keys.map((key, i) => {
      const token = unpackAccount(key, infos[i] ?? null);
      requireCheck(token.isInitialized && token.owner.equals(authority));
      return token.mint;
    });
    const action = await payout(connection, owner, label, mints, recheck, (dest) => {
      requireCheck(dest.every((d) => d.program.equals(TOKEN_PROGRAM_ID)));
      const pairs = vaults.map((vault, i) => [rw(dest[i + 1]!.address), rw(vault)]);
      const token = ro(TOKEN_PROGRAM_ID);
      const ledgerKeys = [rw(account), signer(owner), rw(dest[0]!.address)];
      const keys = v6
        ? [token, rw(pool), ro(authority), rw(lp), ...ledgerKeys, ...pairs.flatMap(([to, from]) => [from!, to!])]
        : [rw(pool), ro(authority), ...ledgerKeys, rw(lp), ...pairs[0]!, ro(SYSVAR_CLOCK_PUBKEY), token, ...pairs.slice(1).flat()];
      return instruction(program, v6 ? "02" : version === 5 ? "0c" : "0b", keys, Buffer.alloc(8));
    });
    action.credits = action.credits!.filter((credit) => mints.slice(1).some((mint) => mint.equals(credit.mint)));
    return action;
  } };
}

export async function farmPositions(connection: Connection, owner: PublicKey, only?: string): Promise<Discovery> {
  const results = await Promise.allSettled(farms.map(async (farm) => {
    const program = new PublicKey(farm.program);
    const rows = await connection.getProgramAccounts(program, { commitment: "confirmed",
      filters: [{ dataSize: farm.size }, { memcmp: { offset: farm.offset, bytes: owner.toBase58() } }] });
    const plans: Harvest[] = [];
    let incomplete = false;
    for (const row of rows) {
      if (only && row.pubkey.toBase58() !== only) continue;
      try {
        requireCheck(row.account.owner.equals(program));
        if (u64(row.account.data, farm.offset + 32) > 0n) plans.push(farmPlan(connection, owner, farm, row.pubkey, row.account.data));
      } catch { incomplete = true; }
    }
    return { plans, incomplete };
  }));
  requireCheck(results.some((r) => r.status === "fulfilled"));
  return { plans: results.flatMap((r) => r.status === "fulfilled" ? r.value.plans : []),
    incomplete: results.some((r) => r.status === "rejected" || r.value.incomplete) };
}
