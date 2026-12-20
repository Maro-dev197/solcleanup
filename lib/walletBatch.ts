import { ed25519 } from "@noble/curves/ed25519";
import type { Adapter } from "@solana/wallet-adapter-base";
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

// Wallet Standard can expose different versions and capabilities for each
// method and each connected account. A generic sendTransaction wrapper alone
// does not mean the wallet can broadcast a v0 transaction itself.
export function claimMethods(adapter: Adapter | undefined,
  methods: Pick<SigningWallet, "signTransaction" | "signAllTransactions"> & { sendTransaction: SigningWallet["sendClose"] }) {
  const name = adapter?.name.trim() ?? "";
  const signing = claimSigningMethods(name, methods);
  let sign = !!adapter?.supportedTransactionVersions?.has(0);
  let send = sign && /^(solflare|coinbase wallet)$/i.test(name);
  if (adapter && "standard" in adapter && adapter.standard) {
    const { accounts, features } = adapter.wallet;
    const account = accounts.find(a => a.address === adapter.publicKey?.toBase58());
    const available = account?.chains.includes("solana:mainnet") ? account.features : [];
    const signKey = "solana:signTransaction";
    const sendKey = "solana:signAndSendTransaction";
    sign = available.includes(signKey) && signKey in features &&
      features[signKey].supportedTransactionVersions.includes(0);
    send = available.includes(sendKey) && sendKey in features &&
      features[sendKey].supportedTransactionVersions.includes(0);
  }
  // Keep Phantom's existing single-signature flow when available.
  return {
    signTransaction: sign ? signing.signTransaction : undefined,
    signAllTransactions: sign ? signing.signAllTransactions : undefined,
    sendClose: send && !(sign && signing.signTransaction && /^phantom\b/i.test(name)) ? methods.sendTransaction : undefined,
  };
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
export const lighthouse = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
// Only single-target account, mint, token and stake assertions. Never memory writes or closes.
const assertions = new Set([2, 3, 5, 6, 7, 8, 9, 10, 11, 12]);
export const isWalletAssertion = (data: Uint8Array, targets: number) =>
  targets === 1 && data.length > 1 && assertions.has(data[0]!);

/** Wallets can recompile the v0 key list with or without Lighthouse assertions.
 * Reindex a private copy of the review, never the wallet's signed message. */
export function matchesReview(original: Buffer, tx: VersionedTransaction) {
  const actual = tx.message;
  const bytes = Buffer.from(actual.serialize());
  if (original.equals(bytes)) return true;
  if (actual.version !== 0 || original[0] !== 0x80) return false;
  const expected = MessageV0.deserialize(original);
  const oldKeys = expected.staticAccountKeys;
  const keys = actual.staticAccountKeys;
  const added = keys.length - oldKeys.length;
  if ((added !== 0 && added !== 1) || keys.length + expected.numAccountKeysFromLookups > 256) return false;
  const positions = new Map(keys.map((key, index) => [key.toBase58(), index]));
  const programIndex = added ? positions.get(lighthouse) : undefined;
  if (positions.size !== keys.length || (added && (programIndex === undefined ||
      actual.isAccountSigner(programIndex) || actual.isAccountWritable(programIndex)))) return false;

  // Require a bijection within permission groups. Signer positions (including
  // the fee payer) are fixed. No new accounts other than the read-only guard.
  const indices: number[] = [];
  for (const [i, key] of oldKeys.entries()) {
    const j = positions.get(key.toBase58());
    if (j === undefined || j === programIndex || indices.includes(j) ||
        expected.isAccountSigner(i) !== actual.isAccountSigner(j) ||
        expected.isAccountWritable(i) !== actual.isAccountWritable(j) ||
        (expected.isAccountSigner(i) && i !== j)) return false;
    indices.push(j);
  }
  const guards = actual.compiledInstructions.slice(expected.compiledInstructions.length);
  if (Boolean(guards.length) !== Boolean(added) || !guards.every(ix => {
    const target = ix.accountKeyIndexes[0];
    return ix.programIdIndex === programIndex && isWalletAssertion(ix.data, ix.accountKeyIndexes.length) &&
      target !== undefined && target !== programIndex &&
      target < keys.length + expected.numAccountKeysFromLookups;
  })) return false;

  // Lookup tables must remain byte-identical. Their loaded keys follow all
  // static keys, so only an added guard key shifts loaded indices.
  const remap = (i: number) => i < oldKeys.length ? indices[i]! : i + added;
  expected.staticAccountKeys = keys;
  expected.header.numReadonlyUnsignedAccounts += added;
  for (const ix of expected.compiledInstructions) {
    ix.programIdIndex = remap(ix.programIdIndex);
    ix.accountKeyIndexes = ix.accountKeyIndexes.map(remap);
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
  const incomplete = "The wallet did not return every transaction. This request was not submitted.";
  if (signed?.length !== messages.length) throw new BatchSigningError(incomplete);
  return messages.map((message, index) => {
    const tx = signed[index];
    if (!tx) throw new BatchSigningError(incomplete);
    // Verify the same serialized transaction that will be submitted.
    const raw = tx.serialize();
    if (raw.length > V0_PACKET_BYTES) throw new BatchSigningError("The signed transaction exceeds the packet limit. Nothing was submitted.");
    const checked = VersionedTransaction.deserialize(raw);
    if (!matchesReview(message, checked)) {
      throw new BatchSigningError("The wallet returned a changed selection. Review the transaction again. Nothing was submitted.");
    }
    const signature = checked.signatures[0];
    if (!signature || !ed25519.verify(signature, checked.message.serialize(), owner)) {
      throw new BatchSigningError("The wallet signature could not be verified. Nothing was submitted.");
    }
    return checked;
  });
}
