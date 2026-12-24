/**
 * Claim records for the admin dashboard.
 *
 * Every SolCleanup claim pays the fee wallet, so the fee wallet's public
 * history lists every claim. syncClaims() reads the transactions that aren't
 * stored yet, oldest first, and saves them in fee_wallet_txs (approved
 * 2026-12-06: claimer wallet + amounts, already public on Solana). The newest
 * stored slot marks where reading stopped, so a call that runs out of time
 * simply carries on next time.
 *
 * Referred claims found here are also added to referral_claims, so a
 * referrer's stats don't depend on the claimer's browser reporting them.
 */
import { cleanupProgram } from "../assetPrograms";
import { claimOwnerIndex } from "../claimOwner";
import { Connection, PublicKey, type ConfirmedSignatureInfo, type ParsedInstruction, type ParsedTransactionWithMeta, type PartiallyDecodedInstruction } from "@solana/web3.js";
import { FEE_WALLET, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/config";
import { PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID } from "@/lib/pump";
import { db } from "./db";
import { historyConnection } from "./historyRpc";

const METADATA_PROGRAM = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";
const BUBBLEGUM_PROGRAM = "BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY";
const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]);
const OTHER_CLEANUP = new Set([PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, METADATA_PROGRAM, BUBBLEGUM_PROGRAM]);

/** Transactions read per RPC call, and the pause between calls (free RPC plans allow ~10 requests a second). */
const BATCH = 10;
const PAUSE_MS = 1000;
/** Pause between single reads when the RPC refuses batches. */
const SINGLE_PAUSE_MS = 150;

type Ix = ParsedInstruction | PartiallyDecodedInstruction;

export interface TxRow {
  signature: string;
  slot: number;
  block_time: string;
  is_claim: boolean;
  wallet: string | null;
  net_lamports: number | null;
  fee_lamports: number | null;
  referral_lamports: number | null;
  referrer: string | null;
  accounts: number | null;
}

