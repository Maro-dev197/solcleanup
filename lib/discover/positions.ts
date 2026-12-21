import { type Connection, PublicKey } from "@solana/web3.js";
import type { ScannedAccount } from "../scan";
import { accounts, keyAt } from "./balances";
import { type Discovery, checkedData, pda } from "./collect";
import { clmm, clmmHarvest, farmPositions } from "./raydium";
import { kaminoPositions } from "./kamino";
import { damm, dammHarvests, dlmmPositions } from "./meteora";

export const positionSources = ["raydium", "farm", "damm", "dlmm", "kamino"] as const;
export type PositionSource = typeof positionSources[number];

export async function positions(connection: Connection, owner: PublicKey, source: PositionSource,
  tokens: ScannedAccount[], only?: string): Promise<Discovery> {
  if (source === "kamino") return kaminoPositions(connection, owner, only);
  if (source === "dlmm") return dlmmPositions(connection, owner, only);
  if (source === "farm") return farmPositions(connection, owner, only);
  const ray = source === "raydium";
  const program = ray ? clmm : damm;
  const proofs = tokens.filter((t) => (t.kind === "nft" || t.kind === "token") && t.decimals === 0 && t.amountRaw === "1");
  const unique = new Map(proofs.map((t) => [t.mint, t.address]));
  const keys = Array.from(unique, ([mint, proof]) => ({
    mint: new PublicKey(mint), proof: new PublicKey(proof), address: pda(program, "position", new PublicKey(mint)),
  })).filter((p) => !only || p.address.toBase58() === only);
  const found = await accounts(connection, keys.map((p) => p.address.toBase58()));
  const result: Discovery = { plans: [] };
  const active = keys.flatMap((key) => {
    const info = found.get(key.address.toBase58());
    if (!info) return [];
    try {
      const data = checkedData(info, program, ray ? "466f967ee60f1975" : "aabc8fe47a40f7d0", ray ? 81 : 72);
      if (!keyAt(data, ray ? 9 : 40).equals(key.mint)) throw new Error("Position mint mismatch");
      return [{ ...key, data, pool: keyAt(data, ray ? 41 : 8) }];
    } catch { result.incomplete = true; return []; }
  });
  if (active.length) result.positionMints = active.map(p => p.mint.toBase58());
  const pools = await accounts(connection, active.map((p) => p.pool.toBase58()));
  for (const { mint, proof, address, data, pool } of active) {
    try {
      const state = checkedData(pools.get(pool.toBase58()), program, ray ? "f7ede3f5d7c3de46" : "f19a6d0411b16dbc", ray ? 904 : 1112);
      if (ray) result.plans.push(clmmHarvest(connection, owner, mint, proof, address, data, pool, state));
      else result.plans.push(...dammHarvests(connection, owner, mint, proof, address, data, pool, state));
    } catch { result.incomplete = true; }
  }
  return result;
}
