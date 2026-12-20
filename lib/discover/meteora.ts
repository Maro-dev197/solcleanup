import { type Connection, PublicKey } from "@solana/web3.js";
import { accounts, keyAt } from "./balances";
import { type Harvest, type Discovery, checkedData, events, instruction, memoProgram, payout, pda, ro, rw, signer, verifyNft } from "./collect";
import { dlmmId, positionV2 } from "./programs";
import { requireCheck } from "./transaction";

export const damm = new PublicKey("cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG");
const dlmm = new PublicKey(dlmmId);

// MeteoraAg/damm-v2-sdk src/idl/cp_amm.json. Fees and each reward slot have
// separate on-chain instructions and independent receiving accounts.
export function dammHarvests(connection: Connection, owner: PublicKey, mint: PublicKey, proof: PublicKey,
  account: PublicKey, position: Buffer, pool: PublicKey, data: Buffer): Harvest[] {
  requireCheck(keyAt(position, 40).equals(mint) && keyAt(position, 8).equals(pool) && pda(damm, "position", mint).equals(account));
  const recheck = verifyNft(connection, owner, mint, proof);
  const authority = ro(pda(damm, "pool_authority"));
  const a = keyAt(data, 168), b = keyAt(data, 200);
  const plans: Harvest[] = [{
    id: account + "/fees", account, label: "Meteora DAMM fees",
    build: () => payout(connection, owner, "Collect DAMM fees", [a, b], recheck, (dest) =>
      instruction(damm, "b4269a118521a2d3", [
        authority, ro(pool), rw(account), rw(dest[0]!.address), rw(dest[1]!.address), rw(keyAt(data, 232)), rw(keyAt(data, 264)),
        ro(a), ro(b), ro(proof), signer(owner), ro(dest[0]!.program), ro(dest[1]!.program), ...events(damm),
      ])),
  }];
  for (const i of [0, 1]) {
    const start = 728 + 192 * i;
    if (!data[start]) continue;
    const reward = keyAt(data, start + 16), vault = keyAt(data, start + 48);
    plans.push({
      id: account + "/reward/" + i, account, label: "Meteora DAMM incentive",
      build: () => payout(connection, owner, "Claim DAMM incentive", [reward], recheck, (dest) =>
        instruction(damm, "955fb5f25e5a9ea2", [
          authority, rw(pool), rw(account), rw(vault), ro(reward), rw(dest[0]!.address), ro(proof),
          signer(owner), ro(dest[0]!.program), ...events(damm),
        ], Buffer.from([i, 0]))),
    });
  }
  return plans;
}

// MeteoraAg/dlmm-sdk ts-client/src/dlmm/idl/idl.json. Chunk extended positions
// into disjoint ranges. Negative bin indexes use a signed little-endian i64.
function le64(n: number) {
  const bytes = Buffer.alloc(8);
  new DataView(bytes.buffer, bytes.byteOffset, 8).setBigInt64(0, BigInt(n), true);
  return bytes;
}
function dlmmHarvests(connection: Connection, owner: PublicKey, account: PublicKey, pos: Buffer, pool: PublicKey, data: Buffer) {
  const plans: Harvest[] = [];
  const lower = pos.readInt32LE(7912), upper = pos.readInt32LE(7916);
  const feeOwner = keyAt(pos, 8001);
  requireCheck(keyAt(pos, 40).equals(owner) && lower <= upper && upper - lower < 1400);
  const recheck = async () => {
    const fresh = checkedData(await connection.getAccountInfo(account, "confirmed"), dlmm, "75b0d4c7f5b485b6", 8120);
    requireCheck(keyAt(fresh, 8).equals(pool) && keyAt(fresh, 40).equals(owner) && keyAt(fresh, 8001).equals(feeOwner) &&
      fresh.readInt32LE(7912) === lower && fresh.readInt32LE(7916) === upper);
  };
  const a = keyAt(data, 88), b = keyAt(data, 120);
  for (let min = lower; min <= upper; min += 70) {
    const max = Math.min(upper, min + 69);
    const bins = Buffer.alloc(8);
    bins.writeInt32LE(min, 0);
    bins.writeInt32LE(max, 4);
    const arrays = [];
    for (let i = Math.floor(min / 70); i <= Math.floor(max / 70); i++)
      arrays.push(rw(pda(dlmm, "bin_array", pool, le64(i))));
    const last = [ro(memoProgram), ...events(dlmm), ...arrays];
    const first = [rw(pool), rw(account), signer(owner)];
    const id = account + "/" + min;
    // Match the SDK's empty transfer-hook slices. Unsupported hooks fail simulation.
    if (feeOwner.equals(PublicKey.default) || feeOwner.equals(owner)) plans.push({
      id: id + "/fees", account, label: "Meteora DLMM fees",
      build: () => payout(connection, owner, "Collect DLMM fees", [a, b], recheck, (dest) =>
        instruction(dlmm, "70bf65ab1c907fbb", [
          ...first, rw(keyAt(data, 152)), rw(keyAt(data, 184)), rw(dest[0]!.address), rw(dest[1]!.address),
          ro(a), ro(b), ro(dest[0]!.program), ro(dest[1]!.program), ...last,
        ], Buffer.concat([bins, Buffer.from([2, 0, 0, 0, 0, 0, 1, 0])]))),
    });
    for (const i of [0, 1]) {
      const start = 264 + i * 144;
      const mint = keyAt(data, start);
      if (mint.equals(PublicKey.default)) continue;
      plans.push({
        id: id + "/reward/" + i, account, label: "Meteora DLMM incentive",
        build: () => payout(connection, owner, "Claim DLMM incentive", [mint], recheck, (dest) =>
          instruction(dlmm, "be037f77b2579db7", [
            ...first, rw(keyAt(data, start + 32)), ro(mint), rw(dest[0]!.address), ro(dest[0]!.program), ...last,
          ], Buffer.concat([le64(i), bins, Buffer.from([1, 0, 0, 0, 2, 0])]))),
      });
    }
  }
  return plans;
}

export async function dlmmPositions(connection: Connection, owner: PublicKey, only?: string): Promise<Discovery> {
  const rows = await connection.getProgramAccounts(dlmm, { commitment: "confirmed", filters: [
    { memcmp: { offset: 0, bytes: positionV2 } }, { memcmp: { offset: 40, bytes: owner.toBase58() } },
  ] });
  const positions = rows.filter((r) => !only || r.pubkey.toBase58() === only);
  const pools = await accounts(connection, positions.flatMap((r) =>
    r.account.data.length >= 40 ? [keyAt(r.account.data, 8).toBase58()] : []));
  const result: Discovery = { plans: [] };
  for (const row of positions) {
    try {
      const pos = checkedData(row.account, dlmm, "75b0d4c7f5b485b6", 8120);
      const pool = keyAt(pos, 8);
      const data = checkedData(pools.get(pool.toBase58()), dlmm, "210b3162b565b10d", 904);
      result.plans.push(...dlmmHarvests(connection, owner, row.pubkey, pos, pool, data));
    } catch { result.incomplete = true; }
  }
  return result;
}
