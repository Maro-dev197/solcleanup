import { ComputeBudgetProgram, type Connection, PublicKey, StakeProgram, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, unpackAccount,
} from "@solana/spl-token";
import { WSOL_MINT } from "../config";
import { shortAddress } from "../format";
import { accumulatorAddress, nativeCashbackInstruction, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID } from "../pump";
import { type Balance, keyAt, u64, USDC } from "./balances";
import { ORCA, checked, position, tickAddress } from "./orca";
import { pumpBalances } from "./pump";
import { stakeBalances } from "./stake";
import { type Action, requireCheck, sol } from "./transaction";

const memo = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const system = SystemProgram.programId;
const ata = ASSOCIATED_TOKEN_PROGRAM_ID;
const spl = TOKEN_PROGRAM_ID;
const pda = (program: PublicKey, seed: string) => PublicKey.findProgramAddressSync([Buffer.from(seed)], program)[0];
const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const writable = (key: PublicKey) => meta(key, true);
const ix = (programId: PublicKey, hex: string, keys: ReturnType<typeof meta>[]) =>
  new TransactionInstruction({ programId, keys, data: Buffer.from(hex, "hex") });

function claim(owner: PublicKey, title: string, item: Balance, recheck: Action["recheck"]): Action {
  return {
    title, details: [[item.label, item.amount], ["Account", shortAddress(item.account!)]],
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })],
    recheck, credits: [],
  };
}

async function destination(connection: Connection, owner: PublicKey, action: Action, mint: PublicKey) {
  const info = await connection.getAccountInfo(mint, "confirmed");
  requireCheck(info && (info.owner.equals(spl) || info.owner.equals(TOKEN_2022_PROGRAM_ID)));
  const program = info.owner;
  const address = getAssociatedTokenAddressSync(mint, owner, false, program);
  action.instructions.push(createAssociatedTokenAccountIdempotentInstruction(owner, address, owner, mint, program));
  action.credits!.push({ address, mint });
  return { address, program };
}

// Account order and discriminators from pump-public-docs/idl/{pump,pump_amm}.json.
export async function pumpClaim(connection: Connection, owner: PublicKey, swap: boolean, item: Balance) {
  const recheck = async () => {
    const fresh = await pumpBalances(connection, owner, swap);
    requireCheck(fresh.items.some((b) => b.account === item.account && b.amount === item.amount &&
      b.mint === item.mint && b.incentive === item.incentive));
  };
  await recheck();
  const action = claim(owner, swap ? "Claim PumpSwap rewards" : "Claim Pump.fun rewards", item, recheck);
  const id = swap ? PUMP_AMM_PROGRAM_ID : PUMP_PROGRAM_ID;
  const program = new PublicKey(id);
  const user = accumulatorAddress(owner, id);
  const event = [meta(pda(program, "__event_authority")), meta(program)];
  if (!item.mint) {
    requireCheck(!swap && !item.incentive);
    action.instructions.push(nativeCashbackInstruction(owner));
    requireCheck(item.lamports && item.lamports > 0n);
    action.minimumGain = item.lamports;
    return action;
  }
  const mint = new PublicKey(item.mint);
  const dest = await destination(connection, owner, action, mint);
  if (item.incentive) {
    const global = pda(program, "global_volume_accumulator");
    const vault = getAssociatedTokenAddressSync(mint, global, true, dest.program);
    action.instructions.push(ix(program, "1004471ccc01281b", [
      meta(owner), writable(dest.address), meta(global), writable(vault), writable(user), meta(mint),
      meta(dest.program), meta(system), meta(ata), ...event, meta(owner, true, true),
    ]));
  } else {
    requireCheck(item.mint === (swap ? WSOL_MINT : USDC) && dest.program.equals(spl));
    const vault = getAssociatedTokenAddressSync(mint, user, true);
    action.instructions.push(ix(program, swap ? "253a237ebe35e4c5" : "7af3cc415e741d37", [
      writable(owner), writable(user), meta(mint), meta(spl), ...(!swap ? [meta(ata)] : []),
      writable(vault), writable(dest.address), meta(system), ...event,
    ]));
  }
  return action;
}

