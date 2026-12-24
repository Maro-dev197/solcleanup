"use client";

import { useEffect, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, VersionedTransaction, type Connection } from "@solana/web3.js";
import { Flame, LoaderCircle, ShieldCheck } from "lucide-react";
import { ReturnAmount } from "@/components/scan/RecoveryPreview";
import type { Recovery } from "@/lib/discover/stranded";
import styles from "./GaslessReview.module.css";
import { Button } from "@/components/ui/Button";
import { ReviewScreen, ServiceFeeNotice } from "./ReviewScreen";
import { GASLESS_FEE_PERCENT_LABEL } from "@/lib/config";
import { sol } from "@/lib/discover/transaction";
import { units } from "@/lib/discover/balances";
import type { ClaimReceipt } from "@/lib/discover/receipts";
import { isUserRejection } from "@/lib/errors";
import { plural, shortAddress } from "@/lib/format";
import { type SponsoredBatch, batchRequest, batchGross, check, rewardShortfall, GaslessError, prepareGasless, verifyGaslessMessage, verifyPartial } from "@/lib/gasless";
import { rememberActivity } from "@/lib/portfolioSession";
import { reportReferredClaims, resolveReferrer, storedReferralCode } from "@/lib/referral";
import type { ScannedAccount } from "@/lib/scan";
import { claimMethods } from "@/lib/walletBatch";

export type GaslessSelection = ScannedAccount[] | Recovery | SponsoredBatch;

async function preview(connection: Connection, sponsor: PublicKey, owner: PublicKey, selection: GaslessSelection) {
  const code = !Array.isArray(selection) && selection.kind === "batch" && !selection.closes.length && !selection.recoveries.length ? null : storedReferralCode();
  const referral = code ? await resolveReferrer(code) : null;
  const request = !Array.isArray(selection) && selection.kind === "batch" ? batchRequest(selection) : null;
  const plan = Array.isArray(selection)
    ? await prepareGasless(connection, sponsor, owner, selection.map(a => a.address), referral, selection)
    : selection.kind === "batch"
    ? await prepareGasless(connection, sponsor, owner, request!.addresses,
      referral, selection.closes, undefined, selection.rewards, request!.operations)
    : await prepareGasless(connection, sponsor, owner, [selection.address], referral, undefined, selection.excess);
  return { ...plan, operations: request?.operations, code: referral ? code : null };
}

