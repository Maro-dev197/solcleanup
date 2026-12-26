import { ed25519 } from "@noble/curves/ed25519";
import type { Adapter } from "@solana/wallet-adapter-base";
import { ComputeBudgetProgram, type Connection, MessageV0, VersionedTransaction } from "@solana/web3.js";
import { CU_SIMULATION_LIMIT, LAMPORTS_PER_SIGNATURE } from "./config";
import type { SigningWallet } from "./close";
import { isUserRejection } from "./errors";
import { sizeIssue, V0_PACKET_BYTES } from "./walletBudget";

export class BatchSigningError extends Error {}
export class WalletBlockedError extends BatchSigningError {}
export class WalletSubmissionUnknownError extends BatchSigningError {}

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
    sendCreator: send && /^solflare\b/i.test(name) ? methods.sendTransaction : undefined,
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

// v0 loads all writable entries across the tables first, then all read-only
// entries. A table address and slot identify the account independently of order.
function lookupSlots(message: MessageV0) {
  const tables = new Set<string>();
  const writable: string[] = [];
  const readonly: string[] = [];
  for (const lookup of message.addressTableLookups) {
    const table = lookup.accountKey.toBase58();
    if (tables.has(table) || !(lookup.writableIndexes.length || lookup.readonlyIndexes.length)) return;
    tables.add(table);
    for (const index of lookup.writableIndexes) writable.push(table + ":" + index);
    for (const index of lookup.readonlyIndexes) readonly.push(table + ":" + index);
  }
  return writable.concat(readonly);
}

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
  // Wallets may reorder a swap's tables or the slots within a table. Require
  // a one-to-one match with the same privileges before comparing instructions.
  const before = lookupSlots(expected);
  const after = lookupSlots(actual);
  if (!before || !after || before.length !== after.length) return false;
  const loaded = new Map(after.map((slot, index) => [slot, keys.length + index]));
  if (loaded.size !== after.length) return false;
  for (const slot of before) {
    const j = loaded.get(slot);
    if (j === undefined || expected.isAccountWritable(indices.length) !== actual.isAccountWritable(j)) return false;
    loaded.delete(slot);
    indices.push(j);
  }
  const remap = (i: number) => indices[i]!;
  expected.addressTableLookups = actual.addressTableLookups;
  expected.staticAccountKeys = keys;
  expected.header.numReadonlyUnsignedAccounts += added;
  for (const ix of expected.compiledInstructions) {
    ix.programIdIndex = remap(ix.programIdIndex);
    ix.accountKeyIndexes = ix.accountKeyIndexes.map(remap);
  }
  // A Pump claim already includes a Lighthouse balance assertion. Phantom
  // can insert more using the same key. Match the reviewed instructions in
  // order, including every original assertion, and admit only additional
  // single-target checks. Never edit the message returned by the wallet.
  const guard = positions.get(lighthouse);
  const reviewed = expected.compiledInstructions;
  const extra = actual.compiledInstructions.length - reviewed.length;
  if (extra < 0 || (added && !extra)) return false;
  if (extra) {
    if (guard === undefined || actual.isAccountSigner(guard) || actual.isAccountWritable(guard)) return false;
    let inserted = 0;
    for (const [i, ix] of actual.compiledInstructions.entries()) {
      if (ix.programIdIndex !== guard) continue;
      const originalGuard = reviewed[i];
      if (originalGuard?.programIdIndex === guard &&
          originalGuard.accountKeyIndexes.length === ix.accountKeyIndexes.length &&
          originalGuard.accountKeyIndexes.every((k, j) => k === ix.accountKeyIndexes[j]) &&
          Buffer.from(originalGuard.data).equals(Buffer.from(ix.data))) continue;
      const target = ix.accountKeyIndexes[0];
      if (++inserted > extra || !isWalletAssertion(ix.data, ix.accountKeyIndexes.length) ||
          target === undefined || target === guard || target >= keys.length + expected.numAccountKeysFromLookups) return false;
      reviewed.splice(i, 0, ix);
    }
    if (inserted !== extra) return false;
  }
  return bytes.equals(Buffer.from(expected.serialize()));
}

export type NetworkFeeChange = { index: number; before: number; after: number; net: number };
export type ConfirmNetworkFee = (changes: NetworkFeeChange[]) => Promise<boolean>;
// One base signature's worth of headroom for the entire selection. The
// confirmation screen shows the full ceiling before the wallet opens.
export const networkFeeLimit = (estimate: number) => estimate + LAMPORTS_PER_SIGNATURE;

