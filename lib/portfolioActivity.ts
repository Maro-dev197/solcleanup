import { cleanupProgram } from "./assetPrograms";
import { claimOwnerIndex } from "./claimOwner";
import type { ParsedTransactionWithMeta } from "@solana/web3.js";
import { FEE_WALLET, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, WSOL_MINT } from "./config";
import { TOKEN_METADATA_PROGRAM_ID } from "./nft";
import { BUBBLEGUM_PROGRAM_ID } from "./cnft";
import { PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID } from "./pump";
import { dlmmId, farms, kaminoId } from "./discover/programs";

export type Kind = "claim" | "burn" | "reward" | "swap" | "stranded";
export type Asset = { kind: "burn" | "reward" | "swap"; mint: string; raw: string; decimals: number };
export interface PortfolioClaim {
  signature: string;
  time: number;
  receivedLamports: number;
  closed: number | null;
  burned: number | null;
  activity?: { kinds: Kind[]; protocol?: string; assets: Asset[]; swapOutput?: number };
}

const rewards = new Map<string, string>([
  [PUMP_PROGRAM_ID, "Pump.fun"],
  [PUMP_AMM_PROGRAM_ID, "PumpSwap"],
  ["whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc", "Orca"],
  ["CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", "Raydium"],
  ["LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj", "Raydium LaunchLab"],
  ["cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG", "Meteora"],
  [dlmmId, "Meteora"],
  [kaminoId, "Kamino"],
  ...farms.map((f) => [f.program, "Raydium"] as const),
]);
const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

