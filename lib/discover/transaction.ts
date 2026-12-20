import {
  type AddressLookupTableAccount, type BlockhashWithExpiryBlockHeight, type Connection, type Keypair, type PublicKey,
  type TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { sendAndConfirm, type SigningWallet } from "../close";
import { signBatch, signReviewed, type FeeQuote } from "../walletBatch";
import { computeIssue, explicitLimit, reviewBudget, sizeIssue, V0_PACKET_BYTES } from "../walletBudget";
import { type Balance, units } from "./balances";

export const sol = (amount: number | bigint) => units(BigInt(amount), 9) + " SOL";
export class ReviewError extends Error {}
export function requireCheck(ok: unknown, message = "The account changed. Scan again before continuing."): asserts ok {
  if (!ok) throw new ReviewError(message);
}

export interface Action {
  kind?: "stranded";
  title: string;
  details: [string, string][];
  instructions: TransactionInstruction[];
  tables?: AddressLookupTableAccount[];
  signer?: Keypair;
  expires?: number;
  swapRentLamports?: number;
  recheck: () => Promise<void>;
  rentFee?: number;
  // Number of rent sources touched by a close operation, including NFT metadata.
  closeCount?: number;
  rewardFees?: Balance[];
  minimumGain?: bigint;
  requirePositiveNet?: boolean;
  // A token reward must actually credit an account held by the reviewed wallet.
  credits?: { address: PublicKey; mint: PublicKey; minimum?: bigint }[];
}

export interface Preview {
  action: Action;
  fee: number;
  change: number;
}

async function simulateAction(connection: Connection, owner: PublicKey, action: Action,
  block?: BlockhashWithExpiryBlockHeight, discovery = false) {
  requireCheck(!action.expires || Date.now() < action.expires, "The quote expired. Review a fresh quote.");
  const credits = action.credits ?? [];
  const [{ blockhash, lastValidBlockHeight }, before] = await Promise.all([
    block ?? connection.getLatestBlockhash("confirmed"),
    connection.getMultipleAccountsInfo([owner, ...credits.map((c) => c.address)], "confirmed"),
  ]);
  const balance = before[0]?.lamports ?? 0;
  requireCheck(Number.isSafeInteger(balance) && balance > 0, "Add SOL to this wallet to pay network fees.");
  const instructions = discovery ? action.instructions : reviewBudget(action.instructions);
  const msg = new TransactionMessage({ payerKey: owner, recentBlockhash: blockhash, instructions })
    .compileToV0Message(action.tables);
  const tx = new VersionedTransaction(msg);
  if (discovery) {
    requireCheck(tx.serialize().length <= V0_PACKET_BYTES, "This route is too large.");
  } else {
    const issue = sizeIssue(tx, action.closeCount);
    if (issue) throw new ReviewError(issue + " Leave this operation unselected or request a fresh route.");
  }
  const [cost, simulation] = await Promise.all([
    discovery ? undefined : connection.getFeeForMessage(msg, "confirmed"),
    connection.simulateTransaction(tx, {
      commitment: "confirmed", sigVerify: false,
      accounts: { encoding: "base64", addresses: [owner, ...credits.map((c) => c.address)].map((a) => a.toBase58()) },
    }),
  ]);
  const fee = cost?.value;
  const after = simulation.value.accounts;
  requireCheck(!simulation.value.err && after?.[0],
    "Simulation failed. Check available SOL for fees and account deposits, then scan again.");
  const limit = explicitLimit(instructions);
  if (!discovery && limit !== undefined) {
    const issue = computeIssue(limit, simulation.value.unitsConsumed, action.closeCount);
    if (issue) throw new ReviewError(issue);
  }
  const change = after[0].lamports - balance;
  requireCheck(Number.isSafeInteger(change));
  if (action.minimumGain !== undefined) {
    requireCheck(fee != null);
    requireCheck(BigInt(change + fee) >= action.minimumGain, "The simulated return is below the reviewed minimum.");
  }
  const deltas = credits.map(({ mint, minimum }, i) => {
    const next = after[i + 1];
    requireCheck(next?.data[0], "Couldn’t verify the reward destination.");
    const data = Buffer.from(next.data[0], "base64");
    const old = before[i + 1]?.data;
    const raw = (d: Buffer) => {
      requireCheck(d.length >= 165 && mint.toBuffer().equals(d.subarray(0, 32)) && owner.toBuffer().equals(d.subarray(32, 64)),
        "The reward account does not belong to this wallet.");
      return new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(64, true);
    };
    const delta = raw(data) - (old ? raw(old) : 0n);
    requireCheck(delta >= (minimum ?? 0n), "The simulated reward decreased. Scan again.");
    return delta;
  });
  return { tx, fee, change, action, lastValidBlockHeight, deltas };
}

// Read-only discovery needs to distinguish a successful zero harvest from a failed RPC.
export async function estimateCredits(connection: Connection, owner: PublicKey, action: Action, block: BlockhashWithExpiryBlockHeight) {
  return (await simulateAction(connection, owner, action, block, true)).deltas;
}

export async function simulate(connection: Connection, owner: PublicKey, action: Action, block?: BlockhashWithExpiryBlockHeight) {
  const result = await simulateAction(connection, owner, action, block);
  requireCheck(!result.deltas.length || result.deltas.some((amount) => amount > 0n),
    "No reward reached this wallet in simulation. Scan again.");
  requireCheck(result.fee != null, "Unable to verify the network fee. Review again.");
  if (action.swapRentLamports !== undefined) {
    requireCheck(action.minimumGain !== undefined &&
      action.minimumGain - BigInt(action.swapRentLamports) > BigInt(result.fee),
      "The minimum swap proceeds wouldn’t cover the network fee. This token stays in your wallet.");
  }
  requireCheck(!action.requirePositiveNet || result.change > 0,
    "The network fee would use up the recovered SOL. Leave this balance in place.");
  return { ...result, fee: result.fee };
}

async function checkedTransaction(connection: Connection, owner: PublicKey, preview: Preview, block?: BlockhashWithExpiryBlockHeight) {
  const result = await simulate(connection, owner, preview.action, block);
  requireCheck(result.fee <= preview.fee && (preview.action.minimumGain !== undefined || result.change >= preview.change),
    "The transaction cost went up. Review it again.");
  return result;
}

function feeQuote({ action, fee, change }: Preview): FeeQuote {
  const net = action.expires && action.minimumGain !== undefined ? Number(action.minimumGain) - fee : change;
  return { fee, net, swapRent: action.swapRentLamports };
}

export async function approve(connection: Connection, wallet: SigningWallet, preview: Preview, current: () => boolean,
  onBroadcast: (signature: string) => void, onPhase?: (phase: "signing" | "sending") => void, quote = feeQuote(preview)) {
  const { action } = preview;
  requireCheck(wallet.signTransaction || wallet.signAllTransactions, "Choose a wallet that supports signing transactions.");
  await action.recheck();
  const { tx, lastValidBlockHeight } = await checkedTransaction(connection, wallet.publicKey, preview);
  requireCheck(current() && (!action.expires || Date.now() < action.expires), "Wallet changed or quote expired. Review again.");
  onPhase?.("signing");
  const signed = await signReviewed(wallet, tx, { connection, current, quotes: [quote] });
  requireCheck(current(), "Wallet changed. Nothing was submitted.");
  requireCheck(!action.expires || Date.now() < action.expires, "Quote expired before submission. Review again.");
  // The fee transfer has a fixed amount. Recheck the source and the wallet's
  // net reward delta after approval in case the payout changed meanwhile.
  if (action.kind === "stranded" || action.rewardFees) {
    await action.recheck();
    if (action.rewardFees) await checkedTransaction(connection, wallet.publicKey, preview,
      { blockhash: tx.message.recentBlockhash, lastValidBlockHeight });
    requireCheck(current(), "Wallet changed. Nothing was submitted.");
  }
  if (quote.adjustedFee !== undefined) {
    requireCheck(await connection.getBlockHeight("confirmed") <= lastValidBlockHeight &&
      current() && (!action.expires || Date.now() < action.expires), "Wallet changed or approval expired. Review again.");
  }
  if (action.signer) signed.sign([action.signer]);
  onPhase?.("sending");
  const outcome = await sendAndConfirm(connection, signed.serialize(), lastValidBlockHeight, onBroadcast);
  requireCheck(!outcome.err, "Transaction failed on-chain. A network fee may still apply.");
  return outcome.signature;
}

type Events = {
  current: () => boolean;
  phase: (phase: "preparing" | "signing" | "sending") => void;
  broadcast: (signature: string) => void;
  confirmed: (index: number, signature: string, adjustedFee?: number) => void;
};

export async function approveSelection(connection: Connection, wallet: SigningWallet, previews: Preview[], events: Events) {
  const { current, phase, broadcast, confirmed } = events;
  requireCheck(previews.length, "Select at least one transaction.");
  if (previews.length === 1 || !wallet.signAllTransactions) {
    for (const [index, preview] of previews.entries()) {
      requireCheck(current(), "Wallet changed. Review again.");
      phase("preparing");
      const quote = feeQuote(preview);
      const signature = await approve(connection, wallet, preview, current, broadcast, phase, quote);
      confirmed(index, signature, quote.adjustedFee);
    }
    return;
  }

  phase("preparing");
  const check = (firstPending = 0) => {
    requireCheck(current(), "Wallet changed. Review again.");
    requireCheck(previews.every(({ action }, i) => i < firstPending || !action.expires || action.expires > Date.now()),
      "A swap quote expired. Review the selection again.");
  };
  // Finish the account reads before starting the shared blockhash lifetime.
  for (const { action } of previews) {
    check();
    await action.recheck();
  }
  const block = await connection.getLatestBlockhash("confirmed");
  const txs: VersionedTransaction[] = [];
  for (const preview of previews) {
    check();
    txs.push((await checkedTransaction(connection, wallet.publicKey, preview, block)).tx);
  }
  const checkHeight = async (firstPending = 0) => {
    requireCheck(await connection.getBlockHeight("confirmed") <= block.lastValidBlockHeight,
      "The transaction window expired. Rescan for remaining items.");
    check(firstPending);
  };
  await checkHeight();
  phase("signing");
  const quotes = previews.map(feeQuote);
  const signed = await signBatch(wallet, txs, { connection, current, quotes });
  check();
  // The wallet signs first, then the local temporary swap accounts co-sign.
  const raw = signed.map((tx, i) => {
    const signer = previews[i]!.action.signer;
    if (signer) tx.sign([signer]);
    return tx.serialize();
  });
  phase("sending");
  for (const [index, bytes] of raw.entries()) {
    check(index);
    // Earlier claims can affect later accounts. Preflight also stays enabled on send.
    const preview = previews[index]!;
    if (index > 0 || preview.action.kind === "stranded" || preview.action.rewardFees) await preview.action.recheck();
    if (preview.action.rewardFees) await checkedTransaction(connection, wallet.publicKey, preview, block);
    await checkHeight(index);
    const outcome = await sendAndConfirm(connection, bytes, block.lastValidBlockHeight, broadcast);
    requireCheck(!outcome.err, "Transaction failed on-chain. A network fee may still apply.");
    confirmed(index, outcome.signature, quotes[index]!.adjustedFee);
  }
}