export function reviewedNetworkFees(estimate: number | undefined, ask: ConfirmNetworkFee,
  onAccepted: (increase: number) => void): ConfirmNetworkFee {
  // No prior review means no allowance. Keep the budget local to this run,
  // including when the wallet signs one transaction at a time.
  let remaining = estimate === undefined ? 0 : networkFeeLimit(estimate) - estimate;
  return async changes => {
    const increase = changes.reduce((sum, item) => sum + item.after - item.before, 0);
    if (!Number.isSafeInteger(increase) || increase <= 0) return false;
    if (increase > remaining && !await ask(changes)) return false;
    remaining = Math.max(0, remaining - increase);
    onAccepted(increase);
    return true;
  };
}
export type FeeQuote = { fee: number; net: number; swapRent?: number; adjustedFee?: number; refreshedBlockhash?: string };
type FeeCheck = { connection: Connection; current: () => boolean; quotes: FeeQuote[] };

// Require an explicit bounded limit. Removing the optional price means zero.
// Reject unknown, duplicate or malformed budget instructions.
function budget(message: MessageV0) {
  const index = message.staticAccountKeys.findIndex(k => k.equals(ComputeBudgetProgram.programId));
  if (index < 0 || message.isAccountSigner(index) || message.isAccountWritable(index)) return;
  const entries = message.compiledInstructions.filter(ix => ix.programIdIndex === index);
  if (entries.some(ix => ix.accountKeyIndexes.length)) return;
  const limit = entries.find(ix => ix.data[0] === 2)?.data;
  const price = entries.find(ix => ix.data[0] === 3)?.data;
  if (limit?.length !== 5 || (price && price.length !== 9) || entries.length !== (price ? 2 : 1)) return;
  const units = Buffer.from(limit).readUInt32LE(1);
  if (!units || units > CU_SIMULATION_LIMIT) return;
  const micro = price ? new DataView(price.buffer, price.byteOffset, price.byteLength).getBigUint64(1, true) : 0n;
  return { index, entries, units, priority: (BigInt(units) * micro + 999_999n) / 1_000_000n };
}

type WalletChange = { priorityDelta: bigint; changedLimit?: number; refreshedBlockhash?: string };

// Normalize only private copies. Every application instruction, signer,
// destination, privilege and lookup must still match the reviewed transaction.
export function walletDifference(original: Buffer, signed: VersionedTransaction): WalletChange | undefined {
  if (signed.version !== 0 || original[0] !== 0x80) return;
  const expected = MessageV0.deserialize(original);
  const actual = MessageV0.deserialize(signed.message.serialize());
  const before = budget(expected);
  const after = budget(actual);
  if (!before || !after ||
      !before.entries.every((ix, i) => ix === expected.compiledInstructions[i])) return;
  const refreshedBlockhash = actual.recentBlockhash !== expected.recentBlockhash ? actual.recentBlockhash : undefined;
  actual.recentBlockhash = expected.recentBlockhash;
  // Preserve the relative order of all non-budget instructions. In particular,
  // the vault guard must still execute before the claim it protects.
  actual.compiledInstructions = [
    ...before.entries.map(ix => ({ ...ix, programIdIndex: after.index })),
    ...actual.compiledInstructions.filter(ix => ix.programIdIndex !== after.index),
  ];
  if (!matchesReview(original, new VersionedTransaction(actual))) return;
  return { priorityDelta: after.priority - before.priority, refreshedBlockhash,
    changedLimit: before.units === after.units ? undefined : after.units };
}

export async function checkWalletBlockhash(connection: Connection, hash: string) {
  try {
    if ((await connection.isBlockhashValid(hash, { commitment: "confirmed" })).value === true) return;
  } catch { /* An unavailable RPC cannot establish validity. */ }
  throw new BatchSigningError("Couldn’t verify the wallet’s refreshed blockhash. Review again. Nothing was submitted.");
}

