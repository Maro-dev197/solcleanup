import { ed25519 } from "@noble/curves/ed25519";
import { MessageV0, VersionedTransaction } from "@solana/web3.js";
import type { SigningWallet } from "./close";
import { isUserRejection } from "./errors";
import { sizeIssue, V0_PACKET_BYTES } from "./walletBudget";

export class BatchSigningError extends Error {}
export class WalletBlockedError extends BatchSigningError {}

// Choose the request shape before review. A failed wallet request is never retried.
export function claimSigningMethods(name: string | undefined, methods: Pick<SigningWallet, "signTransaction" | "signAllTransactions">) {
  if (!/^phantom\b/i.test(name?.trim() ?? "")) return methods;
  return { signTransaction: methods.signTransaction, signAllTransactions: undefined };
}

function checkSigningError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/blocked|could be malicious|unsafe request/i.test(message)) {
    throw new WalletBlockedError("Your wallet blocked this request. Close the warning and contact support. This request was not submitted.");
  }
  if (isUserRejection(error)) throw error;
  throw new BatchSigningError("Your wallet couldn’t sign this request. Check its message. This request was not submitted.");
}

// https://github.com/Jac0xb/lighthouse/blob/main/programs/lighthouse/src/instruction.rs
const lighthouse = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
// Only single-target account, mint, token and stake assertions. Never memory writes or closes.
const assertions = new Set([2, 3, 5, 6, 7, 8, 9, 10, 11, 12]);

/** Compare against the reviewed bytes, allowing a wallet to append Lighthouse
 * checks on existing accounts. Never remove the checks from the signed tx. */
export function matchesReview(original: Buffer, tx: VersionedTransaction) {
  const actual = tx.message;
  const bytes = Buffer.from(actual.serialize());
  if (original.equals(bytes)) return true;
  if (actual.version !== 0 || original[0] !== 0x80) return false;
  const expected = MessageV0.deserialize(original);
  const programIndex = expected.staticAccountKeys.length;
  const program = actual.staticAccountKeys[programIndex];
  if (!program || program.toBase58() !== lighthouse || expected.staticAccountKeys.some(k => k.equals(program))) return false;
  const guards = actual.compiledInstructions.slice(expected.compiledInstructions.length);
  if (!guards.length || !guards.every(ix => {
    const target = ix.accountKeyIndexes[0];
    return ix.programIdIndex === programIndex && ix.data.length > 1 && assertions.has(ix.data[0]!) &&
      ix.accountKeyIndexes.length === 1 && target !== undefined && target !== programIndex &&
      target < programIndex + 1 + expected.numAccountKeysFromLookups;
  })) return false;

  // Inserting one read-only program key moves the lookup-table keys by one.
  expected.staticAccountKeys.push(program);
  expected.header.numReadonlyUnsignedAccounts++;
  for (const ix of expected.compiledInstructions) {
    ix.accountKeyIndexes = ix.accountKeyIndexes.map(i => i >= programIndex ? i + 1 : i);
  }
  expected.compiledInstructions.push(...guards);
  return bytes.equals(Buffer.from(expected.serialize()));
}

export async function signReviewed(wallet: SigningWallet, tx: VersionedTransaction) {
  const single = wallet.signTransaction;
  if (!single) return (await signBatch(wallet, [tx]))[0]!;
  const [signed] = await checkedRequest(wallet, [tx], async ([item]) => [await single(item!)]);
  return signed!;
}

export async function signBatch(wallet: SigningWallet, txs: VersionedTransaction[]) {
  if (!wallet.signAllTransactions || !txs.length) throw new BatchSigningError("Batch signing is unavailable.");
  return checkedRequest(wallet, txs, items => wallet.signAllTransactions!(items));
}

/** One wallet request, with every result checked before the first broadcast.
 * Keep the original messages independent of adapters that mutate their inputs. */
async function checkedRequest(wallet: SigningWallet, txs: VersionedTransaction[],
  request: (items: VersionedTransaction[]) => Promise<VersionedTransaction[]>) {
  for (const tx of txs) {
    const issue = sizeIssue(tx);
    if (issue) throw new BatchSigningError(issue);
  }
  const owner = wallet.publicKey.toBytes();
  const messages = txs.map((tx) => Buffer.from(tx.message.serialize()));
  if (new Set(messages.map((m) => m.toString("base64"))).size !== messages.length) {
    throw new BatchSigningError("Duplicate transaction. Rescan before continuing.");
  }
  // A wallet decline or block ends the request. Never retry it as individual prompts.
  let signed: VersionedTransaction[];
  try {
    signed = await request(txs);
  } catch (error) {
    checkSigningError(error);
  }
  const invalid = "The wallet returned an incomplete or changed selection. This request was not submitted.";
  if (signed?.length !== messages.length) throw new BatchSigningError(invalid);
  return messages.map((message, index) => {
    const tx = signed[index];
    const signature = tx?.signatures[0];
    if (!tx || !signature || !matchesReview(message, tx) ||
        !ed25519.verify(signature, tx.message.serialize(), owner)) throw new BatchSigningError(invalid);
    // Isolate pending transactions from later changes to the adapter's objects.
    const raw = tx.serialize();
    if (raw.length > V0_PACKET_BYTES) throw new BatchSigningError("The signed transaction exceeds the packet limit. Nothing was submitted.");
    return VersionedTransaction.deserialize(raw);
  });
}
