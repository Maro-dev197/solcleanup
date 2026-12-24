import { ed25519 } from "@noble/curves/ed25519";
import {
  createBurnCheckedInstruction, createCloseAccountInstruction, ExtensionType, getExtensionTypes, getTransferFeeAmount,
  NATIVE_MINT_2022, unpackAccount,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram, type Connection, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import {
  FEE_WALLET, GASLESS_FEE_BPS, LAMPORTS_PER_SIGNATURE, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT,
} from "./config";
import { type Referral, referralAmount, referralKey } from "./feeSplit";
import type { ScannedAccount } from "./scan";
import { gaslessQuote, mustPreserve } from "./cleanup";
import { directAuthority, inspectSource, withdrawExcess, type Recovery } from "./discover/stranded";
import { type Balance, USDC } from "./discover/balances";
import { computeIssue, sizeIssue, V0_PACKET_BYTES } from "./walletBudget";
import { sol } from "./discover/transaction";
import { rentFloor } from "./excess";
import {
  accumulatorAddress, createClosePumpRewardsInstruction, fetchPumpRewards, nativeCreatorVault, nativeRewardInstruction,
  PUMP_PROGRAM_ID, PUMP_PROGRAMS, type PumpRewardInfo, validateAccumulator,
} from "./pump";
import { vaultBalanceGuard } from "./walletClose";
import { walletDifference } from "./walletBatch";

export const MAX_SPONSORED = 8;
export const LOW_BALANCE = 2 * LAMPORTS_PER_SIGNATURE;
export const MAX_SPONSOR_FEE = 20_000;
const UNITS = 180_000;
const PRICE = 10_000;
const REWARD_COST_MULTIPLE = 3;
const defaultCost = LOW_BALANCE + Math.ceil(UNITS * PRICE / 1e6);

type NativeReward = { source: "pumpCreator" | "pump"; address: string; lamports: number };
export type SponsoredBatch = {
  kind: "batch"; closes: ScannedAccount[]; rewards: NativeReward[]; recoveries: Recovery[];
};

export function gaslessBatch(rows: { source: string; items: Balance[] }[], closes: ScannedAccount[],
  recoveries: Recovery[] = []): SponsoredBatch | null {
  if (!rows.length && !recoveries.length && !closes.some(a => a.kind === "pump")) return null;
  if (rows.length + closes.length + recoveries.length > MAX_SPONSORED ||
      !closes.every(a => sponsorable(a) || pumpRent(a))) return null;
  const rewards: NativeReward[] = [];
  for (const { source, items } of rows) {
    const item = items[0];
    if ((source !== "pumpCreator" && source !== "pump") || items.length !== 1 || !item?.account ||
        item.mint || item.incentive || item.feeUnavailable || !item.lamports || item.lamports <= 0n ||
        !Number.isSafeInteger(Number(item.lamports)) || rewards.some(r => r.source === source || r.address === item.account)) return null;
    rewards.push({ source, address: item.account, lamports: Number(item.lamports) });
  }
  // Release rent first, then cashback, before collecting creator fees.
  rewards.sort((a, b) => Number(a.source === "pumpCreator") - Number(b.source === "pumpCreator"));
  for (const a of closes) {
    const paired = rewards.find(r => r.address === a.address);
    if (a.pump?.cashbackLamports || paired) {
      if (!pumpRent(a) || paired?.source !== "pump" || paired.lamports !== a.pump?.cashbackLamports) return null;
    }
  }
  const unique = new Set([...closes, ...recoveries].map(a => a.address));
  if (unique.size !== closes.length + recoveries.length || rewards.some(r => recoveries.some(a => a.address === r.address))) return null;
  return { kind: "batch", closes, rewards, recoveries };
}

export const pumpRent = (a: ScannedAccount) => a.kind === "pump" && a.status === "empty" &&
  a.closable && !a.frozen && !a.burn && a.amountRaw === "0" && a.pump?.programId === a.programId &&
  PUMP_PROGRAMS.some(program => program.id === a.programId);

export function batchGross(batch: SponsoredBatch) {
  return [...batch.closes, ...batch.rewards].reduce((sum, a) => sum + a.lamports, 0) +
    batch.recoveries.reduce((sum, a) => sum + a.excess, 0);
}

// One address per source even if claiming cashback and then closing its accumulator.
export function batchRequest(batch: SponsoredBatch) {
  const pumpCloses = batch.closes.filter(pumpRent).map(a => a.address);
  const withdrawals = batch.recoveries.map(({ address, excess }) => ({ address, excess }));
  return {
    addresses: [...new Set([...batch.closes, ...batch.recoveries, ...batch.rewards].map(a => a.address))],
    operations: { pumpCloses, withdrawals },
  };
}

// Estimate for the slider. The sponsor checks the actual fee of the signed
// message independently, including any wallet priority fee and referral.
export function rewardShortfall(gross: number, cost = defaultCost, referralFee = 0) {
  const target = cost * REWARD_COST_MULTIPLE + referralFee;
  return Math.max(0, Math.ceil(target * 10_000 / GASLESS_FEE_BPS) - gross);
}

export function rewardHint(gap: number) {
  return `Gasless claim needs at least ${sol(gap)} more before fees. Add an eligible empty account or SOL reward, or wait for more rewards. You can also fund your wallet and claim normally.`;
}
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

// Only a manual USDC selection may add burns to sponsored token account closes.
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
  check(diff, "Your wallet changed the cleanup instructions or accounts. Nothing was submitted to Solana. Check the selected items before trying again.");
  // The wallet may raise the compute limit to run its own assertions. The
  // protocol limit is checked by walletDifference. Bound the resulting cost
  // here, then quote and simulate the exact signed message before co-signing.
  check(BigInt(defaultCost) + diff.priorityDelta <= BigInt(MAX_SPONSOR_FEE),
    "The wallet’s priority fee exceeds the sponsored limit. Nothing was submitted to Solana. Try a lower priority fee or use a funded wallet.");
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

type Source = { address: string; programId: string; lamports: number; mint: string; amount: bigint;
  reward?: NativeReward["source"]; rewardReserve?: number; pumpClose?: PumpRewardInfo; withdrawal?: number };

type Operations = ReturnType<typeof batchRequest>["operations"];
function validateOperations(input: unknown, addresses: string[]): asserts input is Operations {
  check(input && typeof input === "object");
  const { pumpCloses, withdrawals } = input as Operations;
  check(Array.isArray(pumpCloses) && Array.isArray(withdrawals) && pumpCloses.length <= 2 &&
    withdrawals.length + pumpCloses.length <= addresses.length &&
    withdrawals.every(w => w && typeof w === "object" && Number.isSafeInteger(w.excess) && w.excess > 0));
  const requested = [...pumpCloses, ...withdrawals.map(w => w.address)];
  check(new Set(requested).size === requested.length && requested.every(a => addresses.includes(a)));
}

// Both sides construct the same allowlisted operation from their own RPC. The
// server never takes balances, programs, fee recipients or percentages from JSON.
export async function prepareGasless(connection: Connection, sponsor: PublicKey, owner: PublicKey,
  addresses: string[], referral: Referral | null, review?: ScannedAccount[] | VersionedTransaction, expectedExcess?: number,
  rewards: NativeReward[] = [], operations: unknown = { pumpCloses: [], withdrawals: [] }) {
  const signed = Array.isArray(review) ? undefined : review;
  const selection = Array.isArray(review) ? review : undefined;
  if (rewards.length) check(selection && expectedExcess === undefined);
  validateOperations(operations, addresses);
  const { pumpCloses, withdrawals } = operations;
  const mixed = pumpCloses.length > 0 || withdrawals.length > 0;
  if (mixed) check(expectedExcess === undefined && (selection || signed));
  if (selection) {
    check(selection.length + rewards.length + withdrawals.length <= MAX_SPONSORED);
    const expected = [...new Set([...selection, ...withdrawals, ...rewards].map(a => a.address))];
    check(expected.length === addresses.length && expected.every((a, i) => a === addresses[i]));
    check(mixed || rewards.length ? selection.every(a => sponsorable(a) ||
      (pumpRent(a) && pumpCloses.includes(a.address))) : sponsorableSelection(selection));
  }
  const treasury = new PublicKey(FEE_WALLET);
  const ref = referralKey(owner, referral, sponsor);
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
  if (expectedExcess !== undefined) check(!selection && sources.length === 1);
  // Reuse the scanner's full checks, including stable and wrapped cashback,
  // pending incentives and volume. Match these reads against the snapshot.
  const pumpAccounts = pumpCloses.length ? await fetchPumpRewards(connection, owner) : [];
  // Only deterministic wallet PDAs qualify. Never take a program, instruction,
  // vault recipient or reward amount from the submit request.
  const creator = nativeCreatorVault(owner);
  const cashback = accumulatorAddress(owner, PUMP_PROGRAM_ID);
  const rows: Source[] = await Promise.all(sources.map(async (source, i): Promise<Source> => {
    const info = states[i + 3];
    check(info && !info.executable && Number.isSafeInteger(info.lamports) && info.lamports > 0);
    const address = source.toBase58();
    const excess = expectedExcess ?? withdrawals.find(w => w.address === address)?.excess;
    if (excess !== undefined) {
      check(supported(info.owner.toBase58()) && !selection?.some(a => a.address === address));
      const item = await inspectSource(connection, source, info);
      check(directAuthority(item) && item.authority === owner.toBase58() && item.excess === excess,
        "The stranded SOL amount or authority changed. Rescan this account.");
      return { address, programId: item.program, lamports: item.excess, mint: item.mint ?? address,
        amount: 0n, withdrawal: item.reserve };
    }
    if (pumpCloses.includes(address)) {
      const live = pumpAccounts.find(a => a.address === address);
      check(live && live.lamports === info.lamports && live.info.programId === info.owner.toBase58() &&
        (!live.reasons.length || live.info.cashbackLamports),
        "Pump rent or pending rewards changed. Rescan before closing.");
      const claim = live.info.cashbackLamports;
      if (selection) {
        const close = selection[i];
        const paired = rewards.find(r => r.address === address);
        check(close && pumpRent(close) && close.address === address && close.programId === live.info.programId &&
          close.lamports === info.lamports - (claim ?? 0) && close.pump?.cashbackLamports === claim &&
          (claim ? paired?.source === "pump" && paired.lamports === claim : !paired));
      }
      return { address, programId: live.info.programId, mint: "", amount: 0n, lamports: info.lamports,
        pumpClose: live.info, reward: claim ? "pump" : undefined };
    }
    const reward = source.equals(creator) ? "pumpCreator" : source.equals(cashback) ? "pump" : null;
    if (reward) {
      check(signed || selection);
      const programId = info.owner.toBase58();
      if (reward === "pumpCreator") check(info.owner.equals(SystemProgram.programId) && !info.data.length);
      else check(!validateAccumulator(Buffer.from(info.data), programId, owner, PUMP_PROGRAMS[0]!));
      const rewardReserve = reward === "pumpCreator" ? minimum : await rentFloor(connection, info.data.length);
      const lamports = info.lamports - rewardReserve;
      check(lamports > 0);
      if (selection) {
        const item = rewards.find(r => r.address === address);
        check(item && item.address === address && item.source === reward && item.lamports === lamports,
          "The Pump.fun reward changed. Rescan to review the new amount.");
      }
      return { address, programId, lamports, mint: WSOL_MINT, amount: 0n, reward, rewardReserve };
    }
    check(supported(info.owner.toBase58()));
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
      check(selected && selected.address === source.toBase58() && selected.programId === programId && selected.mint === mint &&
        selected.lamports === info.lamports && selected.amountRaw === account.amount.toString() &&
        selected.burn === (account.amount > 0n));
    } else if (!signed) check(account.amount === 0n);
    return { address: source.toBase58(), programId, lamports: info.lamports, mint, amount: account.amount };
  }));
  const reserve = expectedExcess === undefined ? undefined : rows[0]?.withdrawal;
  const hasRewards = rows.some(a => a.reward);
  if (selection) check(rows.filter(a => a.reward).length === rewards.length);
  check(rows.length + rows.filter(a => a.pumpClose && a.reward).length <= MAX_SPONSORED);
  const burnRaw = rows.reduce((total, row) => total + row.amount, 0n);
  check(!(mixed || hasRewards) || burnRaw === 0n);
  check(burnRaw < USDC_CENT, "Select less than 0.01 USDC in total for gasless cleanup.");
  const gross = rows.reduce((n, a) => n + a.lamports, 0);
  check(Number.isSafeInteger(gross * 10_000));
  const { fee, net } = gaslessQuote(gross);
  const balance = wallet?.lamports ?? 0;
  if (hasRewards && !signed) {
    const gap = rewardShortfall(gross);
    if (gap) throw new GaslessError(rewardHint(gap));
  }
  if (balance + net < minimum) {
    if (hasRewards) throw new GaslessError(
      `Your wallet would be ${sol(minimum - balance - net)} below Solana’s minimum balance. Add an eligible empty account or wait for more rewards.`);
    throw new GaslessError(reserve !== undefined
      ? "This recovery alone is below the minimum wallet balance. Add SOL or recover more rent first."
      : "Select more empty accounts to meet Solana’s minimum wallet balance.");
  }
  // Share the combined fee once. Keep small rewards eligible by reserving
  // 3x the planned cost first. Recheck actual cost on the signed message below.
  const requested = ref && referral ? Number(referralAmount(BigInt(fee), referral.shareBps)) : 0;
  const share = hasRewards ? Math.min(requested, Math.max(0, fee - defaultCost * REWARD_COST_MULTIPLE)) : requested;
  const recipient = states.at(-1);
  const referralFee = ref && (recipient
    ? recipient.owner.equals(SystemProgram.programId) && !recipient.executable && !recipient.data.length
    : share >= minimum) ? share : 0;
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: UNITS }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRICE }),
    ...rows.flatMap((a, i) => {
      const source = sources[i]!;
      if (a.withdrawal !== undefined) return [withdrawExcess(source, owner, new PublicKey(a.programId))];
      if (a.pumpClose) {
        const close = createClosePumpRewardsInstruction(owner, a.address, a.pumpClose);
        return a.reward ? [vaultBalanceGuard(source, BigInt(a.lamports)), nativeRewardInstruction(owner, a.reward), close] : [close];
      }
      if (a.reward) return [vaultBalanceGuard(source, BigInt(a.lamports + a.rewardReserve!)),
        nativeRewardInstruction(owner, a.reward)];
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
  else check(!sizeIssue(tx, rows.length), "Select fewer items to leave room for wallet checks.");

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
  if (hasRewards) {
    const gap = rewardShortfall(gross, cost, referralFee);
    if (gap) throw new GaslessError(rewardHint(gap));
  }
  const after = sim.accounts;
  if (hasRewards && sim.logs?.some(line => line.includes("Creator account does not have enough rent-exemption lamports"))) {
    throw new GaslessError("Pump.fun could not pay this wallet. Select an eligible empty account with the reward or fund your wallet first.");
  }
  check(!sim.err && after && after.length === keys.length && after[0]?.lamports === balance + net &&
    after[1]?.lamports === payer.lamports - cost && after[2]?.lamports === service.lamports + fee - referralFee &&
    rows.every((row, i) => {
      const post = after[i + 3];
      if (row.withdrawal !== undefined) return post?.lamports === row.withdrawal && post.owner === row.programId &&
        post.data[1] === "base64" && post.data[0] === states[i + 3]!.data.toString("base64");
      if (row.pumpClose || !row.reward) return post === null || post?.lamports === 0;
      return !!post && post.lamports === row.rewardReserve && post.owner === row.programId;
    }) &&
    (!referralFee || after.at(-1)?.lamports === (states.at(-1)?.lamports ?? 0) + referralFee) &&
    (signed || !computeIssue(UNITS, sim.unitsConsumed, rows.length)),
    "Cleanup simulation did not match the expected return. Rescan and try again.");
  return { tx, rows, gross, fee, net, cost, referralFee, burnRaw, reserve };
}
