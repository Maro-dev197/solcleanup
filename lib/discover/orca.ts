import { type AccountInfo, type Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { accounts, keyAt, type Result, type TokenBalance, tokenBalances, u64 } from "./balances";

// Standard position NFTs, including Token-2022. A bundled position has a different PDA.
// Layouts: github.com/orca-so/whirlpools/tree/main/programs/whirlpool/src/state
export const ORCA = new PublicKey("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc");
const CLOCK = SYSVAR_CLOCK_PUBKEY.toBase58();
type Info = AccountInfo<Buffer> | undefined;
const u128 = (data: Buffer, offset: number) => u64(data, offset) + (u64(data, offset + 8) << 64n);
export function checked(info: Info, discriminator: string, size: number) {
  if (!info?.owner.equals(ORCA) || info.data.length !== size || info.data.subarray(0, 8).toString("hex") !== discriminator)
    throw new Error("Unrecognised Orca account");
  return info.data;
}
export function position(info: Info, mint: string) {
  const data = checked(info, "aabc8fe47a40f7d0", 216);
  if (keyAt(data, 40).toBase58() !== mint) throw new Error("Position mint mismatch");
  return data;
}

export function tickAddress(pool: string, tick: number, spacing: number) {
  if (!spacing || tick % spacing !== 0) throw new Error("Invalid tick spacing");
  const start = Math.floor(tick / (88 * spacing)) * 88 * spacing;
  const seeds = [Buffer.from("tick_array"), new PublicKey(pool).toBuffer(), Buffer.from(String(start))];
  return { address: PublicKey.findProgramAddressSync(seeds, ORCA)[0].toBase58(), start, offset: (tick - start) / spacing };
}

function outside(info: Info, pool: string, tick: ReturnType<typeof tickAddress>) {
  if (!info?.owner.equals(ORCA)) throw new Error("Missing tick array");
  const data = info.data;
  const kind = data.subarray(0, 8).toString("hex");
  const dynamic = kind === "11d8f68ee1c7da38";
  if ((!dynamic && kind !== "4561bdbe6e0742bb") || data.readInt32LE(8) !== tick.start ||
      keyAt(data, dynamic ? 12 : 9956).toBase58() !== pool) throw new Error("Invalid tick array");
  let offset = dynamic ? 60 : 12;
  for (let i = 0; i < tick.offset; i++) offset += dynamic && data[offset] === 0 ? 1 : 113;
  if (data[offset] !== 1) throw new Error("Missing position boundary");
  return [33, 49, 65, 81, 97].map((field) => u128(data, offset + field));
}

// Whirlpool growth accumulators use wrapping Q64.64 arithmetic. Only growth
// inside this position's range since its last checkpoint accrues to its owner.
export function growthOwed(global: bigint, below: bigint, above: bigint, checkpoint: bigint, liquidity: bigint) {
  const delta = BigInt.asUintN(128, global - below - above - checkpoint);
  const accrued = (delta * liquidity) >> 64n;
  if (accrued >= 1n << 64n) throw new Error("Invalid growth");
  return accrued;
}

function quote(data: Buffer, pool: Buffer, low: bigint[], high: bigint[], now: bigint) {
  const current = pool.readInt32LE(81);
  const poolLiquidity = u128(pool, 49);
  const elapsed = now - u64(pool, 261);
  if (elapsed < 0n) throw new Error("Clock behind Whirlpool");
  return [165, 245, 381, 509, 637].map((offset, i) => {
    let global = u128(pool, offset);
    if (i >= 2 && poolLiquidity) global += elapsed * u128(pool, offset - 16) / poolLiquidity;
    const below = current >= data.readInt32LE(88) ? low[i]! : global - low[i]!;
    const above = current < data.readInt32LE(92) ? high[i]! : global - high[i]!;
    return growthOwed(global, below, above, u128(data, 96 + 24 * i), u128(data, 72));
  });
}

export async function orcaBalances(connection: Connection, mints: string[]): Promise<{ fees: Result; lp: Result }> {
  const addresses = [...new Set(mints)].map((mint) => {
    const seeds = [Buffer.from("position"), new PublicKey(mint).toBuffer()];
    return { mint, address: PublicKey.findProgramAddressSync(seeds, ORCA)[0].toBase58() };
  });
  const found = await accounts(connection, addresses.map((p) => p.address));
  const positions = addresses.filter((p) => found.has(p.address)).map(({ mint, address }) => {
    const data = position(found.get(address), mint);
    return { mint, address, pool: keyAt(data, 8).toBase58(), data };
  });
  const pools = await accounts(connection, positions.map((p) => p.pool));
  const tokens: TokenBalance[] = [];
  let partial = false;
  // Re-read all inputs for each quote at a single slot. 24 positions x 4 keys + clock fits one RPC.
  for (let start = 0; start < positions.length; start += 24) {
    const batch = positions.slice(start, start + 24).map((p) => {
      const spacing = checked(pools.get(p.pool), "3f95d10ce1806309", 653).readUInt16LE(41);
      return { ...p, low: tickAddress(p.pool, p.data.readInt32LE(88), spacing), high: tickAddress(p.pool, p.data.readInt32LE(92), spacing) };
    });
    const keys = batch.flatMap((p) => [p.address, p.pool, p.low.address, p.high.address]);
    const snapshot = await accounts(connection, [CLOCK, ...keys]).catch(() => null);
    for (const p of batch) {
      if (snapshot && !snapshot.has(p.address)) continue; // closed during scan
      const data = snapshot ? position(snapshot.get(p.address), p.mint) : p.data;
      const pool = checked((snapshot ?? pools).get(p.pool), "3f95d10ce1806309", 653);
      if (keyAt(data, 8).toBase58() !== p.pool) throw new Error("Pool changed");
      let growth: bigint[] = [];
      if (u128(data, 72)) {
        try {
          const clock = snapshot?.get(CLOCK);
          if (!clock || !data.subarray(88, 96).equals(p.data.subarray(88, 96))) throw new Error("Incomplete snapshot");
          growth = quote(data, pool, outside(snapshot?.get(p.low.address), p.pool, p.low),
            outside(snapshot?.get(p.high.address), p.pool, p.high), u64(clock.data, 32));
        } catch {
          partial = true;
        }
      }
      [101, 181, 269, 397, 525].forEach((offset, i) => {
        const mint = keyAt(pool, offset);
        const raw = u64(data, 112 + i * 24) + (growth[i] ?? 0n);
        if (!raw || mint.equals(PublicKey.default)) return;
        tokens.push({ label: i < 2 ? "Trading fees" : "LP rewards", raw, mint: mint.toBase58(), account: p.address, positionMint: p.mint, rewardIndex: i < 2 ? undefined : i - 2 });
      });
    }
  }
  const balances = await tokenBalances(connection, tokens);
  const note = positions.length ? "Estimates before transfer fees. The final amount can change before harvest." : undefined;
  const warning = partial ? "Only the last recorded amounts were available for some positions. More may have accrued." : undefined;
  return {
    fees: { positionMints: positions.map(p => p.mint), items: balances.filter((b) => b.label === "Trading fees"), note, warning },
    lp: { items: balances.filter((b) => b.label === "LP rewards"), note, warning },
  };
}