async function verifyChanges(wallet: SigningWallet, check: FeeCheck, signed: VersionedTransaction[], changes: Map<number, WalletChange>) {
  const increases: NetworkFeeChange[] = [];
  const hashes = new Map<string, Promise<void>>();
  async function verify(index: number, difference: WalletChange) {
    const quote = check.quotes[index];
    if (!quote || !check.current()) throw new BatchSigningError("Wallet changed. Nothing was submitted.");
    const { refreshedBlockhash, changedLimit, priorityDelta } = difference;
    if (refreshedBlockhash) {
      const valid = hashes.get(refreshedBlockhash) ?? checkWalletBlockhash(check.connection, refreshedBlockhash);
      hashes.set(refreshedBlockhash, valid);
      await valid;
    }
    // Simulate the wallet's exact message, never its signatures. In particular
    // don't replace the recent blockhash or estimate a missing compute limit.
    const tx = new VersionedTransaction(signed[index]!.message);
    const [cost, simulation] = await Promise.all([
      check.connection.getFeeForMessage(tx.message, "confirmed"),
      check.connection.simulateTransaction(tx, { commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: false }),
    ]).catch(() => { throw new BatchSigningError("Couldn’t check the wallet transaction with the network. Nothing was submitted."); });
    const fee = cost.value;
    if (simulation.value.err !== null || fee == null || !Number.isSafeInteger(fee) || fee < 0 ||
        BigInt(fee) !== BigInt(quote.fee) + priorityDelta) {
      throw new BatchSigningError("Couldn’t verify the wallet’s network fee or simulation. Nothing was submitted.");
    }
    const used = simulation.value.unitsConsumed;
    if (changedLimit !== undefined && (used == null || !Number.isSafeInteger(used) || used <= 0 || used > changedLimit)) {
      throw new BatchSigningError("Couldn’t verify the wallet’s compute limit. Nothing was submitted.");
    }
    const net = quote.net + quote.fee - fee;
    if ((quote.net > 0 && net <= 0) || (quote.swapRent !== undefined && net <= quote.swapRent)) {
      throw new BatchSigningError("The network fee would use up the proceeds. Nothing was submitted.");
    }
    quote.adjustedFee = fee;
    quote.refreshedBlockhash = refreshedBlockhash;
    if (fee > quote.fee) increases.push({ index, before: quote.fee, after: fee, net });
  }
  // Bound RPC concurrency while sharing the validity check across a batch.
  const entries = [...changes];
  for (let i = 0; i < entries.length; i += 3) {
    await Promise.all(entries.slice(i, i + 3).map(([index, change]) => verify(index, change)));
  }
  increases.sort((a, b) => a.index - b.index);
  if (!check.current()) throw new BatchSigningError("Wallet changed. Nothing was submitted.");
  if (increases.length && !await wallet.confirmNetworkFee?.(increases)) {
    throw new BatchSigningError("The updated network fee wasn’t approved. Nothing was submitted.");
  }
  if (!check.current()) throw new BatchSigningError("Wallet changed. Nothing was submitted.");
}

export async function signReviewed(wallet: SigningWallet, tx: VersionedTransaction, check?: FeeCheck) {
  const single = wallet.signTransaction;
  if (!single) return (await signBatch(wallet, [tx], check))[0]!;
  const [signed] = await checkedRequest(wallet, [tx], async ([item]) => [await single(item!)], check);
  return signed!;
}

export async function signBatch(wallet: SigningWallet, txs: VersionedTransaction[], check?: FeeCheck) {
  if (!wallet.signAllTransactions || !txs.length) throw new BatchSigningError("Batch signing is unavailable.");
  return checkedRequest(wallet, txs, items => wallet.signAllTransactions!(items), check);
}

/** One wallet request, with every result checked before the first broadcast.
 * Keep the original messages independent of adapters that mutate their inputs. */
async function checkedRequest(wallet: SigningWallet, txs: VersionedTransaction[],
  request: (items: VersionedTransaction[]) => Promise<VersionedTransaction[]>, check?: FeeCheck) {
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
  const changes = new Map<number, WalletChange>();
  const results = messages.map((message, index) => {
    const tx = signed[index];
    if (!tx) throw new BatchSigningError(incomplete);
    // Verify the same serialized transaction that will be submitted.
    const raw = tx.serialize();
    if (raw.length > V0_PACKET_BYTES) throw new BatchSigningError("The signed transaction exceeds the packet limit. Nothing was submitted.");
    const checked = VersionedTransaction.deserialize(raw);
    if (!matchesReview(message, checked)) {
      const diff = check && walletDifference(message, checked);
      if (diff === undefined) throw new BatchSigningError(
        `The wallet returned a changed selection for transaction ${index + 1}. The instructions or accounts did not match. Nothing was submitted.`);
      changes.set(index, diff);
    }
    const signature = checked.signatures[0];
    if (!signature || !ed25519.verify(signature, checked.message.serialize(), owner)) {
      throw new BatchSigningError("The wallet signature could not be verified. Nothing was submitted.");
    }
    return checked;
  });
  if (check && changes.size) {
    const unique = new Set(results.map(tx => Buffer.from(tx.message.serialize()).toString("base64")));
    if (unique.size !== results.length) throw new BatchSigningError("The wallet returned duplicate transactions. Nothing was submitted.");
    await verifyChanges(wallet, check, results, changes);
  }
  return results;
}
