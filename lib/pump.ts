/**
 * pump.fun reward accounts ("user volume accumulators").
 *
 * pump.fun and PumpSwap each create one account per wallet the first time it
 * trades there, paid for by the wallet. It tracks volume, PUMP token
 * incentives and cashback, and holds ~0.00135 SOL of rent. The program's own
 * close_user_volume_accumulator instruction (user = signer) closes it and
 * returns the lamports to the user; pump.fun re-creates it on the next trade.
 *
 * Safety: an account is only closable when nothing is left to claim in it:
 *   - no PUMP incentives pending (needs_claim false, total_unclaimed_tokens 0),
 *   - no volume counted toward the current period (current_sol_volume 0),
 *   - no unclaimed cashback (cashback_earned <= total_cashback_claimed, and the
 *     same for pump.fun's stable cashback),
 *   - PumpSwap only: the accumulator's own wrapped-SOL cashback account is empty.
 * Anything else is shown but can't be selected. Layout and instruction from the
 * official IDLs: github.com/pump-fun/pump-public-docs (idl/pump.json, idl/pump_amm.json).
 */
import { type Connection, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { USDC, u64 as readAmount } from "./discover/balances";
import { TOKEN_PROGRAM_ID, WSOL_MINT } from "./config";

export const PUMP_PROGRAM_ID = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const PUMP_AMM_PROGRAM_ID = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";

interface PumpProgram {
  id: string;
  label: string;
  /** Bytes the layout below needs (the live accounts are larger; the rest is unused). */
  minLength: number;
  stableCashback: boolean;
  wsolCashbackAccount: boolean;
}

export const PUMP_PROGRAMS: PumpProgram[] = [
  { id: PUMP_PROGRAM_ID, label: "pump.fun", minLength: 106, stableCashback: true, wsolCashbackAccount: false },
  { id: PUMP_AMM_PROGRAM_ID, label: "PumpSwap", minLength: 90, stableCashback: false, wsolCashbackAccount: true },
];

/** Anchor discriminators from the IDLs. */
const ACCUMULATOR_DISCRIMINATOR = Buffer.from([86, 255, 112, 14, 102, 53, 154, 250]);
const CLOSE_DISCRIMINATOR = Buffer.from([249, 69, 164, 218, 150, 103, 84, 138]);

export interface PumpRewardInfo {
  programId: string;
  /** Only eligible when this exact SOL payout precedes the close in the same transaction. */
  cashbackLamports?: number;
  /** "pump.fun" or "PumpSwap". */
  label: string;
}

export interface PumpRewardAccount {
  address: string;
  lamports: number;
  info: PumpRewardInfo;
  /** Why it can't be closed; empty when it can. */
  reasons: string[];
}

export const accumulatorAddress = (owner: PublicKey, programId: string) =>
  PublicKey.findProgramAddressSync([Buffer.from("user_volume_accumulator"), owner.toBuffer()], new PublicKey(programId))[0];

const eventAuthority = (programId: string) =>
  PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], new PublicKey(programId))[0];

const wsolCashbackAddress = (accumulator: PublicKey) =>
  getAssociatedTokenAddressSync(new PublicKey(WSOL_MINT), accumulator, true, new PublicKey(TOKEN_PROGRAM_ID));

export function validateAccumulator(data: Buffer, accountOwner: string, owner: PublicKey, program: PumpProgram): string | null {
  if (accountOwner !== program.id) return "Not a pump.fun account";
  if (data.length < program.minLength || !data.subarray(0, 8).equals(ACCUMULATOR_DISCRIMINATOR)) return "Unrecognised pump.fun account";
  if (!new PublicKey(data.subarray(8, 40)).equals(owner)) return "Belongs to another wallet";
  return null;
}

// Some Pump.fun PDAs have a valid discriminator but every field, including
// the user, is unset. This is never proof of ownership for a close.
export function blankPumpAccumulator(data: Buffer, accountOwner: string) {
  return accountOwner === PUMP_PROGRAM_ID && data.length === 137 &&
    data.subarray(0, 8).equals(ACCUMULATOR_DISCRIMINATOR) && data.subarray(8).every(b => b === 0);
}

/**
 * Reasons this accumulator must not be closed (empty array = safe to close).
 * `wsolCashback` is the raw balance of PumpSwap's cashback token account
 * (0 or null when it doesn't exist).
 */
export function pumpCloseBlockers(
  data: Buffer,
  accountOwner: string,
  owner: PublicKey,
  program: PumpProgram,
  wsolCashback: bigint | null,
  nativeClaim = 0n,
): string[] {
  if (blankPumpAccumulator(data, accountOwner)) return ["Pump.fun user field is unset. Account protected."];
  const invalid = validateAccumulator(data, accountOwner, owner, program);
  if (invalid) return [invalid];
  const u64 = (o: number) => readAmount(data, o);
  const reasons: string[] = [];
  if (data[40] !== 0 || u64(41) !== BigInt(0)) reasons.push(`Unclaimed PUMP rewards: claim them in Rewards first`);
  if (u64(57) !== BigInt(0)) reasons.push(`Trading volume still counting toward ${program.label} rewards`);
  if (u64(74) > u64(82) + nativeClaim) reasons.push(`Unclaimed cashback: claim it in Rewards first`);
  if (program.stableCashback && u64(90) > u64(98)) reasons.push(`Unclaimed cashback: claim it in Rewards first`);
  if (program.wsolCashbackAccount && wsolCashback !== null && wsolCashback > BigInt(0)) {
    reasons.push(`Unclaimed cashback: claim it in Rewards first`);
  }
  return [...new Set(reasons)];
}