export async function withdrawStake(connection: Connection, owner: PublicKey, item: Balance) {
  const stakePubkey = new PublicKey(item.account!);
  const data = await connection.getAccountInfo(stakePubkey, "confirmed");
  requireCheck(data && data.owner.equals(StakeProgram.programId) && Number.isSafeInteger(data.lamports) && sol(data.lamports) === item.amount);
  const recheck = async () => {
    const fresh = await stakeBalances(connection, owner);
    requireCheck(fresh.items.some((b) => b.account === item.account && b.amount === item.amount));
  };
  await recheck();
  const action = claim(owner, "Withdraw inactive stake", item, recheck);
  action.details.push(["Full withdrawal", "Includes principal and closes this stake account"]);
  action.minimumGain = BigInt(data.lamports);
  action.instructions.push(...StakeProgram.withdraw({ stakePubkey, authorizedPubkey: owner, toPubkey: owner, lamports: data.lamports }).instructions);
  return action;
}

// Standard Whirlpool positions. Always pay to the signer's canonical token accounts.
export async function harvest(connection: Connection, owner: PublicKey, item: Balance, positionToken: PublicKey) {
  const address = new PublicKey(item.account!);
  const readPosition = async () => {
    const [pos, proof] = await connection.getMultipleAccountsInfo([address, positionToken], "confirmed");
    requireCheck(proof && (proof.owner.equals(spl) || proof.owner.equals(TOKEN_2022_PROGRAM_ID)));
    const token = unpackAccount(positionToken, proof, proof.owner);
    requireCheck(token.owner.equals(owner) && token.amount === 1n);
    requireCheck(PublicKey.findProgramAddressSync([Buffer.from("position"), token.mint.toBuffer()], ORCA)[0].equals(address));
    return position(pos ?? undefined, token.mint.toBase58());
  };
  const data = await readPosition();
  const pool = keyAt(data, 8);
  const state = checked(await connection.getAccountInfo(pool, "confirmed") ?? undefined, "3f95d10ce1806309", 653);
  const index = item.rewardIndex;
  const action = claim(owner, index === undefined ? "Collect Orca fees" : "Harvest Orca rewards", item, async () => {
    const fresh = await readPosition();
    requireCheck(fresh.subarray(8, 96).equals(data.subarray(8, 96)));
  });
  if (u64(data, 72) || u64(data, 80)) {
    const tick = (offset: number) => new PublicKey(tickAddress(pool.toBase58(), data.readInt32LE(offset), state.readUInt16LE(41)).address);
    action.instructions.push(ix(ORCA, "9ae6fa0decd14bdf", [writable(pool), writable(address), meta(tick(88)), meta(tick(92))]));
  }
  const base = [meta(pool), meta(owner, false, true), writable(address), meta(positionToken)];
  if (index === undefined) {
    const a = keyAt(state, 101), b = keyAt(state, 181);
    requireCheck(item.mint === a.toBase58() || item.mint === b.toBase58());
    const first = await destination(connection, owner, action, a);
    const second = await destination(connection, owner, action, b);
    action.instructions.push(ix(ORCA, "cf755fbfe5b4e20f00", [
      ...base, meta(a), meta(b), writable(first.address), writable(keyAt(state, 133)),
      writable(second.address), writable(keyAt(state, 213)), meta(first.program), meta(second.program), meta(memo),
    ]));
  } else {
    requireCheck(Number.isInteger(index) && index >= 0 && index < 3);
    const offset = 269 + index * 128;
    const mint = keyAt(state, offset);
    requireCheck(mint.toBase58() === item.mint);
    const dest = await destination(connection, owner, action, mint);
    action.instructions.push(ix(ORCA, "b16b25b4a01331d1" + "0" + index + "00", [
      ...base, writable(dest.address), meta(mint), writable(keyAt(state, offset + 32)), meta(dest.program), meta(memo),
    ]));
  }
  return action;
}
