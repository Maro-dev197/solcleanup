import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { parseAddress } from "./address";
import { clampShareBps, FEE_WALLET } from "./config";

export interface Referral {
  wallet: string;
  shareBps: number;
}

export interface ReviewReferral extends Referral {
  code: string;
  minimumLamports: bigint;
}

export function referralKey(owner: PublicKey, ref?: Referral | null, sponsor?: PublicKey) {
  if (!ref || !clampShareBps(ref.shareBps) || ref.wallet === FEE_WALLET) return null;
  const key = parseAddress(ref.wallet);
  return key && key.toBase58() === ref.wallet && PublicKey.isOnCurve(key.toBytes()) &&
    !key.equals(PublicKey.default) && !key.equals(owner) && (!sponsor || !key.equals(sponsor)) ? key : null;
}

// Split the already rounded service fee in its original base units.
export const referralAmount = (fee: bigint, bps: number) => fee * BigInt(clampShareBps(bps)) / 10_000n;

const treasury = new PublicKey(FEE_WALLET);

export function solFeeTransfers(owner: PublicKey, fee: bigint, ref?: ReviewReferral) {
  const transfers: TransactionInstruction[] = [];
  const key = referralKey(owner, ref);
  const share = ref && key ? referralAmount(fee, ref.shareBps) : 0n;
  const pay = ref && key && share > 0n && share >= ref.minimumLamports;
  const service = pay ? fee - share : fee;
  if (service > 0n) transfers.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: treasury, lamports: service }));
  if (pay) transfers.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: key, lamports: share }));
  return { transfers, referralCode: pay ? ref.code : undefined };
}