async function waitForConfirmation(connection: Connection, signature: string) {
  for (let i = 0; i < 30; i++) {
    // A transient status lookup failure does not mean the submitted claim failed.
    const result = await connection.getSignatureStatuses([signature]).catch(() => null);
    const status = result?.value[0];
    if (status?.err) throw new GaslessError("The cleanup failed on Solana. Rescan to check your accounts.");
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    if (i < 29) await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new GaslessError("Confirmation is pending. Check the transaction before trying again.");
}

type ReviewProps = {
  owner: PublicKey; sponsor: PublicKey; selection: GaslessSelection;
  onClose: (rescan: boolean) => void; onComplete: (receipt: ClaimReceipt) => void;
};

export function GaslessReview(props: ReviewProps) {
  const { selection, owner, onClose } = props;
  // Below the known floor there is no transaction to prepare or sign.
  if (!Array.isArray(selection) && selection.kind === "batch") {
    const gross = batchGross(selection);
    const gap = selection.rewards.length ? rewardShortfall(gross) : 0;
    if (gap > 0) return (
      <ReviewScreen open title="Below gasless minimum" description={shortAddress(owner.toBase58()) + " · Pump.fun"}
        onClose={() => onClose(false)}
        actions={<>
          <Button variant="ghost" onClick={() => onClose(false)}>Back to selection</Button>
          <Button variant="primary" onClick={() => onClose(true)}>Rescan</Button>
        </>}>
        <dl className="grid grid-cols-[1fr_auto] gap-2 text-14 text-mid [&_dd]:text-right [&_dd]:font-mono">
          <dt>Selected before fees</dt><dd>{sol(gross)}</dd>
          <dt>Estimated minimum</dt><dd>{sol(gross + gap)}</dd>
        </dl>
        <p className="mt-4 text-14 text-warn">You need at least {sol(gap)} more before fees.</p>
        <p className="mt-2 text-14 text-mid">Add eligible empty accounts or Pump.fun SOL rewards, or wait for more rewards and rescan.
          You can also fund your wallet to claim normally.</p>
      </ReviewScreen>
    );
  }
  return <TransactionReview {...props} />;
}

function TransactionReview({ owner, sponsor, selection, onClose, onComplete }: ReviewProps) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { signTransaction, signAllTransactions } = claimMethods(wallet.wallet?.adapter, wallet);
  const recovery = Array.isArray(selection) || selection.kind === "batch" ? null : selection;
  const batch = !Array.isArray(selection) && selection.kind === "batch" ? selection : null;
  const closes = Array.isArray(selection) ? selection : batch?.closes ?? [];
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof preview>>>();
  const [error, setError] = useState("");
  const [phase, setPhase] = useState("");
  const [signature, setSignature] = useState("");
  const [acceptedBurn, setAcceptedBurn] = useState(false);
  const locked = useRef(false);
  const active = useRef(false);
  useEffect(() => {
    let current = true;
    active.current = true;
    if (locked.current) return () => { active.current = false; };
    setError("");
    setPlan(undefined);
    setAcceptedBurn(false);
    void preview(connection, sponsor, owner, selection)
      .then(p => { if (current) setPlan(p); })
      .catch(e => { if (current) setError(e instanceof GaslessError ? e.message : "Couldn’t complete the network check. Nothing was sent. Rescan and try again."); });
    return () => { current = false; active.current = false; };
  }, [connection, sponsor, owner, selection]);

  async function approve() {
    if (!plan || (plan.burnRaw > 0n && !acceptedBurn) || locked.current || !wallet.publicKey?.equals(owner)) return;
    locked.current = true;
    let sent = false;
    try {
      setPhase("Approve the cleanup in your wallet");
      const original = Buffer.from(plan.tx.message.serialize());
      const signed = signTransaction ? await signTransaction(plan.tx) :
        signAllTransactions ? (await signAllTransactions([plan.tx]))[0] : null;
      if (!active.current) return;
      check(wallet.wallet?.adapter.publicKey?.equals(owner) && signed, "Reconnect the signing wallet and review again.");
      const wire = signed.serialize();
      const checked = VersionedTransaction.deserialize(wire);
      verifyPartial(checked, sponsor, owner);
      verifyGaslessMessage(original, checked);
      setPhase("Checking the signed cleanup");
      sent = true;
      const res = await fetch("/api/gasless", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(22_000),
        body: JSON.stringify({ accounts: plan.rows.map(a => a.address), expectedExcess: recovery?.excess, operations: plan.operations, code: plan.code,
          transaction: Buffer.from(wire).toString("base64") }),
      });
      const data = await res.json();
      if (!res.ok && typeof data.error === "string") throw new GaslessError(data.error);
      check(res.ok && typeof data.signature === "string", "Couldn’t verify submission. Check your wallet history before retrying.");
      setSignature(data.signature);
      setPhase("Waiting for Solana confirmation");
      await waitForConfirmation(connection, data.signature);
      rememberActivity(owner.toBase58(), data.signature);
      if (plan.code && plan.referralFee) reportReferredClaims([data.signature], plan.code);
      if (active.current) onComplete({ ok: true, signature: data.signature, index: 0, title: recovery ? "Stranded SOL recovered" : batch ? "Gasless SOL claim" : "Gasless cleanup",
        accounts: closes.length, netLamports: plan.net, estimated: true, tokenPayout: false });
    } catch (e) {
      // A local rejection cannot have broadcast. Discard the wallet-mutated
      // plan, keep the selection, and build a fresh preview on the next slide.
      if (!sent) setPlan(undefined);
      setPhase("");
      setError(e instanceof GaslessError ? e.message : sent ? "Check your wallet history before retrying. Confirmation is unavailable." :
        isUserRejection(e) ? "Approval cancelled. Nothing was sent." : "The wallet couldn’t sign this cleanup. Nothing was sent.");
    }
  }

  const burning = !!plan?.burnRaw;
  const returnToSelection = batch && error && !plan;
  const description = batch ? plural(batch.rewards.length + closes.length + batch.recoveries.length, "item") +
    " · 1 transaction" : plural(recovery ? 1 : closes.length, "account");
  return <ReviewScreen open title={batch ? "Gasless SOL claim" : recovery ? "Gasless recovery · Stranded SOL" : burning ? "Gasless cleanup · Burn USDC?" : "Gasless cleanup"}
    description={shortAddress(owner.toBase58()) + " · " + description}
    dismissible={!phase} onClose={() => onClose(!!error && !returnToSelection)}
    actions={!phase && <>
      <Button variant="ghost" onClick={() => onClose(!!error && !returnToSelection)}>{returnToSelection ? "Back to selection" : error ? "Rescan" : "Cancel"}</Button>
      {!error && <Button variant={burning ? "danger" : "primary"} disabled={!plan || (burning && !acceptedBurn)}
        onClick={approve}>{burning ? "Review burn in wallet" : "Confirm in wallet"}</Button>}
    </>}>
    {error ? <p role="alert" className="text-14 text-warn">{error}</p> :
      phase || !plan ? <p role="status" className="flex items-center gap-3 text-14 text-mid">
        <LoaderCircle size={20} aria-hidden className="shrink-0 text-accent-ink motion-safe:animate-spin" />
        {phase || "Checking accounts and simulating cleanup…"}
      </p> :
      <div className={`${styles.details} space-y-4 text-14`}>
        <p className="text-mid">{recovery
          ? "Recover the SOL above the rent minimum. Your tokens stay in the account."
          : batch
          ? "No tokens will be burned or swapped." + (closes.length ? " Only the listed rent accounts will close." : " No accounts will close.") +
            (batch.recoveries.length ? " Stranded SOL sources stay open." : "")
          : burning
          ? "The selected USDC will be permanently destroyed before closing the accounts. You receive SOL from the account deposits only."
          : "Only empty accounts will close. No tokens will be burned or swapped."} SolCleanup pays the network fee.</p>
        <ul className="divide-y divide-line">{plan.rows.map((a, i) =>
          <li key={a.address} className="flex flex-wrap justify-between gap-2 py-2">
            <span className="break-words">{a.amount > 0n ? <strong className="text-warn">
              <Flame size={16} aria-hidden className={`${styles.flame} mr-1 inline-block align-text-bottom`} />
              Burn {units(a.amount, 6)} USDC</strong> :
              a.withdrawal !== undefined ? "Stranded SOL · Keep open" :
              a.pumpClose ? (a.reward ? "Pump.fun cashback + rent · Close" : a.pumpClose.label + " rent · Close") :
              a.reward === "pumpCreator" ? "Pump.fun creator fees" : a.reward === "pump" ? "Pump.fun cashback" :
              recovery?.kind ?? ((closes[i]?.symbol || shortAddress(a.mint)) + " · Close")} <span className="text-meta" title={a.address}>{shortAddress(a.address)}</span></span>
            {!recovery && <span className="font-mono text-12">{sol(a.lamports)}</span>}
          </li>)}</ul>
        <dl className="grid grid-cols-[1fr_auto] gap-2 text-mid [&_dd]:text-right [&_dd]:font-mono">
          {plan.reserve !== undefined && <><dt>Rent left in account</dt><dd>{sol(plan.reserve)}</dd></>}
          <dt>{recovery ? "Stranded SOL" : batch ? "Total before fees" : "Rent recovered"}</dt><dd>{sol(plan.gross)}</dd>
          <dt>Your network fee</dt><dd>0 SOL</dd>
        </dl>
        <ServiceFeeNotice rows={[[(recovery ? "Gasless recovery · " : batch ? "Gasless claim · " : "Gasless cleanup · ") + GASLESS_FEE_PERCENT_LABEL, sol(plan.fee)]]} />
        {burning && <label className={`${styles.consent} flex cursor-pointer items-start gap-3 rounded-xl border border-warn/40 p-3 text-warn`}>
          <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={acceptedBurn}
            onChange={e => setAcceptedBurn(e.target.checked)} />
          I agree to permanently burn {units(plan.burnRaw, 6)} USDC.
        </label>}
        {recovery && <p className="flex gap-2 text-14 text-mid">
          <ShieldCheck size={18} aria-hidden className="shrink-0 text-accent-ink" />No burn, swap or account closure.
        </p>}
        <ReturnAmount change={BigInt(plan.net)} label="You receive" />
      </div>}
    {signature && <a className="mt-3 block text-14 text-accent-ink" href={`https://solscan.io/tx/${signature}`} target="_blank" rel="noreferrer">View transaction ↗</a>}
  </ReviewScreen>;
}
