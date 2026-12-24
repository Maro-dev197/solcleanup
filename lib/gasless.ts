import { ed25519 } from "@noble/curves/ed25519";
import {
  createBurnCheckedInstruction, createCloseAccountInstruction, ExtensionType, getExtensionTypes, getTransferFeeAmount,
  NATIVE_MINT_2022, unpackAccount,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram, type Connection, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import {
  clampShareBps, FEE_WALLET, LAMPORTS_PER_SIGNATURE, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT,
} from "./config";
import type { ScannedAccount } from "./scan";
import { gaslessQuote, mustPreserve } from "./cleanup";
import { directAuthority, inspectSource, withdrawExcess } from "./discover/stranded";
import { USDC } from "./discover/balances";
import { computeIssue, sizeIssue, V0_PACKET_BYTES } from "./walletBudget";
import { walletDifference } from "./walletBatch";

export const MAX_SPONSORED = 8;
export const LOW_BALANCE = 2 * LAMPORTS_PER_SIGNATURE;
export const MAX_SPONSOR_FEE = 20_000;
const UNITS = 180_000;
const PRICE = 10_000;
const supported = (id: string) => id === TOKEN_PROGRAM_ID || id === TOKEN_2022_PROGRAM_ID;
// The sponsor never relies on a token's symbol or a third-party price for a burn.
const USDC_CENT = 10_000n;
const USDC_DECIMALS = 6;
const smallUsdc = (program: string, mint: string, raw: bigint) =>
  program === TOKEN_PROGRAM_ID && mint === USDC && raw > 0n && raw < USDC_CENT;

export function sponsorable(a: ScannedAccount) {
  return a.kind === "token" && a.status === "empty" && a.closable && !a.frozen && !a.burn &&
    !a.harvest && a.amountRaw === "0" && a.uiAmount === 0 && supported(a.programId) &&
    a.mint !== WSOL_MINT && a.mint !== NATIVE_MINT_2022.toBase58();
}

// Manual review only. The quick selection and rent reward paths stay empty-only.
export function sponsorableSelection(rows: ScannedAccount[]) {
  if (!rows.length || rows.length > MAX_SPONSORED) return false;
  let total = 0n;
  for (const a of rows) {
    if (sponsorable(a)) continue;
    if (a.kind !== "token" || a.status !== "dust" || !a.closable || !a.burn || a.frozen ||
        a.harvest || a.decimals !== USDC_DECIMALS || mustPreserve(a) || !/^[1-9]\d{0,3}$/.test(a.amountRaw)) return false;
    const raw = BigInt(a.amountRaw);
    if (!smallUsdc(a.programId, a.mint, raw)) return false;
    total += raw;
  }
  return total < USDC_CENT;
}

export class GaslessError extends Error {}
export function check(ok: unknown, message = "Cleanup details changed. Rescan your wallet."): asserts ok {
  if (!ok) throw new GaslessError(message);
}

export function verifyPartial(tx: VersionedTransaction, sponsor: PublicKey, owner: PublicKey) {
  check(tx.version === 0 && !tx.message.addressTableLookups.length &&
    tx.message.header.numRequiredSignatures === 2 && tx.signatures.length === 2 &&
    tx.message.staticAccountKeys[0]?.equals(sponsor) && tx.message.staticAccountKeys[1]?.equals(owner) &&
    tx.signatures[0]?.every(b => b === 0) && tx.serialize().length <= V0_PACKET_BYTES &&
    tx.message.compiledInstructions.every(ix => ix.programIdIndex !== 0 && !ix.accountKeyIndexes.includes(0)) &&
    ed25519.verify(tx.signatures[1]!, tx.message.serialize(), owner.toBytes(), { zip215: false }),
    "A valid wallet signature for this cleanup is required.");
}

export function verifyGaslessMessage(expected: Buffer, tx: VersionedTransaction) {
  const diff = walletDifference(expected, tx);
  check(diff && (diff.changedLimit ?? UNITS) <= UNITS &&
    diff.priorityDelta + BigInt(UNITS * PRICE / 1e6) <= BigInt(MAX_SPONSOR_FEE - LOW_BALANCE),
    "Your wallet changed the cleanup or exceeded the sponsored network fee limit.");
}

// A load-balanced RPC can return a node behind the latest confirmed slot.
// Retry reads once. Never replace a signed message or retry submission here.
async function readConfirmed<T>(read: () => Promise<T>, stale?: (result: T) => boolean): Promise<T> {
  try {
    const value = await read();
    if (!stale?.(value)) return value;
  } catch (error) {
    if (!(error instanceof Error) || !(("code" in error && error.code === -32016) ||
      /minimum context slot|429|fetch failed|failed to fetch/i.test(error.message))) throw error;
  }
  await new Promise(resolve => setTimeout(resolve, 600));
  return read();
}

type Referral = { wallet: string; shareBps: number };
type Source = { address: string; programId: string; lamports: number; mint: string; amount: bigint };

// Both sides construct the same allowlisted operation from their own RPC. The
// server never takes balances, programs, fee recipients or percentages from JSON.
export async function prepareGasless(connection: Connection, sponsor: PublicKey, owner: PublicKey,
  addresses: string[], referral: Referral | null, review?: ScannedAccount[] | VersionedTransaction, expectedExcess?: number) {
  const signed = Array.isArray(review) ? undefined : review;
  const selection = Array.isArray(review) ? review : undefined;
  if (selection) check(selection.length === addresses.length && sponsorableSelection(selection));
  const treasury = new PublicKey(FEE_WALLET);
  const ref = referral && referral.wallet !== owner.toBase58() && referral.wallet !== FEE_WALLET &&
    referral.wallet !== sponsor.toBase58() ? new PublicKey(referral.wallet) : null;
  const sources = addresses.map(a => new PublicKey(a));
  const keys = [owner, sponsor, treasury, ...sources, ...(ref ? [ref] : [])];
  check(PublicKey.isOnCurve(owner.toBytes()) && sources.length > 0 && sources.length <= MAX_SPONSORED &&
    new Set(keys.map(k => k.toBase58())).size === keys.length);
  const [{ value: states, context }, minimum] = await Promise.all([
    connection.getMultipleAccountsInfoAndContext(keys, "confirmed"),
    connection.getMinimumBalanceForRentExemption(0, "confirmed"),
  ]);
  const [wallet, payer, service] = states;
  check(states.length === keys.length && Number.isSafeInteger(minimum) && minimum > 0);
  check(wallet === null || (wallet && wallet.owner.equals(SystemProgram.programId) && !wallet.data.length &&
    wallet.lamports < LOW_BALANCE), "Wallet balance changed. Rescan to continue.");
  check(payer && payer.owner.equals(SystemProgram.programId) && !payer.data.length &&
    payer.lamports >= minimum + MAX_SPONSOR_FEE && service, "Gasless cleanup is unavailable right now.");
  // Excess withdrawals leave the source open. Never mix them with burns or closes.
  const sourceInfo = states[3];
  let recovery: Awaited<ReturnType<typeof inspectSource>> | undefined;
  if (expectedExcess !== undefined) {
    check(!selection && sources.length === 1 && sourceInfo && supported(sourceInfo.owner.toBase58()));
    const item = await inspectSource(connection, sources[0]!, sourceInfo);
    check(directAuthority(item) && item.authority === owner.toBase58() && item.excess === expectedExcess,
      "The stranded SOL amount or authority changed. Rescan this account.");
    recovery = item;
  }
  const reserve = recovery?.reserve;
  const rows: Source[] = sources.map((source, i) => {
    const info = states[i + 3];
    check(info && supported(info.owner.toBase58()) && !info.executable && info.lamports > 0);
    if (recovery) return { address: recovery.address, programId: recovery.program,
      lamports: recovery.excess, mint: recovery.mint ?? recovery.address, amount: 0n };
    const account = unpackAccount(source, info, info.owner);
    check(account.owner.equals(owner) && (!account.closeAuthority || account.closeAuthority.equals(owner)) &&
      account.isInitialized && !account.isFrozen && !account.isNative &&
      !account.mint.equals(NATIVE_MINT_2022) && account.mint.toBase58() !== WSOL_MINT &&
      !getTransferFeeAmount(account)?.withheldAmount &&
      !getExtensionTypes(account.tlvData).includes(ExtensionType.ConfidentialTransferAccount));
    const programId = info.owner.toBase58(), mint = account.mint.toBase58();
    check(account.amount === 0n || smallUsdc(programId, mint, account.amount));
    // An empty-account request must never become a burn after a new deposit.
    // For submission the owner's signed message binds the exact burn instead.
    if (selection) {
      const selected = selection[i]!;
      check(selected.address === source.toBase58() && selected.programId === programId && selected.mint === mint &&
        selected.lamports === info.lamports && selected.amountRaw === account.amount.toString() &&
        selected.burn === (account.amount > 0n));
    } else if (!signed) check(account.amount === 0n);
    return { address: source.toBase58(), programId, lamports: info.lamports, mint, amount: account.amount };
  });
  const burnRaw = rows.reduce((total, row) => total + row.amount, 0n);
  check(burnRaw < USDC_CENT, "Select less than 0.01 USDC in total for gasless cleanup.");
  const gross = rows.reduce((n, a) => n + a.lamports, 0);
  check(Number.isSafeInteger(gross * 10_000));
  const { fee, net } = gaslessQuote(gross);
  const balance = wallet?.lamports ?? 0;
  check(balance + net >= minimum, reserve !== undefined
    ? "This recovery alone is below the minimum wallet balance. Add SOL or recover more rent first."
    : "Select more empty accounts to meet Solana’s minimum wallet balance.");
  const share = ref && referral ? Math.floor(fee * clampShareBps(referral.shareBps) / 10_000) : 0;
  const referralFee = ref && (states.at(-1) || share >= minimum) ? share : 0;
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: UNITS }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRICE }),
    ...rows.flatMap((a, i) => {
      const source = sources[i]!;
      if (reserve !== undefined) return [withdrawExcess(source, owner, new PublicKey(a.programId))];
      const close = createCloseAccountInstruction(source, owner, owner, [], new PublicKey(a.programId));
      if (!a.amount) return [close];
      return [createBurnCheckedInstruction(source, new PublicKey(USDC), owner, a.amount, USDC_DECIMALS), close];
    }),
    SystemProgram.transfer({ fromPubkey: owner, toPubkey: treasury, lamports: fee - referralFee }),
  ];
  if (ref && referralFee) instructions.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: ref, lamports: referralFee }));
  const latest = signed ? null : await readConfirmed(() => connection.getLatestBlockhashAndContext({
    commitment: "confirmed", minContextSlot: context.slot,
  }));
  const recentBlockhash = signed?.message.recentBlockhash ?? latest!.value.blockhash;
  const message = new TransactionMessage({ payerKey: sponsor, recentBlockhash, instructions }).compileToV0Message();
  const tx = signed ?? new VersionedTransaction(message);
  if (signed) verifyGaslessMessage(Buffer.from(message.serialize()), signed);
  else check(!sizeIssue(tx, rows.length), "Select fewer empty accounts to leave room for wallet checks.");

  const simulate = () => Promise.all([
    connection.getFeeForMessage(tx.message, "confirmed"),
    connection.simulateTransaction(tx, {
      commitment: "confirmed", minContextSlot: latest?.context.slot ?? context.slot, sigVerify: false,
      accounts: { encoding: "base64", addresses: keys.map(k => k.toBase58()) },
    }),
  ]);
  const [{ value: cost }, { value: sim }] = await readConfirmed(simulate,
    ([fee, simulation]) => fee.value === null || simulation.value.err === "BlockhashNotFound");
  check(sim.err !== "BlockhashNotFound", "The network could not verify this blockhash. Review again for a fresh one.");
  check(cost !== null && cost >= LOW_BALANCE && cost <= MAX_SPONSOR_FEE && cost <= fee - referralFee,
    "Network fee unavailable or too high. Try reviewing again.");
  const after = sim.accounts;
  check(!sim.err && after && after.length === keys.length && after[0]?.lamports === balance + net &&
    after[1]?.lamports === payer.lamports - cost && after[2]?.lamports === service.lamports + fee - referralFee &&
    (reserve === undefined ? sources.every((_, i) => after[i + 3] === null || after[i + 3]?.lamports === 0) :
      after[3]?.lamports === reserve && after[3].owner === sourceInfo?.owner.toBase58() &&
      after[3].data[1] === "base64" && after[3].data[0] === sourceInfo.data.toString("base64")) &&
    (!referralFee || after.at(-1)?.lamports === (states.at(-1)?.lamports ?? 0) + referralFee) &&
    (signed || !computeIssue(UNITS, sim.unitsConsumed, rows.length)),
    "Cleanup simulation did not match the expected return. Rescan and try again.");
  return { tx, rows, gross, fee, net, cost, referralFee, burnRaw, reserve };
}
