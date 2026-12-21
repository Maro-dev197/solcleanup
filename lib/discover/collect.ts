import { ComputeBudgetProgram, type Connection, PublicKey, TransactionInstruction, type AccountMeta, type AccountInfo } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackAccount } from "@solana/spl-token";
import { accounts, type Balance, type Result, tokenBalances } from "./balances";
import { type Action, estimateCredits, requireCheck } from "./transaction";

export const memoProgram = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const pda = (program: PublicKey, ...seeds: (Buffer | string | PublicKey)[]) =>
  PublicKey.findProgramAddressSync(seeds.map((s) => s instanceof PublicKey ? s.toBuffer() : Buffer.from(s)), program)[0];
export const ro = (pubkey: PublicKey): AccountMeta => ({ pubkey, isWritable: false, isSigner: false });
export const rw = (pubkey: PublicKey): AccountMeta => ({ ...ro(pubkey), isWritable: true });
export const signer = (key: PublicKey) => ({ ...ro(key), isSigner: true });
export const events = (program: PublicKey) => [ro(pda(program, "__event_authority")), ro(program)];
export const instruction = (programId: PublicKey, hex: string, keys: AccountMeta[], args = Buffer.alloc(0)) =>
  new TransactionInstruction({ programId, data: Buffer.concat([Buffer.from(hex, "hex"), args]), keys });

export function checkedData(info: AccountInfo<Buffer> | null | undefined, program: PublicKey, tag: string, size: number) {
  requireCheck(info && info.owner.equals(program) && info.data.length >= size && info.data.subarray(0, 8).equals(Buffer.from(tag, "hex")));
  return info.data;
}

export type Harvest = {
  id: string;
  account: PublicKey;
  label: string;
  build: () => Promise<Action>;
};
export type Discovery = { positionMints?: string[]; plans: Harvest[]; incomplete?: boolean };

// Build only known collection instructions. Receiving accounts are always derived locally.
export async function payout(connection: Connection, owner: PublicKey, title: string, mints: PublicKey[],
  recheck: Action["recheck"], build: (dest: { address: PublicKey; program: PublicKey }[]) => TransactionInstruction): Promise<Action> {
  const infos = await accounts(connection, mints.map((mint) => mint.toBase58()));
  const instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units: 900000 })];
  const credits: NonNullable<Action["credits"]> = [];
  const dest = mints.map((mint) => {
    const info = infos.get(mint.toBase58());
    requireCheck(info && (info.owner.equals(TOKEN_PROGRAM_ID) || info.owner.equals(TOKEN_2022_PROGRAM_ID)) &&
      info.data.length >= 82 && info.data[45] === 1);
    const program = info.owner;
    const address = getAssociatedTokenAddressSync(mint, owner, false, program);
    if (!credits.some((c) => c.address.equals(address))) {
      credits.push({ address, mint });
      instructions.push(createAssociatedTokenAccountIdempotentInstruction(owner, address, owner, mint, program));
    }
    return { address, program };
  });
  instructions.push(build(dest));
  return { title, instructions, credits, recheck, details: [] };
}

export function verifyNft(connection: Connection, owner: PublicKey, mint: PublicKey, proof: PublicKey) {
  return async () => {
    const info = await connection.getAccountInfo(proof, "confirmed");
    requireCheck(info && (info.owner.equals(TOKEN_PROGRAM_ID) || info.owner.equals(TOKEN_2022_PROGRAM_ID)));
    const token = unpackAccount(proof, info, info.owner);
    requireCheck(token.isInitialized && token.mint.equals(mint) && token.amount === 1n && token.owner.equals(owner));
  };
}

// One simulation per atomic claim, never a signature or broadcast. Deduplicate payouts
// when a pool also pays farming rewards in one of its own tokens.
export async function quoteHarvests(connection: Connection, owner: PublicKey, discovery: Discovery): Promise<Result> {
  const { plans } = discovery;
  const result: Result = { items: [] };
  if (discovery.positionMints) result.positionMints = discovery.positionMints;
  const deadline = Date.now() + 15000;
  const warning = "Some positions couldn’t be simulated. Check available SOL for account deposits and try again.";
  if (discovery.incomplete) result.warning = "Some positions could not be verified. Only verified amounts are included.";
  if (!plans.length) return result;
  // Only the short read-only scan shares a blockhash. Review and approval fetch fresh fees and blocks.
  const block = await connection.getLatestBlockhash("confirmed");
  for (let i = 0; i < plans.length; i += 2) {
    if (Date.now() > deadline) { result.warning = warning; break; }
    const batch = await Promise.allSettled(plans.slice(i, i + 2).map(async (plan) => {
      const action = await plan.build();
      const deltas = await estimateCredits(connection, owner, action, block);
      const tokens = deltas.flatMap((raw, index) => raw > 0n ? [{
        raw, account: plan.account.toBase58(), mint: action.credits![index]!.mint.toBase58(), label: plan.label,
      }] : []);
      return (await tokenBalances(connection, tokens)).map((item) => ({ ...item, harvestId: plan.id }));
    }));
    for (const entry of batch) {
      if (entry.status === "fulfilled") result.items.push(...entry.value);
      else result.warning = warning;
    }
  }
  return result;
}

export async function reviewHarvest(discovery: Discovery, items: Balance[]) {
  const first = items[0];
  const plan = discovery.plans.find((p) => p.id === first?.harvestId);
  requireCheck(plan && first && first.account === plan.account.toBase58());
  const action = await plan.build();
  await action.recheck();
  action.details.push(["Position", first.account]);
  for (const item of items) {
    const credit = action.credits?.find((c) => c.mint.toBase58() === item.mint);
    requireCheck(item.account === first.account && item.harvestId === plan.id && credit && item.raw && item.raw > 0n && !credit.minimum);
    credit.minimum = item.raw;
    action.details.push([plan.label, item.amount], ["Reward mint", credit.mint.toBase58()]);
  }
  return action;
}
