/**
 * Record a referred claim for the referrer's stats.
 *   POST { signature, code }
 *
 * Nothing is trusted from the client except the signature: the server reads
 * the confirmed transaction from the chain and records only if it succeeded
 * and contains a transfer to the service fee wallet and one to the
 * referrer's wallet. The claimer's wallet is not stored.
 */
import { delay } from "@/lib/abort";
import { NextResponse } from "next/server";
import type { ParsedInstruction, PartiallyDecodedInstruction } from "@solana/web3.js";
import { db } from "@/lib/server/db";
import { historyConnection } from "@/lib/server/historyRpc";
import { LIMITS, rateLimit } from "@/lib/server/rateLimit";
import { logSecurityEvent } from "@/lib/server/security";
import { FEE_WALLET, REFERRAL_CODE_RE, REFERRAL_SHARE_MAX_BPS } from "@/lib/config";

/**
 * Largest share of the fee any referrer can be paid, in basis points. The cap,
 * not the referrer's current rate: the admin may change a rate between the
 * moment a claim is built and the moment it is reported.
 */
const MAX_SHARE_BPS = REFERRAL_SHARE_MAX_BPS;

const SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,100}$/;
const MAX_ATTEMPTS = 3;

type Ix = ParsedInstruction | PartiallyDecodedInstruction;
function transfers(ixs: Ix[]): { to: string; lamports: number }[] {
  return ixs.flatMap((ix) => {
    if (!("parsed" in ix) || ix.program !== "system") return [];
    const p = ix.parsed as { type?: string; info?: { destination?: string; lamports?: number } };
    if (p.type !== "transfer" || !p.info?.destination || typeof p.info.lamports !== "number") return [];
    return [{ to: p.info.destination, lamports: p.info.lamports }];
  });
}

export async function POST(req: Request) {
  const limited = await rateLimit(req, LIMITS.claims);
  if (limited) return limited;
  const client = db();
  if (!client) return NextResponse.json({ error: "Referrals aren't set up on this server yet" }, { status: 503 });

  const body: unknown = await req.json().catch(() => null);
  const { signature, code } = (typeof body === "object" && body !== null ? body : {}) as { signature?: unknown; code?: unknown };
  if (typeof signature !== "string" || !SIG_RE.test(signature)) return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  if (typeof code !== "string" || !REFERRAL_CODE_RE.test(code)) return NextResponse.json({ error: "Invalid code" }, { status: 400 });

  const ref = await client.from("referrers").select("wallet").eq("code", code).maybeSingle();
  if (!ref.data) return NextResponse.json({ error: "Unknown code" }, { status: 404 });
  const referrerWallet: string = ref.data.wallet;

  // The transaction may take a moment to be visible to this RPC.
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(6000)]);
  const connection = historyConnection(true, signal);
  let tx = null;
  for (let i = 0; i < MAX_ATTEMPTS && !tx; i++) {
    try {
      if (i) await delay(750, signal);
      tx = await connection.getParsedTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    } catch {
      return NextResponse.json({ error: "Couldn’t verify the transaction right now" }, { status: 502 });
    }
  }
  if (!tx) return NextResponse.json({ error: "Transaction not found yet" }, { status: 404 });
  if (tx.meta?.err) return NextResponse.json({ error: "Transaction failed on-chain" }, { status: 422 });

  const sent = transfers(tx.transaction.message.instructions as Ix[]);
  const fee = sent.filter((t) => t.to === FEE_WALLET).reduce((s, t) => s + t.lamports, 0);
  const referral = sent.filter((t) => t.to === referrerWallet).reduce((s, t) => s + t.lamports, 0);
  if (fee <= 0 || referral <= 0) {
    await logSecurityEvent(req, "fake_claim", 30, "sent a transaction that isn't a referred SolCleanup claim to the referral stats");
    return NextResponse.json({ error: "Not a referred SolCleanup claim" }, { status: 422 });
  }
  // A real claim never pays the referrer more than their share of the fee;
  // anything else is a hand-made transaction trying to inflate stats.
  if (referral > Math.ceil(((fee + referral) * MAX_SHARE_BPS) / 10_000) + 1) {
    await logSecurityEvent(req, "fake_claim", 40, "sent a hand-made transaction paying the referrer too much, to inflate referral stats");
    return NextResponse.json({ error: "Not a referred SolCleanup claim" }, { status: 422 });
  }

  const { error } = await client
    .from("referral_claims")
    .upsert({ signature, code, fee_lamports: fee + referral, referral_lamports: referral }, { onConflict: "signature", ignoreDuplicates: true });
  if (error) return NextResponse.json({ error: "Couldn't record the claim" }, { status: 500 });
  return NextResponse.json({ ok: true, referralLamports: referral });
}
