import { type Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, unpackAccount } from "@solana/spl-token";
import { PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID } from "../pump";
import { WSOL_MINT } from "../config";
import { shortAddress } from "../format";
import { type Balance, type Result, tokenBalances, USDC } from "./balances";
import { events, instruction, payout, pda, ro, rw, signer } from "./collect";
import { type Action, requireCheck, sol } from "./transaction";

export const launchLab = new PublicKey("LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj");
const pump = new PublicKey(PUMP_PROGRAM_ID);
const swap = new PublicKey(PUMP_AMM_PROGRAM_ID);
export const creatorSources = ["pumpCreator", "swapCreator", "launchLab"] as const;
export type CreatorSource = typeof creatorSources[number];
const labels = { pumpCreator: "Pump.fun creator fees", swapCreator: "PumpSwap creator fees", launchLab: "LaunchLab creator fees" };

// Direct creator vaults only. Shared-fee vaults require separate shareholder proofs.
// pump-fun/pump-public-docs/idl and raydium-sdk-V2/src/raydium/launchpad/{pda,instrument}.ts
export function creatorVaults(owner: PublicKey) {
  const creator = pda(pump, "creator-vault", owner);
  const authority = pda(swap, "creator_vault", owner);
  const launchAuthority = pda(launchLab, "creator_fee_vault_auth_seed");
  const quotes = [new PublicKey(WSOL_MINT), new PublicKey(USDC)];
  return [
    { source: "pumpCreator", address: creator, authority: creator, mint: null },
    { source: "pumpCreator", address: getAssociatedTokenAddressSync(quotes[1]!, creator, true), authority: creator, mint: quotes[1]! },
    ...quotes.map((mint) => ({ source: "swapCreator" as const, address: getAssociatedTokenAddressSync(mint, authority, true), authority, mint })),
    ...quotes.flatMap((mint) => [pda(launchLab, "creator_fee_vault_seed", owner, mint), pda(launchLab, owner, mint)]
      .map((address) => ({ source: "launchLab" as const, address, authority: launchAuthority, mint }))),
  ] as const;
}

export async function creatorBalances(connection: Connection, owner: PublicKey) {
  const vaults = creatorVaults(owner);
  const infos = await connection.getMultipleAccountsInfo(vaults.map((v) => v.address), "confirmed");
  const results: Record<CreatorSource, Result> = { pumpCreator: { items: [] }, swapCreator: { items: [] }, launchLab: { items: [] } };
  for (const [i, { source, address, authority, mint }] of vaults.entries()) {
    const info = infos[i];
    if (!info) continue;
    const account = address.toBase58();
    const result = results[source];
    const label = labels[source];
    try {
      if (!mint) {
        requireCheck(info.owner.equals(SystemProgram.programId) && info.data.length === 0 && Number.isSafeInteger(info.lamports));
        const reserve = await connection.getMinimumBalanceForRentExemption(0, "confirmed");
        requireCheck(reserve > 0);
        const lamports = BigInt(info.lamports - reserve);
        if (lamports > 0n) result.items.push({ label, account, lamports, amount: sol(lamports) });
      } else {
        const vault = unpackAccount(address, info);
        // The legacy LaunchLab seed can also identify a platform vault.
        if (source === "launchLab" && !vault.owner.equals(authority)) continue;
        requireCheck(vault.isInitialized && !vault.isFrozen && vault.owner.equals(authority) && vault.mint.equals(mint));
        if (vault.amount) result.items.push(...await tokenBalances(connection, [{ label, account, mint: mint.toBase58(), raw: vault.amount }]));
      }
    } catch {
      result.warning = "A creator vault couldn’t be verified.";
    }
  }
  return results;
}

export async function creatorClaim(connection: Connection, owner: PublicKey, source: CreatorSource, item: Balance): Promise<Action> {
  const vault = creatorVaults(owner).find((v) => v.source === source && v.address.toBase58() === item.account && v.mint?.toBase58() === item.mint);
  requireCheck(vault);
  const recheck = async () => {
    const fresh = (await creatorBalances(connection, owner))[source].items.find((b) => b.account === item.account && b.mint === item.mint);
    requireCheck(fresh && (fresh.raw ?? fresh.lamports ?? 0n) >= (item.raw ?? item.lamports ?? 0n));
  };
  await recheck();
  const { address, authority, mint } = vault;
  const title = "Claim " + labels[source];
  const details: Action["details"] = [[labels[source], item.amount], ["Creator vault", shortAddress(address.toBase58())]];
  const system = ro(SystemProgram.programId);
  const ata = ro(ASSOCIATED_TOKEN_PROGRAM_ID);
  if (!mint) {
    requireCheck(source === "pumpCreator" && item.lamports && item.lamports > 0n);
    return { title, details, minimumGain: item.lamports, recheck, pumpCreator: { vault: address, gross: item.lamports },
      instructions: [instruction(pump, "1416567bc61cdb84", [rw(owner), rw(address), system, ...events(pump)])] };
  }
  requireCheck(item.raw && item.raw > 0n);
  const action = await payout(connection, owner, title, [mint], recheck, (dest) => {
    requireCheck(dest[0] && dest[0].program.equals(TOKEN_PROGRAM_ID));
    const recipient = rw(dest[0].address);
    const token = ro(TOKEN_PROGRAM_ID);
    if (source === "launchLab") return instruction(launchLab, "1a618acb84ab8dfc", [
      { ...signer(owner), isWritable: true }, ro(authority), rw(address), recipient, ro(mint), token, system, ata,
    ]);
    if (source === "swapCreator") return instruction(swap, "a039592ab58b2b42", [
      ro(mint), token, ro(owner), ro(authority), rw(address), recipient, ...events(swap),
    ]);
    return instruction(pump, "cf118af204221338", [
      rw(owner), recipient, rw(authority), rw(address), ro(mint), token, ata, system, ...events(pump),
    ]);
  });
  action.details = details;
  action.credits![0]!.minimum = item.raw;
  return action;
}
