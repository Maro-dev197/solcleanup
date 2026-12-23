/**
 * Transaction builder for closing empty token accounts.
 *
 * Each batch is one v0 transaction:
 *   1. ComputeBudget.setComputeUnitLimit   (simulated, then padded)
 *   2. ComputeBudget.setComputeUnitPrice   (recent prioritization fee percentile)
 *   3. per account: [burnChecked, dust only] + [harvestWithheldTokensToMint,
 *      Token-2022 with withheld fees only] + closeAccount; or, for a pump.fun
 *      reward account, pump.fun's close_user_volume_accumulator
 *      (owner = user, destination = user; a burn costs 3 slots)
 *   4. SystemProgram.transfer → FEE_WALLET (rent fee plus any paired cashback fee)
 *      With a referrer, the same fee is split: the referrer's share (basis points of the fee) goes
 *      to the referrer in a second transfer. The user pays the same total.
 *
 * The fee settles atomically with the closes: if the transaction fails,
 * nothing is closed and no fee moves. Every transaction is simulated before
 * the wallet is asked to sign; a failing simulation never reaches the wallet.
 */
import {
  ComputeBudgetProgram,
  type Connection,
  PublicKey,
  SystemProgram,
  type TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type ParsedAccountData,
} from "@solana/web3.js";
import { createClosePumpRewardsInstruction, nativeCashbackInstruction, recheckPumpRewards } from "./pump";
import { createBurnCheckedInstruction, createCloseAccountInstruction, createHarvestWithheldTokensToMintInstruction } from "@solana/spl-token";
import {
  BURN_SLOT_COST,
  GROUP_SWAP_MIN_USD,
  CU_PADDING_FLAT,
  CU_PADDING_PER_CLOSE,
  CU_PADDING_RATIO,
  CU_SIMULATION_LIMIT,
  clampShareBps,
  FEE_BPS,
  FEE_WALLET,
  LAMPORTS_PER_SIGNATURE,
  MAX_CLOSES_PER_TX,
  PRIORITY_FEE_MAX,
  PRIORITY_FEE_MIN,
  PRIORITY_FEE_PERCENTILE,
  TOKEN_PROGRAM_ID,
  VALUE_THRESHOLD_USD,
} from "./config";
import { isDomainMint } from "./discover/domains";
import { mustPreserve, protectedDomain, rewardFeeFor } from "./cleanup";
import { fetchPrices } from "./market";
import { BatchSigningError, checkWalletBlockhash, signBatch, signReviewed, type ConfirmNetworkFee, type FeeQuote } from "./walletBatch";
import { sendWalletClose, type CloseSender } from "./walletClose";
import { computeIssue, sizeIssue, walletByteLimit } from "./walletBudget";
import { decodeError, isUserRejection } from "./errors";
import { feeFor, type ScannedAccount } from "./scan";
import { createBurnNftInstruction } from "./nft";
import { createBurnCnftInstruction, fetchCnftProof } from "./cnft";

export interface Batch {
  index: number;
  accounts: ScannedAccount[];
  rentLamports: number;
  /** Rent fee only. Paired cashback is quoted separately. */
  feeLamports: number;
  /** Referrer wallet receiving part of the fee, if any. */
  referrer?: string;
  /** The referrer's share of the fee, in basis points (from their code, capped). */
  referralBps: number;
  /** Part of feeLamports that goes to the referrer. */
  referralLamports: number;
}

/** The referrer's cut of a fee, rounded down to the lamport. */
export const referralFor = (feeLamports: number, bps: number): number => Math.floor((feeLamports * clampShareBps(bps)) / 10_000);

/** Who referred this claim and at what rate. */
export interface Referral {
  wallet: string;
  shareBps: number;
}

/** Recompute fee and referral for a given rent, keeping the batch's referrer. */
function withRent(b: Batch, rent: number, referrer: string | undefined = b.referrer): Batch {
  const fee = feeFor(rent);
  return { ...b, rentLamports: rent, feeLamports: fee, referrer, referralLamports: referrer ? referralFor(fee, b.referralBps) : 0 };
}

export interface SimulatedBatch extends Batch {
  computeUnitLimit: number;
  priorityMicroLamports: number;
  networkFeeLamports: number;
  /** Null when simulation passed. */
  simulationError: string | null;
  instructionCount: number;
}

export interface Plan {
  batches: SimulatedBatch[];
  /** Batches that passed simulation. */
  ready: SimulatedBatch[];
  priorityMicroLamports: number;
  totals: {
    accounts: number;
    grossLamports: number;
    feeLamports: number;
    networkFeeLamports: number;
    netLamports: number;
  };
}

export interface PreflightOffender {
  account: ScannedAccount;
  uiAmount: number;
  valueUsd: number | null;
  reason: string;
}