// Read top-level instructions only. CPI transfers inside a route aren't
// separate sales. Wallet deltas already include rent and network costs.
export function readClaim(
  wallet: string,
  sig: string,
  tx: ParsedTransactionWithMeta | null,
  confirmedHere = false,
): PortfolioClaim | null {
  if (!tx?.meta || tx.meta.err || !tx.blockTime || tx.transaction.signatures[0] !== sig) return null;
  const { message } = tx.transaction;
  const { preBalances, postBalances, preTokenBalances, postTokenBalances } = tx.meta;
  const keys = message.accountKeys.map((k) => k.pubkey.toBase58());
  const ownerIndex = claimOwnerIndex(message);
  if (keys[ownerIndex] !== wallet || !Number.isSafeInteger(preBalances[ownerIndex]) || !Number.isSafeInteger(postBalances[ownerIndex])) return null;
  const assets: Asset[] = [];
  const kinds = new Set<Kind>();
  let paidFee = false,
    tokenFee = false,
    closed = 0,
    burned = 0,
    swap = false;
  let protocol: string | undefined;
  let swapOutput: number | undefined;
  const sold: Asset[] = [];
  const ownerTokens = new Map<string, { raw: bigint; decimals: number }>();
  for (const [balances, sign] of [
    [preTokenBalances, -1n],
    [postTokenBalances, 1n],
  ] as const) {
    for (const { mint, uiTokenAmount, owner } of balances ?? []) {
      if (owner !== wallet) continue;
      const raw = (ownerTokens.get(mint)?.raw ?? 0n) + sign * BigInt(uiTokenAmount.amount);
      ownerTokens.set(mint, { raw, decimals: uiTokenAmount.decimals });
    }
  }
  for (const [index, ix] of message.instructions.entries()) {
    const id = ix.programId?.toBase58();
    if ("parsed" in ix) {
      const { type, info } = ix.parsed;
      if (ix.program === "system" && type === "transfer" && info?.destination === FEE_WALLET && info.source === wallet)
        paidFee = true;
      if (ix.program === "stake" && type === "withdraw" && confirmedHere) {
        kinds.add("claim");
        protocol = "Stake";
      }
      if (ix.program !== "spl-token" && ix.program !== "spl-token-2022") continue;
      if (type === "withdrawExcessLamports") kinds.add("stranded");
      if (type === "closeAccount") {
        // Sweep also closes two temporary accounts owned by its ephemeral signer.
        if (!info?.owner || info.owner === wallet) closed++;
      }
      if (type === "burn" || type === "burnChecked") {
        burned++;
        const token = preTokenBalances?.find((b) => keys[b.accountIndex] === info?.account);
        const raw = info?.tokenAmount?.amount ?? info?.amount;
        const decimals = info?.tokenAmount?.decimals ?? token?.uiTokenAmount.decimals;
        if (info?.mint && raw != null && decimals != null)
          assets.push({ kind: "burn", mint: info.mint, raw: String(raw), decimals });
      }
      if (type === "transferChecked" && info?.authority === wallet && info.tokenAmount) {
        if (
          postTokenBalances?.some(
            (b) => b.owner === FEE_WALLET && keys[b.accountIndex] === info.destination && b.mint === info.mint,
          )
        )
          tokenFee = true;
        else
          sold.push({ kind: "swap", mint: info.mint, raw: info.tokenAmount.amount, decimals: info.tokenAmount.decimals });
      }
    } else if (id === TOKEN_METADATA_PROGRAM_ID.toBase58()) {
      closed++;
      burned++;
      const mint = ix.accounts[4]?.toBase58();
      if (mint) assets.push({ kind: "burn", mint, raw: "1", decimals: 0 });
    } else if (cleanupProgram(id, ix.data)) {
      protocol = cleanupProgram(id, ix.data);
      if (protocol === "Metaplex Core") {
        burned++;
        const mint = ix.accounts[0]?.toBase58();
        if (mint) assets.push({ kind: "burn", mint, raw: "1", decimals: 0 });
      } else closed++;
    } else if (id === BUBBLEGUM_PROGRAM_ID.toBase58()) {
      burned++;
    } else if ((id === TOKEN_PROGRAM_ID || id === TOKEN_2022_PROGRAM_ID) && ix.data === "f") {
      kinds.add("stranded"); // base58 for SPL opcode 38
    } else if (id === JUPITER) {
      swap = true;
      // RouteV2 uses a dedicated wSOL destination. Measure only transfers
      // through that account, excluding the original token account's rent.
      const output = ix.accounts[2]?.toBase58();
      if (output && ix.accounts[4]?.toBase58() === WSOL_MINT) {
        let flow = 0n;
        for (const inner of tx.meta.innerInstructions?.find((group) => group.index === index)?.instructions ?? []) {
          if (
            !("parsed" in inner) ||
            inner.program !== "spl-token" ||
            !["transfer", "transferChecked"].includes(inner.parsed.type)
          )
            continue;
          const info = inner.parsed.info;
          const amount = BigInt(info.tokenAmount?.amount ?? info.amount ?? 0);
          if (info.destination === output) flow += amount;
          if (info.source === output) flow -= amount;
        }
        if (flow > 0n && Number.isSafeInteger(Number(flow))) swapOutput = Number(flow);
      }
    } else if ((id === PUMP_PROGRAM_ID || id === PUMP_AMM_PROGRAM_ID) && ix.data === "ihFZiQrP7CM") {
      closed++; // close_user_volume_accumulator
    } else if (rewards.has(id)) {
      protocol = rewards.get(id);
      kinds.add("reward");
    }
  }
  if (swap) {
    kinds.add("swap");
    assets.push(...sold);
  }
  if (burned) kinds.add("burn");
  if (closed && !swap) kinds.add("claim");
  if (kinds.has("reward")) {
    for (const [mint, balance] of ownerTokens)
      if (balance.raw > 0n) {
        assets.push({ kind: "reward", mint, raw: String(balance.raw), decimals: balance.decimals });
      }
  }
  if (!paidFee && !closed && !burned && !(tokenFee && kinds.has("reward")) && !confirmedHere) return null;
  if (!kinds.size) {
    if (!paidFee) return null;
    kinds.add("claim");
  }
  return {
    signature: sig,
    time: tx.blockTime,
    receivedLamports: postBalances[ownerIndex]! - preBalances[ownerIndex]!,
    closed,
    burned,
    activity: { kinds: [...kinds], protocol, assets, swapOutput },
  };
}

export function mergeClaims(...lists: PortfolioClaim[][]) {
  const bySignature = new Map<string, PortfolioClaim>();
  for (const list of lists)
    for (const row of list) {
      if (row.activity || !bySignature.get(row.signature)?.activity) bySignature.set(row.signature, row);
    }
  return [...bySignature.values()].sort((a, b) => b.time - a.time);
}

export function assetTotals(claims: PortfolioClaim[], kind: Asset["kind"]) {
  const totals = new Map<string, Asset>();
  for (const row of claims)
    for (const asset of row.activity?.assets ?? []) {
      if (asset.kind !== kind) continue;
      const raw = BigInt(totals.get(asset.mint)?.raw ?? "0") + BigInt(asset.raw);
      totals.set(asset.mint, { ...asset, raw: String(raw) });
    }
  return [...totals.values()];
}