/** Read the wallet's pump.fun and PumpSwap reward accounts, if any. */
export async function fetchPumpRewards(connection: Connection, owner: PublicKey): Promise<PumpRewardAccount[]> {
  const pdas = PUMP_PROGRAMS.map((p) => accumulatorAddress(owner, p.id));
  const ammIndex = PUMP_PROGRAMS.findIndex((p) => p.wsolCashbackAccount);
  const wsolAccount = wsolCashbackAddress(pdas[ammIndex]!);
  const pumpIndex = PUMP_PROGRAMS.findIndex((p) => p.stableCashback);
  const stableAccount = getAssociatedTokenAddressSync(new PublicKey(USDC), pdas[pumpIndex]!, true);
  const infos = await connection.getMultipleAccountsInfo([...pdas, wsolAccount, stableAccount], "confirmed");
  const pump = infos[pumpIndex];
  const reserve = pump ? await connection.getMinimumBalanceForRentExemption(pump.data.length, "confirmed").catch(() => 0) : 0;
  const usdc = infos[PUMP_PROGRAMS.length + 1];
  const wsolInfo = infos[PUMP_PROGRAMS.length];
  // SPL token account: amount is a u64 at offset 64.
  const wsolBalance = wsolInfo && wsolInfo.data.length >= 72 ? readAmount(wsolInfo.data, 64) : null;

  const out: PumpRewardAccount[] = [];
  PUMP_PROGRAMS.forEach((program, i) => {
    const info = infos[i];
    if (!info) return;
    const data = Buffer.from(info.data);
    const reasons = pumpCloseBlockers(data, info.owner.toBase58(), owner, program, wsolBalance);
    // Keep the standalone close blocked. Only the exact native claim can
    // release this reserve, and only if no other blocker would remain.
    let cashbackLamports: number | undefined;
    if (i === pumpIndex) {
      const stablePending = !!usdc && (usdc.data.length < 72 || readAmount(usdc.data, 64) > 0n);
      if (!(reserve > 0) || !Number.isSafeInteger(info.lamports)) reasons.push("Unable to verify the rent reserve");
      else if (info.lamports > reserve || stablePending) {
        reasons.push("Unclaimed cashback: claim it in Rewards first");
        const excess = info.lamports - reserve;
        if (!stablePending && excess > 0 &&
            !pumpCloseBlockers(data, info.owner.toBase58(), owner, program, null, BigInt(excess)).length) {
          cashbackLamports = excess;
        }
      }
    } else if (wsolInfo && wsolBalance === null) reasons.push("Unable to verify cashback");
    out.push({
      address: pdas[i]!.toBase58(),
      lamports: info.lamports,
      info: { programId: program.id, label: program.label, cashbackLamports },
      reasons: [...new Set(reasons)],
    });
  });
  return out;
}

/**
 * Re-check, right before signing, that each selected reward account can still
 * be closed. Returns a reason per account that no longer can.
 */
export async function recheckPumpRewards(connection: Connection, owner: PublicKey, accounts: { address: string; lamports: number; pump?: PumpRewardInfo }[]): Promise<Map<string, string>> {
  const problems = new Map<string, string>();
  if (accounts.length === 0) return problems;
  const fresh = await fetchPumpRewards(connection, owner);
  for (const { address, lamports, pump } of accounts) {
    const now = fresh.find((f) => f.address === address);
    if (!now) problems.set(address, "Account no longer exists (already closed?)");
    else if (pump?.cashbackLamports) {
      if (now.info.cashbackLamports !== pump.cashbackLamports || now.lamports !== lamports + pump.cashbackLamports)
        problems.set(address, "Pump.fun rewards changed. Scan again.");
    } else if (now.reasons.length > 0) problems.set(address, now.reasons[0]!);
  }
  return problems;
}

export const nativeCreatorVault = (owner: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("creator-vault"), owner.toBuffer()], new PublicKey(PUMP_PROGRAM_ID))[0];

export function nativeCashbackInstruction(owner: PublicKey) {
  return nativeRewardInstruction(owner, "pump");
}

export function nativeRewardInstruction(owner: PublicKey, source: "pump" | "pumpCreator") {
  const creator = source === "pumpCreator";
  const programId = new PublicKey(PUMP_PROGRAM_ID);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: false, isWritable: true },
      { pubkey: creator ? nativeCreatorVault(owner) : accumulatorAddress(owner, PUMP_PROGRAM_ID), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: eventAuthority(PUMP_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(creator ? "1416567bc61cdb84" : "253a237ebe35e4c5", "hex"),
  });
}

/** pump.fun's close_user_volume_accumulator: closes the account, lamports to the user. */
export function createClosePumpRewardsInstruction(owner: PublicKey, address: string, info: PumpRewardInfo): TransactionInstruction {
  const program = PUMP_PROGRAMS.find((p) => p.id === info.programId);
  if (!program) throw new Error("Unknown pump.fun program");
  const accumulator = accumulatorAddress(owner, program.id);
  if (accumulator.toBase58() !== address) throw new Error("pump.fun account does not belong to this wallet");
  const programId = new PublicKey(program.id);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: accumulator, isSigner: false, isWritable: true },
      { pubkey: eventAuthority(program.id), isSigner: false, isWritable: false },
      { pubkey: programId, isSigner: false, isWritable: false },
    ],
    data: CLOSE_DISCRIMINATOR,
  });
}