export type BatchOutcome =
  | { index: number; ok: true; signature: string; accounts: number; rentLamports: number; feeLamports: number; netLamports?: number }
  | { index: number; ok: false; signature: string | null; accounts: number; rentLamports: number; feeLamports: number; error: string; unverified?: boolean };

export interface ExecutionProgress {
  phase: "preparing" | "signing" | "sending" | "done";
  batchIndex: number;
  batchCount: number;
  grouped?: boolean;
  closedAccounts: number;
  recoveredLamports: number;
  outcomes: BatchOutcome[];
}

/** Minimal wallet surface we depend on — satisfied by wallet-adapter's useWallet(). */
export interface SigningWallet {
  publicKey: PublicKey;
  sendClose?: CloseSender;
  sendCreator?: CloseSender;
  confirmNetworkFee?: ConfirmNetworkFee;
  signTransaction?: <T extends VersionedTransaction>(tx: T) => Promise<T>;
  signAllTransactions?: <T extends VersionedTransaction>(txs: T[]) => Promise<T[]>;
}

const feeWallet = new PublicKey(FEE_WALLET);

// ---------------------------------------------------------------------------
// Batching
// ---------------------------------------------------------------------------

// A harvest adds the mint key and one small instruction (the mint is already in a burn).
const slotCost = (a: ScannedAccount) =>
  a.kind === "pump"
    ? 2
    : a.kind === "token" ? (a.burn ? BURN_SLOT_COST + (a.harvest ? 1 : 0) : a.harvest ? 2 : 1) : BURN_SLOT_COST;
/**
 * Largest transaction we build for these accounts: the hard limit minus room for
 * the guard instructions the wallet adds, which grow with each account closed.
 */
export const txByteBudget = (slice: ScannedAccount[]): number =>
  walletByteLimit(rentSources(slice).length);
const DUMMY_BLOCKHASH = "11111111111111111111111111111111";

const toBatch = (slice: ScannedAccount[], index: number, referral?: Referral): Batch =>
  withRent(
    { index, accounts: slice, rentLamports: 0, feeLamports: 0, referralLamports: 0, referralBps: referral ? clampShareBps(referral.shareBps) : 0 },
    slice.reduce((sum, a) => sum + a.lamports, 0),
    referral?.wallet,
  );

/** Split between complete operations. Never drop budget instructions to force a fit. */
function fitBatch(owner: PublicKey, batch: Batch, reservedBytes: number): Batch | null {
  const budget = txByteBudget(batch.accounts) - reservedBytes;
  try {
    const ixs = buildInstructions(owner, batch, CU_SIMULATION_LIMIT, PRIORITY_FEE_MAX);
    return compile(owner, ixs, DUMMY_BLOCKHASH).serialize().length <= budget ? batch : null;
  } catch {
    return null;
  }
}

/**
 * Split selected accounts into transactions: at most MAX_CLOSES_PER_TX slots
 * (burns cost more) and, when the owner is known, never over txByteBudget, so
 * the wallet's guard instructions still fit (an account too large for that on
 * its own still goes alone).
 * Without an owner (UI estimates) only the slot cap applies.
 */
export function makeBatches(accounts: ScannedAccount[], owner?: PublicKey, referral?: Referral, reservedBytes = 0): Batch[] {
  const closable = accounts.filter((a) => a.closable);
  const groups: ScannedAccount[][] = [];
  let current: ScannedAccount[] = [];
  let used = 0;
  for (const a of closable) {
    const tooMany = used + slotCost(a) > MAX_CLOSES_PER_TX;
    const next = [...current, a];
    const tooBig = owner !== undefined && current.length > 0 && !fitBatch(owner, toBatch(next, 0, referral), reservedBytes);
    if ((tooMany || tooBig) && current.length > 0) {
      groups.push(current);
      current = [];
      used = 0;
    }
    current.push(a);
    used += slotCost(a);
  }
  if (current.length > 0) groups.push(current);
  return groups.map((g, i) => {
    const batch = toBatch(g, i, referral);
    return owner ? fitBatch(owner, batch, reservedBytes) ?? batch : batch;
  });
}

/** Number of burn instructions in a batch. */
export const burnsIn = (b: Batch): number => b.accounts.filter((a) => a.burn).length;

