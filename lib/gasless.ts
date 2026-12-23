import { ed25519 } from "@noble/curves/ed25519";
import {
  createCloseAccountInstruction, ExtensionType, getExtensionTypes, getTransferFeeAmount,
  NATIVE_MINT_2022, unpackAccount,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram, type Connection, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import {
  clampShareBps, FEE_WALLET, LAMPORTS_PER_SIGNATURE, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT,
} from "./config";
import type { ScannedAccount } from "./scan";
import { gaslessQuote } from "./cleanup";
import { computeIssue, sizeIssue, V0_PACKET_BYTES } from "./walletBudget";
import { walletDifference } from "./walletBatch";

export const MAX_SPONSORED = 8;
export const LOW_BALANCE = 2 * LAMPORTS_PER_SIGNATURE;
export const MAX_SPONSOR_FEE = 20_000;
const UNITS = 180_000;
const PRICE = 10_000;
const supported = (id: string) => id === TOKEN_PROGRAM_ID || id === TOKEN_2022_PROGRAM_ID;

export function sponsorable(a: ScannedAccount) {
  return a.kind === "token" && a.status === "empty" && a.closable && !a.frozen && !a.burn &&
    !a.harvest && a.amountRaw === "0" && a.uiAmount === 0 && supported(a.programId) &&
    a.mint !== WSOL_MINT && a.mint !== NATIVE_MINT_2022.toBase58();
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

type Referral = { wallet: string; shareBps: number };
type Source = { address: string; programId: string; lamports: number; mint: string };

// Both sides construct the same allowlisted operation from their own RPC. The
// server never takes balances, programs, fee recipients or percentages from JSON.
export async function prepareGasless(connection: Connection, sponsor: PublicKey, owner: PublicKey,
  addresses: string[], referral: Referral | null, signed?: VersionedTransaction) {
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
  const rows: Source[] = sources.map((source, i) => {
    const info = states[i + 3];
    check(info && supported(info.owner.toBase58()) && !info.executable && info.lamports > 0);
    const account = unpackAccount(source, info, info.owner);
    check(account.owner.equals(owner) && (!account.closeAuthority || account.closeAuthority.equals(owner)) &&
      account.isInitialized && !account.isFrozen && !account.isNative && account.amount === 0n &&
      !account.mint.equals(NATIVE_MINT_2022) && account.mint.toBase58() !== WSOL_MINT &&
      !getTransferFeeAmount(account)?.withheldAmount &&
      !getExtensionTypes(account.tlvData).includes(ExtensionType.ConfidentialTransferAccount));
    return { address: source.toBase58(), programId: info.owner.toBase58(), lamports: info.lamports, mint: account.mint.toBase58() };
  });
  const gross = rows.reduce((n, a) => n + a.lamports, 0);
  check(Number.isSafeInteger(gross * 10_000));
  const { fee, net } = gaslessQuote(gross);
  const balance = wallet?.lamports ?? 0;
  check(balance + net >= minimum, "Select more empty accounts to meet Solana’s minimum wallet balance.");
  const share = ref && referral ? Math.floor(fee * clampShareBps(referral.shareBps) / 10_000) : 0;
  const referralFee = ref && (states.at(-1) || share >= minimum) ? share : 0;
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: UNITS }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRICE }),
    ...rows.map((a, i) => createCloseAccountInstruction(sources[i]!, owner, owner, [], new PublicKey(a.programId))),
    SystemProgram.transfer({ fromPubkey: owner, toPubkey: treasury, lamports: fee - referralFee }),
  ];
  if (ref && referralFee) instructions.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: ref, lamports: referralFee }));
  const recentBlockhash = signed?.message.recentBlockhash ?? (await connection.getLatestBlockhash("confirmed")).blockhash;
  const message = new TransactionMessage({ payerKey: sponsor, recentBlockhash, instructions }).compileToV0Message();
  const tx = signed ?? new VersionedTransaction(message);
  if (signed) verifyGaslessMessage(Buffer.from(message.serialize()), signed);
  else check(!sizeIssue(tx, rows.length), "Select fewer empty accounts to leave room for wallet checks.");

  const [{ value: cost }, { value: sim }] = await Promise.all([
    connection.getFeeForMessage(tx.message, "confirmed"),
    connection.simulateTransaction(tx, {
      commitment: "confirmed", minContextSlot: context.slot, sigVerify: false,
      accounts: { encoding: "base64", addresses: keys.map(k => k.toBase58()) },
    }),
  ]);
  check(cost !== null && cost >= LOW_BALANCE && cost <= MAX_SPONSOR_FEE && cost <= fee - referralFee,
    "Network fee unavailable or too high. Try reviewing again.");
  const after = sim.accounts;
  check(!sim.err && after && after.length === keys.length && after[0]?.lamports === balance + net &&
    after[1]?.lamports === payer.lamports - cost && after[2]?.lamports === service.lamports + fee - referralFee &&
    sources.every((_, i) => after[i + 3] === null || after[i + 3]?.lamports === 0) &&
    (!referralFee || after.at(-1)?.lamports === (states.at(-1)?.lamports ?? 0) + referralFee) &&
    (signed || !computeIssue(UNITS, sim.unitsConsumed, rows.length)),
    "Cleanup simulation did not match the expected return. Rescan and try again.");
  return { tx, rows, gross, fee, net, cost, referralFee };
}