/** Turn a fee-wallet transaction into a row: a claim with its amounts, or just "seen". */
export function toRow(signature: string, slot: number, tx: ParsedTransactionWithMeta): TxRow {
  const base: TxRow = {
    signature,
    slot,
    block_time: new Date((tx.blockTime ?? 0) * 1000).toISOString(),
    is_claim: false,
    wallet: null,
    net_lamports: null,
    fee_lamports: null,
    referral_lamports: null,
    referrer: null,
    accounts: null,
  };
  if (!tx.meta || tx.meta.err || !tx.blockTime) return base;
  const ownerIndex = claimOwnerIndex(tx.transaction.message);
  const claimer = tx.transaction.message.accountKeys[ownerIndex]?.pubkey.toBase58();
  if (!claimer || claimer === FEE_WALLET) return base;

  const ixs = tx.transaction.message.instructions as Ix[];
  let accounts = 0;
  let cleanup = false;
  let fee = 0;
  let referral = 0;
  let referrer: string | null = null;
  for (const ix of ixs) {
    const program = ix.programId.toBase58();
    if (TOKEN_PROGRAMS.has(program)) {
      cleanup = true;
      if ("parsed" in ix && (ix.parsed as { type?: string })?.type === "closeAccount") accounts += 1;
    } else if (OTHER_CLEANUP.has(program) || ("data" in ix && cleanupProgram(program, ix.data))) {
      cleanup = true;
      // Pump reward withdrawals keep the vault and accumulator open.
      if ((program !== PUMP_PROGRAM_ID && program !== PUMP_AMM_PROGRAM_ID) ||
          ("data" in ix && ix.data === "ihFZiQrP7CM")) accounts += 1;
    } else if ("parsed" in ix && ix.program === "system") {
      const p = ix.parsed as { type?: string; info?: { source?: string; destination?: string; lamports?: number } };
      if (p.type !== "transfer" || typeof p.info?.lamports !== "number" || p.info.source !== claimer) continue;
      if (p.info.destination === FEE_WALLET) fee += p.info.lamports;
      else if (p.info.destination) {
        referral += p.info.lamports;
        referrer = p.info.destination;
      }
    }
  }
  if (!cleanup || fee <= 0) return base;
  return {
    ...base,
    is_claim: true,
    wallet: claimer,
    net_lamports: (tx.meta.postBalances[ownerIndex] ?? 0) - (tx.meta.preBalances[ownerIndex] ?? 0),
    fee_lamports: fee,
    referral_lamports: referral,
    referrer: referral > 0 ? referrer : null,
    accounts,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const OPTS = { maxSupportedTransactionVersion: 0, commitment: "confirmed" } as const;

/**
 * Read a group of transactions: one batch request if the RPC allows it, else
 * one by one (public and some free RPCs refuse batches). Returns null when
 * nothing could be read; a shorter array when time ran out part-way.
 */
async function readTxs(connection: Connection, signatures: string[], deadline: number): Promise<(ParsedTransactionWithMeta | null)[] | null> {
  try {
    return await connection.getParsedTransactions(signatures, OPTS);
  } catch {
    /* refused or rate-limited: fall back to single reads */
  }
  const out: (ParsedTransactionWithMeta | null)[] = [];
  for (const sig of signatures) {
    if (Date.now() > deadline) break;
    let tx: ParsedTransactionWithMeta | null | undefined;
    for (let attempt = 0; attempt < 3 && tx === undefined; attempt++) {
      try {
        tx = await connection.getParsedTransaction(sig, OPTS);
      } catch {
        await sleep(1000 * (attempt + 1));
      }
    }
    if (tx === undefined) break;
    out.push(tx);
    await sleep(SINGLE_PAUSE_MS);
  }
  return out.length > 0 ? out : null;
}

export interface SyncResult {
  /** Rows saved in this call. */
  added: number;
  /** Transactions still waiting to be read (the dashboard calls again). */
  pending: number;
  error: string | null;
}

let running: Promise<SyncResult> | null = null;

/** Read and save new fee-wallet transactions for up to `budgetMs`. One run at a time per server instance. */
export function syncClaims(budgetMs: number): Promise<SyncResult> {
  running ??= run(budgetMs).finally(() => {
    running = null;
  });
  return running;
}

async function run(budgetMs: number): Promise<SyncResult> {
  const started = Date.now();
  const client = db();
  if (!client) return { added: 0, pending: 0, error: "Database isn't configured" };
  // Our own pacing below; web3.js's automatic retries can wait ~15 s and overrun the time limit.
  const connection = historyConnection(true);
  const feeWallet = new PublicKey(FEE_WALLET);

  const newest = await client.from("fee_wallet_txs").select("signature").order("slot", { ascending: false }).limit(1).maybeSingle();
  if (newest.error) return { added: 0, pending: 0, error: "Couldn't read saved claims" };
  const until = (newest.data as { signature: string } | null)?.signature;

  // Everything newer than the last saved transaction, newest first.
  const fresh: ConfirmedSignatureInfo[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await connection.getSignaturesForAddress(feeWallet, { limit: 1000, before, until }, "confirmed");
    fresh.push(...page);
    if (page.length < 1000) break;
    before = page.at(-1)?.signature;
  }
  // Oldest first, failed transactions skipped (they moved no SOL).
  const todo = fresh.filter((s) => !s.err).reverse();
  if (todo.length === 0) return { added: 0, pending: 0, error: null };

  const referrers = await client.from("referrers").select("code, wallet");
  const codeOf = new Map(((referrers.data ?? []) as { code: string; wallet: string }[]).map((r) => [r.wallet, r.code]));

  let added = 0;
  let error: string | null = null;
  let i = 0;
  while (i < todo.length && Date.now() - started < budgetMs) {
    let group = todo.slice(i, i + BATCH);
    // Never stop in the middle of a slot: the newest saved slot marks where to carry on.
    const next = todo[i + group.length];
    if (next && next.slot === group.at(-1)?.slot) {
      let end = i + group.length;
      while (end < todo.length && todo[end]?.slot === group.at(-1)?.slot) end++;
      group = todo.slice(i, end);
    }

    const txs = await readTxs(connection, group.map((s) => s.signature), started + budgetMs);
    if (!txs) error = "The Solana RPC is limiting requests right now. The rest will be read on the next refresh.";
    if (!txs) break;
    // A transaction the RPC can't return yet: save what comes before it, read it next time.
    // Keep whole slots only, so the newest saved slot still marks where to carry on.
    // Time ran out part-way: treat the unread ones like missing.
    while (txs.length < group.length) txs.push(null);
    const missing = txs.findIndex((t) => !t);
    let take = missing === -1 ? txs.length : missing;
    if (missing !== -1) while (take > 0 && group[take - 1]!.slot === group[missing]!.slot) take--;
    const ready = txs.slice(0, take) as ParsedTransactionWithMeta[];
    if (ready.length === 0) break;
    const rows = ready.map((tx, k) => toRow(group[k]!.signature, group[k]!.slot, tx));

    const saved = await client.from("fee_wallet_txs").upsert(rows, { onConflict: "signature", ignoreDuplicates: true });
    if (saved.error) {
      error = "Couldn't save claims to the database";
      break;
    }
    const referred = rows
      .filter((r) => r.is_claim && r.referrer && codeOf.has(r.referrer))
      .map((r) => ({
        signature: r.signature,
        code: codeOf.get(r.referrer!)!,
        fee_lamports: (r.fee_lamports ?? 0) + (r.referral_lamports ?? 0),
        referral_lamports: r.referral_lamports ?? 0,
        created_at: r.block_time,
      }));
    if (referred.length > 0) await client.from("referral_claims").upsert(referred, { onConflict: "signature", ignoreDuplicates: true });

    added += rows.length;
    i += rows.length;
    if (missing !== -1) break;
    if (i < todo.length) await sleep(PAUSE_MS);
  }
  return { added, pending: todo.length - i, error };
}