/** The exact instruction list for one batch. */
export function buildInstructions(
  owner: PublicKey,
  batch: Batch,
  computeUnitLimit: number,
  priorityMicroLamports: number,
): TransactionInstruction[] {
  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnitLimit }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityMicroLamports }),
  ];
  for (const a of batch.accounts) {
    if (protectedDomain(a)) throw new Error("Protected .sol domains cannot be burned.");
    if (a.kind === "nft" && a.nft) {
      // Token Metadata burns the NFT and closes token, metadata and edition accounts in one go.
      ixs.push(createBurnNftInstruction(owner, new PublicKey(a.mint), new PublicKey(a.address), a.nft));
      continue;
    }
    if (a.kind === "cnft" && a.cnft) {
      ixs.push(createBurnCnftInstruction(owner, a.cnft));
      continue;
    }
    if (a.kind === "pump" && a.pump) {
      // Claim first, atomically. Only the reserve contributes to the rent fee.
      if (a.pump.cashbackLamports) ixs.push(nativeCashbackInstruction(owner));
      ixs.push(createClosePumpRewardsInstruction(owner, a.address, a.pump));
      continue;
    }
    if (mustPreserve(a)) throw new Error("This balance requires a swap and cannot be burned.");
    if (a.burn) {
      // Burn exactly the scanned balance. If it changed, burnChecked or the
      // close fails and the whole transaction reverts, fee included.
      ixs.push(
        createBurnCheckedInstruction(
          new PublicKey(a.address),
          new PublicKey(a.mint),
          owner,
          BigInt(a.amountRaw),
          a.decimals,
          [],
          new PublicKey(a.programId),
        ),
      );
    }
    if (a.harvest) {
      // Withheld Token-2022 transfer fees block the close. They belong to the
      // token's fee authority, not the user; this permissionless instruction
      // moves them from this account to the mint so the account can close.
      ixs.push(createHarvestWithheldTokensToMintInstruction(new PublicKey(a.mint), [new PublicKey(a.address)], new PublicKey(a.programId)));
    }
    ixs.push(
      createCloseAccountInstruction(
        new PublicKey(a.address),
        owner, // destination: rent goes back to the user
        owner, // authority: the user
        [],
        new PublicKey(a.programId),
      ),
    );
  }
  // Fee is computed from this batch's rent only, using the same function the UI shows.
  const fee = Math.floor((batch.rentLamports * FEE_BPS) / 10_000);
  const referral = batch.referrer ? Math.min(fee, batch.referralLamports) : 0;
  // Paired Pump cashback is excluded from rent. Include its own fee once in
  // the same transfer so the message size and rent referral stay unchanged.
  const cashbackFee = batch.accounts.reduce((sum, a) => sum +
    (a.kind === "pump" ? rewardFeeFor(BigInt(a.pump?.cashbackLamports ?? 0)) : 0n), 0n);
  const service = BigInt(fee - referral) + cashbackFee;
  if (service > 0n) {
    ixs.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: feeWallet, lamports: service }));
  }
  if (batch.referrer && referral > 0) {
    ixs.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: new PublicKey(batch.referrer), lamports: referral }));
  }
  return ixs;
}

function compile(owner: PublicKey, ixs: TransactionInstruction[], blockhash: string): VersionedTransaction {
  const message = new TransactionMessage({ payerKey: owner, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
  return new VersionedTransaction(message);
}

// ---------------------------------------------------------------------------
// Fees
// ---------------------------------------------------------------------------

/**
 * Priority fee: the configured percentile of recent non-zero prioritization
 * fees for the accounts we write to, clamped to sane bounds.
 */
export async function estimatePriorityFee(connection: Connection, writable: PublicKey[]): Promise<number> {
  const clamp = (n: number) => Math.min(PRIORITY_FEE_MAX, Math.max(PRIORITY_FEE_MIN, Math.ceil(n)));
  // 1. The RPC's own estimate for these accounts, when it has one (Helius).
  try {
    const res = await fetch(connection.rpcEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "solcleanup-fee",
        method: "getPriorityFeeEstimate",
        params: [{ accountKeys: [TOKEN_PROGRAM_ID, ...writable.slice(0, 20).map((k) => k.toBase58())], options: { priorityLevel: "High" } }],
      }),
    });
    const json = (await res.json()) as { result?: { priorityFeeEstimate?: number } };
    const estimate = json.result?.priorityFeeEstimate;
    if (typeof estimate === "number" && Number.isFinite(estimate) && estimate > 0) return clamp(estimate);
  } catch {
    /* not supported by this RPC: fall through */
  }
  // 2. Recent fees on these accounts, else across the network.
  try {
    const pick = async (accounts?: PublicKey[]) => {
      const recent = await connection.getRecentPrioritizationFees(accounts ? { lockedWritableAccounts: accounts.slice(0, 128) } : undefined);
      const fees = recent.map((f) => f.prioritizationFee).filter((f) => f > 0).sort((x, y) => x - y);
      return fees.length ? (fees[Math.min(fees.length - 1, Math.floor(fees.length * PRIORITY_FEE_PERCENTILE))] ?? 0) : 0;
    };
    return clamp(Math.max(await pick(writable), await pick()));
  } catch {
    return PRIORITY_FEE_MIN;
  }
}

