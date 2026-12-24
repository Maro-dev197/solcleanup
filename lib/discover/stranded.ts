import {
  ACCOUNT_SIZE, AccountType, MINT_SIZE, MULTISIG_SIZE, NATIVE_MINT, NATIVE_MINT_2022,
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, unpackAccount, unpackMint, unpackMultisig,
} from "@solana/spl-token";
import { type AccountInfo, type Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { FEE_PERCENT_LABEL, FEE_WALLET } from "../config";
import { type ReviewReferral, solFeeTransfers } from "../feeSplit";
import { recoveryQuote, rentFloor, type Stranded } from "../excess";
import { type Action, requireCheck, ReviewError, sol } from "./transaction";

export interface Inspection {
  address: string;
  program: string;
  kind: "Mint" | "Token account" | "Multisig";
  authority: string | null;
  balance: number;
  reserve: number;
  excess: number;
  mint?: string;
  native?: boolean;
  freezeAuthority?: string | null;
  supply?: string;
  decimals?: number;
  multisig?: { required: number; signers: string[] };
}

function multisig(key: PublicKey, info: AccountInfo<Buffer>) {
  const group = unpackMultisig(key, info, info.owner);
  requireCheck(group.isInitialized && group.m >= 1 && group.m <= group.n && group.n <= 11, "Invalid SPL multisig.");
  const signers = [group.signer1, group.signer2, group.signer3, group.signer4, group.signer5, group.signer6,
    group.signer7, group.signer8, group.signer9, group.signer10, group.signer11];
  return { required: group.m, signers: signers.slice(0, group.n).map((s) => s.toBase58()) };
}

export async function inspectAddress(connection: Connection, key: PublicKey): Promise<Inspection | null> {
  const info = await connection.getAccountInfo(key, "confirmed");
  if (!info || !(info.owner.equals(TOKEN_PROGRAM_ID) || info.owner.equals(TOKEN_2022_PROGRAM_ID))) return null;
  return inspectSource(connection, key, info);
}

// Gasless review passes the account from the same snapshot as the fee payer.
export async function inspectSource(connection: Connection, key: PublicKey, info: AccountInfo<Buffer>): Promise<Inspection> {
  const { owner: program, data, lamports: balance } = info;
  requireCheck(program.equals(TOKEN_PROGRAM_ID) || program.equals(TOKEN_2022_PROGRAM_ID));
  requireCheck(!info.executable && Number.isSafeInteger(balance) && balance >= 0, "Cannot verify the SOL balance.");
  const address = key.toBase58();
  const type = program.equals(TOKEN_2022_PROGRAM_ID) && data.length > ACCOUNT_SIZE ? data[ACCOUNT_SIZE] : undefined;
  const base = { address, balance, program: program.toBase58() };
  let account: Omit<Inspection, "reserve" | "excess">;
  if (data.length === MULTISIG_SIZE) {
    account = { ...base, kind: "Multisig", authority: address, multisig: multisig(key, info) };
  } else if (data.length === MINT_SIZE || type === AccountType.Mint) {
    const mint = unpackMint(key, info, program);
    requireCheck(mint.isInitialized, "The mint is uninitialized.");
    account = { ...base, kind: "Mint", authority: mint.mintAuthority?.toBase58() ?? null,
      freezeAuthority: mint.freezeAuthority?.toBase58() ?? null, supply: String(mint.supply), decimals: mint.decimals };
  } else if (data.length === ACCOUNT_SIZE || type === AccountType.Account) {
    const token = unpackAccount(key, info, program);
    requireCheck(token.isInitialized && [1, 2].includes(data[108]!), "The token account is uninitialized.");
    account = { ...base, kind: "Token account", authority: token.owner.toBase58(), mint: token.mint.toBase58(),
      native: token.isNative || token.mint.equals(NATIVE_MINT) || token.mint.equals(NATIVE_MINT_2022) };
  } else {
    throw new ReviewError("This token account layout is unsupported.");
  }
  const reserve = await rentFloor(connection, data.length).catch(() => {
    throw new ReviewError("Couldn’t verify the rent minimum. Please try again.");
  });
  const excess = account.native ? 0 : Math.max(0, balance - reserve);
  if (excess && account.authority && account.authority !== address) {
    const authority = new PublicKey(account.authority);
    const signer = await connection.getAccountInfo(authority, "confirmed");
    if (signer?.owner.equals(program) && signer.data.length === MULTISIG_SIZE) {
      account.multisig = multisig(authority, signer);
    }
  }
  return { ...account, reserve, excess };
}

export function directAuthority(item: Inspection) {
  return item.excess > 0 && !item.native && !item.multisig && item.kind !== "Multisig" &&
    item.authority !== null && item.address !== item.authority && PublicKey.isOnCurve(item.authority);
}

export function withdrawExcess(source: PublicKey, owner: PublicKey, programId: PublicKey) {
  // Both SPL token programs use opcode 38. There is no amount parameter.
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([38]),
  });
}

export type Recovery = Inspection | Stranded["items"][number];

export async function buildRecovery(connection: Connection, owner: PublicKey, item: Recovery, referral?: ReviewReferral): Promise<Action> {
  const source = new PublicKey(item.address);
  const destination = owner.toBase58();
  const verify = async () => {
    const live = await inspectAddress(connection, source);
    requireCheck(live && directAuthority(live) && live.authority === destination,
      "Only the current signing authority can recover this SOL.");
    requireCheck(live.kind === item.kind && live.excess === item.excess && live.balance === item.balance);
    if ("authority" in item) requireCheck(item.authority === destination && live.program === item.program &&
      live.mint === item.mint && live.reserve === item.reserve);
    return live;
  };
  const initial = await verify();
  const recheck = async () => {
    const live = await verify();
    requireCheck(live.program === initial.program && live.mint === initial.mint);
  };
  const withdraw = withdrawExcess(source, owner, new PublicKey(initial.program));
  const { fee, net } = recoveryQuote(item.excess);
  const { transfers, referralCode } = solFeeTransfers(owner, fee, referral);
  return {
    kind: "stranded",
    title: "Recover stranded SOL",
    feeDetails: fee > 0n ? [["Stranded SOL · " + FEE_PERCENT_LABEL, sol(fee)]] : [],
    details: [["Excess SOL", sol(item.excess)],
      ["Rent left in account", sol(initial.reserve)], [item.kind, item.address], ["Destination", destination],
      ["Fee wallet", FEE_WALLET],
      ...(referralCode && referral ? [["Referrer", referral.wallet] as [string, string]] : [])],
    instructions: [withdraw, ...transfers], referralCode, minimumGain: net, requirePositiveNet: true, recheck,
  };
}