export const networkFeeFor = (computeUnitLimit: number, microLamports: number): number =>
  LAMPORTS_PER_SIGNATURE + Math.ceil((computeUnitLimit * microLamports) / 1_000_000);

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

async function simulate(
  connection: Connection,
  owner: PublicKey,
  batch: Batch,
  priority: number,
  blockhash: string,
): Promise<{ unitsConsumed: number | null; error: string | null; reclaimed: number | null }> {
  const tx = compile(owner, buildInstructions(owner, batch, CU_SIMULATION_LIMIT, priority), blockhash);
  const sources = rentSources(batch.accounts);
  const size = sizeIssue(tx, sources.length);
  if (size) return { unitsConsumed: null, error: size, reclaimed: null };
  const sim = await connection.simulateTransaction(tx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
    accounts: { encoding: "base64", addresses: sources.map((x) => x.address) },
  });
  if (sim.value.err) {
    return { unitsConsumed: null, error: decodeError(sim.value.err, sim.value.logs ?? undefined), reclaimed: null };
  }
  // Rent actually released = lamports before − lamports left after the simulated transaction.
  const post = sim.value.accounts;
  const reclaimed = post && post.length === sources.length
    ? sources.reduce((sum, x, i) => sum + x.lamports - (post[i]?.lamports ?? 0), 0)
    : null;
  return { unitsConsumed: sim.value.unitsConsumed ?? null, error: null, reclaimed };
}

/** Every account a batch closes, with its lamports at scan time. */
function rentSources(accounts: ScannedAccount[]): { address: string; lamports: number }[] {
  return accounts.flatMap((a) => {
    if (a.kind === "cnft") return [];
    if (a.kind === "nft" && a.nft) {
      const extra = a.nft.sources.reduce((s, x) => s + x.lamports, 0);
      return [{ address: a.address, lamports: a.lamports - extra }, ...a.nft.sources];
    }
    return [{ address: a.address, lamports: a.lamports }];
  });
}

const padUnits = (units: number | null, accounts: number, closed: number): number =>
  units === null
    ? 10_000 + accounts * 4_000 + closed * CU_PADDING_PER_CLOSE // conservative fallback if the RPC omits unitsConsumed
    : Math.ceil(units * CU_PADDING_RATIO) + CU_PADDING_FLAT + closed * CU_PADDING_PER_CLOSE;

/**
 * Build and simulate every batch. Failed simulations are kept in the plan with
 * a decoded error so the UI can show them; they are never sent to the wallet.
 */
export async function planClose(
  connection: Connection,
  owner: PublicKey,
  accounts: ScannedAccount[],
  onProgress?: (done: number, total: number) => void,
  referredBy?: Referral,
): Promise<Plan> {
  // Never let a wallet refer itself; a 0% rate means no referral transfer at all.
  const referral = referredBy && referredBy.wallet !== owner.toBase58() && clampShareBps(referredBy.shareBps) > 0 ? referredBy : undefined;
  const referrer = referral?.wallet;
  // cNFTs need a fresh Merkle proof before their transaction can be built or sized.
  const prepared: ScannedAccount[] = [];
  for (const a of accounts) {
    if (a.kind === "cnft" && a.cnft) {
      const proof = await fetchCnftProof(connection, a.address, a.cnft.canopyDepth);
      prepared.push({ ...a, cnft: { ...a.cnft, proof } });
    } else {
      prepared.push(a);
    }
  }
  const batches = makeBatches(prepared, owner, referral);
  const writable = batches.flatMap((b) => b.accounts.map((a) => new PublicKey(a.address)));
  const priority = await estimatePriorityFee(connection, writable);
  const [{ blockhash }, feeWalletLamports, rentMinimum, referrerLamports] = await Promise.all([
    connection.getLatestBlockhash("confirmed"),
    connection.getBalance(feeWallet, "confirmed").catch(() => null),
    connection.getMinimumBalanceForRentExemption(0).catch(() => 890_880),
    referrer ? connection.getBalance(new PublicKey(referrer), "confirmed").catch(() => null) : Promise.resolve(null),
  ]);
  // An empty wallet can't receive less than the rent-exempt minimum. Rather than
  // fail the claim, that batch pays its whole fee to the service wallet.
  const referralFits = (b: Batch) => !b.referrer || b.referralLamports === 0 || referrerLamports !== 0 || b.referralLamports >= rentMinimum;
  // Same fee, no referral transfer. (Not withRent(b, rent, undefined): its
  // default parameter would quietly put the referrer back.)
  const withoutReferral = (b: Batch): Batch => ({ ...b, referrer: undefined, referralLamports: 0 });

  const simulated: SimulatedBatch[] = [];
  for (const original of batches) {
    let batch = referralFits(original) ? original : withoutReferral(original);
    let result: { unitsConsumed: number | null; error: string | null; reclaimed: number | null };
    try {
      result = await simulate(connection, owner, batch, priority, blockhash);
      // Charge the fee on what the chain really returns (NFT metadata can hold
      // less than its scan-time balance). Re-simulate if the amount changed.
      if (!result.error && result.reclaimed !== null && result.reclaimed >= 0 && result.reclaimed !== batch.rentLamports) {
        batch = withRent(batch, result.reclaimed);
        if (!referralFits(batch)) batch = withoutReferral(batch);
        result = await simulate(connection, owner, batch, priority, blockhash);
      }
    } catch (e) {
      result = { unitsConsumed: null, error: decodeError(e), reclaimed: null };
    }
    // A system account can't be created with less than the rent-exempt minimum,
    // so small fees fail until the fee wallet holds some SOL. Say so plainly.
    if (result.error && feeWalletLamports === 0 && batch.feeLamports > 0 && batch.feeLamports < rentMinimum) {
      result.error =
        "SolCleanup's fee wallet isn't set up yet, so this can't go through right now. Please try again later";
    }
    const cu = padUnits(result.unitsConsumed, batch.accounts.length, rentSources(batch.accounts).length);
    simulated.push({
      ...batch,
      computeUnitLimit: cu,
      priorityMicroLamports: priority,
      networkFeeLamports: networkFeeFor(cu, priority),
      simulationError: result.error ?? computeIssue(cu, result.unitsConsumed ?? undefined, rentSources(batch.accounts).length),
      instructionCount: buildInstructions(owner, batch, cu, priority).length,
    });
    onProgress?.(simulated.length, batches.length);
  }

  const ready = simulated.filter((b) => b.simulationError === null);
  const gross = ready.reduce((s, b) => s + b.rentLamports, 0);
  const fee = ready.reduce((s, b) => s + b.feeLamports, 0);
  const network = ready.reduce((s, b) => s + b.networkFeeLamports, 0);
  return {
    batches: simulated,
    ready,
    priorityMicroLamports: priority,
    totals: {
      accounts: ready.reduce((s, b) => s + b.accounts.length, 0),
      grossLamports: gross,
      feeLamports: fee,
      networkFeeLamports: network,
      netLamports: gross - fee - network,
    },
  };
}

// ---------------------------------------------------------------------------
// Pre-flight safety check
// ---------------------------------------------------------------------------

/** True when a parsed Token-2022 account holds withheld transfer fees. */
function hasWithheldFees(info: Record<string, unknown>): boolean {
  const exts = Array.isArray(info.extensions) ? (info.extensions as { extension?: string; state?: { withheldAmount?: unknown } }[]) : [];
  return exts.some((e) => e.extension === "transferFeeAmount" && String(e.state?.withheldAmount ?? "0") !== "0");
}

/**
 * Re-read every selected account right before signing. Blocks if any account
 * is no longer empty, changed owner, became frozen, or disappeared. Values
 * over $1 are named explicitly so the UI can show a warning modal.
 */
export async function preflightCheck(
  connection: Connection,
  owner: PublicKey,
  accounts: ScannedAccount[],
): Promise<PreflightOffender[]> {
  const offenders: PreflightOffender[] = [];
  const ownerStr = owner.toBase58();
  // cNFTs have no token account; their proof is checked by simulation instead.
  // pump.fun reward accounts aren't token accounts: re-read and re-check them on their own.
  const pumpProblems = await recheckPumpRewards(connection, owner, accounts.filter((a) => a.kind === "pump"));
  for (const a of accounts) {
    const reason = a.kind === "pump" ? pumpProblems.get(a.address) : undefined;
    if (reason) offenders.push({ account: a, uiAmount: 0, valueUsd: null, reason });
  }
  const possibleDomains = accounts.filter(a => a.kind === "nft" ||
    (a.kind === "token" && a.burn && a.decimals === 0 && a.amountRaw === "1"));
  for (const account of possibleDomains) {
    if (protectedDomain(account) || await isDomainMint(connection, account.mint).catch(() => true)) {
      offenders.push({ account, uiAmount: 1, valueUsd: null, reason: "Possible .sol domain. Burn disabled." });
    }
  }
  const burnMints = accounts.filter((a) => a.kind === "token" && a.burn).map((a) => a.mint);
  const prices = burnMints.length ? await fetchPrices(burnMints) : new Map<string, number>();
  const tokenAccounts = accounts.filter((a) => a.kind !== "cnft" && a.kind !== "pump");
  for (let i = 0; i < tokenAccounts.length; i += 100) {
    const slice = tokenAccounts.slice(i, i + 100);
    const infos = await connection.getMultipleParsedAccounts(
      slice.map((a) => new PublicKey(a.address)),
      { commitment: "confirmed" },
    );
    infos.value.forEach((info, j) => {
      const acct = slice[j];
      if (!acct) return;
      if (!info) {
        offenders.push({ account: acct, uiAmount: 0, valueUsd: null, reason: "Account no longer exists (already closed?)" });
        return;
      }
      const data = info.data as ParsedAccountData | Buffer;
      const parsed = !Buffer.isBuffer(data) && typeof data === "object" && "parsed" in data ? (data.parsed as { info?: Record<string, unknown> }) : null;
      const inf = parsed?.info;
      if (!inf) {
        offenders.push({ account: acct, uiAmount: 0, valueUsd: null, reason: "Account data could not be verified" });
        return;
      }
      const ta = (inf.tokenAmount ?? {}) as { amount?: string; uiAmount?: number };
      const ui = typeof ta.uiAmount === "number" ? ta.uiAmount : 0;
      if (inf.owner !== ownerStr) {
        offenders.push({ account: acct, uiAmount: ui, valueUsd: null, reason: "Owner changed" });
      } else if (inf.state === "frozen" && acct.nft?.tokenRecord == null) {
        offenders.push({ account: acct, uiAmount: ui, valueUsd: null, reason: "Account is frozen" });
      } else if (!acct.harvest && acct.kind === "token" && hasWithheldFees(inf)) {
        offenders.push({ account: acct, uiAmount: ui, valueUsd: null, reason: "Now holds withheld transfer fees: rescan to include them" });
      } else if (acct.burn) {
        const price = prices.get(acct.mint);
        if (acct.kind === "token" && (mustPreserve(acct) || (price !== undefined && acct.uiAmount * price >= GROUP_SWAP_MIN_USD))) {
          offenders.push({ account: acct, uiAmount: ui, valueUsd: acct.valueUsd, reason: "Balance protected. Rescan to review swap options." });
        } else if (acct.kind === "token" && acct.priceUsd !== null && price === undefined) {
          offenders.push({ account: acct, uiAmount: ui, valueUsd: acct.valueUsd, reason: "Price could not be rechecked. Try again." });
        } else if (ta.amount !== acct.amountRaw) {
          offenders.push({ account: acct, uiAmount: ui, valueUsd: null, reason: "Balance changed since the scan" });
        }
      } else if (ta.amount !== "0") {
        const value = acct.priceUsd !== null ? ui * acct.priceUsd : null;
        offenders.push({
          account: acct,
          uiAmount: ui,
          valueUsd: value,
          reason:
            value !== null && value >= VALUE_THRESHOLD_USD
              ? `Now holds a balance worth about $${value.toFixed(2)}`
              : "Now holds a non-zero balance",
        });
      }
    });
  }
  return offenders;
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Send a signed transaction and wait for it to be confirmed, quickly:
 *  - every send keeps the RPC's preflight check (the user may have waited
 *    in their wallet since our simulation; a failing transaction shouldn't land);
 *  - status is checked every 400 ms instead of waiting seconds between looks;
 *  - the same signed bytes are re-sent every 2 s until it lands, so a dropped
 *    packet doesn't leave it waiting (re-sending is safe: same signature).
 * Resolves with the signature and the transaction error (null on success).
 * Throws "expired" once the blockhash can no longer land.
 */
export async function sendAndConfirm(
  connection: Connection,
  raw: Uint8Array,
  lastValidBlockHeight: number,
  onBroadcast?: (signature: string) => void,
  refreshedBlockhash?: string,
): Promise<{ signature: string; err: unknown }> {
  const options = { skipPreflight: false, preflightCommitment: "confirmed" as const, maxRetries: 0 };
  const signature = await connection.sendRawTransaction(raw, options);
  onBroadcast?.(signature);
  let lastSend = Date.now();
  let lastHeightCheck = 0;
  for (;;) {
    const status = (await connection.getSignatureStatuses([signature])).value[0];
    if (status?.err) return { signature, err: status.err };
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return { signature, err: null };
    const now = Date.now();
    if (now - lastHeightCheck >= 2000) {
      lastHeightCheck = now;
      // The reviewed block's height still bounds submission. Once sent, track
      // the signed blockhash so a newer wallet hash isn't reported expired early.
      const expired = refreshedBlockhash
        ? !(await connection.isBlockhashValid(refreshedBlockhash, { commitment: "confirmed" })).value
        : await connection.getBlockHeight("confirmed") > lastValidBlockHeight;
      if (expired) {
        // One last look in case it landed in the final slot.
        const last = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
        if (last?.err) return { signature, err: last.err };
        if (last?.confirmationStatus === "confirmed" || last?.confirmationStatus === "finalized") return { signature, err: null };
        throw new Error("Transaction expired: blockhash no longer valid");
      }
    }
    if (now - lastSend >= 2000) {
      lastSend = now;
      void connection.sendRawTransaction(raw, options).catch(() => undefined);
    }
    await sleep(400);
  }
}

/** Keep individual transaction budgets and simulations. Ask for the signatures
 * together when the adapter supports it, and confirm each result in order. */
export async function executePlan(
  connection: Connection,
  wallet: SigningWallet,
  plan: Plan,
  onProgress: (p: ExecutionProgress) => void,
  current: () => boolean = () => true,
): Promise<BatchOutcome[]> {
  const owner = wallet.publicKey;
  const outcomes: BatchOutcome[] = [];
  const total = plan.ready.length;
  let closed = 0;
  let recovered = 0;
  const emit = (phase: ExecutionProgress["phase"], batchIndex: number) =>
    onProgress({ phase, batchIndex, batchCount: total, closedAccounts: closed, recoveredLamports: recovered, outcomes: [...outcomes] });
  const failed = (batch: SimulatedBatch, error: string, signature: string | null = null): BatchOutcome => ({
    index: batch.index,
    ok: false,
    signature,
    accounts: batch.accounts.length,
    rentLamports: batch.rentLamports,
    feeLamports: batch.feeLamports,
    error,
  });

  // Pick the route for the entire plan before opening the wallet. Only plain
  // rent closes may be broadcast by the wallet. Preserve grouped requests.
  const sendClose = (total === 1 || !wallet.signAllTransactions) && plan.ready.every(batch =>
    batch.accounts.length > 0 && batch.accounts.every(a => !a.burn &&
      (a.kind === "token" || (a.kind === "pump" && a.pump && !a.pump.cashbackLamports))))
    ? wallet.sendClose : undefined;
  if (!sendClose && !wallet.signTransaction && !wallet.signAllTransactions) {
    throw new BatchSigningError("This selection needs a wallet that supports signing Solana v0 transactions.");
  }
  if (!sendClose && (!wallet.signTransaction || (total > 1 && wallet.signAllTransactions))) {
    return executeAllAtOnce(connection, wallet, plan, onProgress, current);
  }

  emit("preparing", 1);
  for (let i = 0; i < plan.ready.length; i++) {
    const batch = plan.ready[i];
    if (!batch) continue;
    const position = i + 1;

    if (i > 0) emit("preparing", position);
    let lastValidBlockHeight: number;
    let signed: VersionedTransaction;
    const quote = closeFeeQuote(batch);
    try {
      if (!current()) break;
      if ((await preflightCheck(connection, owner, batch.accounts)).length) {
        throw new BatchSigningError("An account changed or couldn’t be verified. Scan again.");
      }
      if (sendClose) {
        const { context, value } = await connection.getLatestBlockhashAndContext("confirmed");
        const tx = await prepareCloseForSigning(connection, owner, batch, value.blockhash);
        if (!current()) break;
        emit("signing", position);
        const result = await sendWalletClose(connection, sendClose, tx, batch, context.slot,
          () => emit("sending", position));
        outcomes.push(result);
        if (!result.ok) {
          for (const rest of plan.ready.slice(i + 1)) outcomes.push(failed(rest, "Not sent"));
          break;
        }
        closed += result.accounts;
        recovered += result.netLamports;
        emit("sending", position);
        continue;
      }
      const block = await connection.getLatestBlockhash("confirmed");
      lastValidBlockHeight = block.lastValidBlockHeight;
      const tx = await prepareCloseForSigning(connection, owner, batch, block.blockhash);
      if (!current()) break;
      emit("signing", position);
      signed = await signReviewed(wallet, tx, { connection, current, quotes: [quote] });
      if (!current()) break;
      if (quote.refreshedBlockhash) await checkWalletBlockhash(connection, quote.refreshedBlockhash);
      if (quote.adjustedFee !== undefined && await connection.getBlockHeight("confirmed") > lastValidBlockHeight)
        throw new BatchSigningError("Approval expired. Rescan before signing.");
      if (!current()) break;
    } catch (e) {
      // The user said no (or the wallet errored): stop here, keep what landed.
      if (isUserRejection(e) && !outcomes.some((o) => o.ok)) throw e;
      if (e instanceof BatchSigningError && !outcomes.some(o => o.ok)) throw e;
      const reason = e instanceof BatchSigningError ? e.message : isUserRejection(e) ? "Not signed: you stopped in your wallet" : decodeError(e);
      for (const rest of plan.ready.slice(i)) outcomes.push(failed(rest, rest === batch ? reason : "Not sent"));
      break;
    }

    emit("sending", position);
    let signature: string | null = null;
    try {
      const sent = await sendAndConfirm(connection, signed.serialize(), lastValidBlockHeight, (sig) => { signature = sig; },
        quote.refreshedBlockhash);
      signature = sent.signature;
      if (sent.err) throw sent.err;
      closed += batch.accounts.length;
      recovered += batch.rentLamports - batch.feeLamports - (quote.adjustedFee ?? quote.fee);
      outcomes.push({
        index: batch.index,
        ok: true,
        signature,
        ...adjustedCloseNet(quote),
        accounts: batch.accounts.length,
        rentLamports: batch.rentLamports,
        feeLamports: batch.feeLamports,
      });
    } catch (e) {
      outcomes.push(failed(batch, decodeError(e), signature));
      for (const rest of plan.ready.slice(i + 1)) outcomes.push(failed(rest, "Not sent"));
      break;
    }
    emit("sending", position);
  }

  outcomes.sort((a, b) => a.index - b.index);
  emit("done", total);
  return outcomes;
}

function closeFeeQuote(batch: SimulatedBatch): FeeQuote {
  return { fee: batch.networkFeeLamports, net: batch.rentLamports - batch.feeLamports - batch.networkFeeLamports };
}

function adjustedCloseNet(quote: FeeQuote) {
  return quote.adjustedFee === undefined ? {} : { netLamports: quote.net + quote.fee - quote.adjustedFee };
}

async function prepareCloseForSigning(connection: Connection, owner: PublicKey, batch: SimulatedBatch, blockhash: string) {
  const tx = compile(owner, buildInstructions(owner, batch, batch.computeUnitLimit, batch.priorityMicroLamports), blockhash);
  const closes = rentSources(batch.accounts).length;
  const size = sizeIssue(tx, closes);
  if (size) throw new BatchSigningError(size);
  const sim = await connection.simulateTransaction(tx, { sigVerify: false, commitment: "confirmed" });
  if (sim.value.err) throw new BatchSigningError("A transaction failed simulation. Rescan before signing.");
  const problem = computeIssue(batch.computeUnitLimit, sim.value.unitsConsumed, closes);
  if (problem) throw new BatchSigningError(problem);
  return tx;
}

/** Every reviewed batch must still be valid before opening the wallet. */
async function executeAllAtOnce(
  connection: Connection,
  wallet: SigningWallet,
  plan: Plan,
  onProgress: (p: ExecutionProgress) => void,
  current: () => boolean,
): Promise<BatchOutcome[]> {
  const { publicKey: owner } = wallet;
  const outcomes: BatchOutcome[] = [];
  const total = plan.ready.length;
  let closed = 0;
  let recovered = 0;
  const emit = (phase: ExecutionProgress["phase"], batchIndex: number) =>
    onProgress({ phase, batchIndex, batchCount: total, grouped: true, closedAccounts: closed, recoveredLamports: recovered, outcomes: [...outcomes] });

  emit("preparing", 1);
  if ((await preflightCheck(connection, owner, plan.ready.flatMap((b) => b.accounts))).length)
    throw new BatchSigningError("Accounts changed. Scan again before signing.");
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const prepared: VersionedTransaction[] = [];
  for (const batch of plan.ready) {
    prepared.push(await prepareCloseForSigning(connection, owner, batch, blockhash));
  }
  const valid = async () => await connection.getBlockHeight("confirmed") <= lastValidBlockHeight && current();
  if (!await valid()) throw new BatchSigningError("Wallet changed or request expired. Rescan before signing.");
  emit("signing", 1);
  const quotes = plan.ready.map(closeFeeQuote);
  const signed = await signBatch(wallet, prepared, { connection, current, quotes });
  for (const [i, batch] of plan.ready.entries()) {
    emit("sending", i + 1);
    let signature: string | null = null;
    try {
      const hash = quotes[i]!.refreshedBlockhash;
      if (hash) await checkWalletBlockhash(connection, hash);
      if (!await valid()) throw new BatchSigningError("Wallet changed or request expired. Rescan for remaining accounts.");
      const sent = await sendAndConfirm(connection, signed[i]!.serialize(), lastValidBlockHeight, (sig) => { signature = sig; }, hash);
      if (sent.err) throw sent.err;
      closed += batch.accounts.length;
      recovered += batch.rentLamports - batch.feeLamports - (quotes[i]!.adjustedFee ?? quotes[i]!.fee);
      outcomes.push({
        index: batch.index, ok: true, signature: sent.signature,
        ...adjustedCloseNet(quotes[i]!),
        accounts: batch.accounts.length, rentLamports: batch.rentLamports, feeLamports: batch.feeLamports,
      });
    } catch (e) {
      for (const rest of plan.ready.slice(i)) {
        outcomes.push({
          index: rest.index, ok: false, signature: rest === batch ? signature : null,
          accounts: rest.accounts.length, rentLamports: rest.rentLamports, feeLamports: rest.feeLamports,
          error: rest === batch ? (e instanceof BatchSigningError ? e.message : "Couldn’t confirm. Check wallet activity before retrying.") : "Not sent",
        });
      }
      break;
    }
    emit("sending", i + 1);
  }
  emit("done", total);
  return outcomes;
}
