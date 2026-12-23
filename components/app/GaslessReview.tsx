"use client";

import { useEffect, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, VersionedTransaction, type Connection } from "@solana/web3.js";
import { Button } from "@/components/ui/Button";
import { ReviewScreen, ServiceFeeNotice } from "./ReviewScreen";
import { GASLESS_FEE_PERCENT_LABEL } from "@/lib/config";
import { sol } from "@/lib/discover/transaction";
import type { ClaimReceipt } from "@/lib/discover/receipts";
import { isUserRejection } from "@/lib/errors";
import { plural, shortAddress } from "@/lib/format";
import { check, GaslessError, prepareGasless, verifyGaslessMessage, verifyPartial } from "@/lib/gasless";
import { rememberActivity } from "@/lib/portfolioSession";
import { reportReferredClaims, resolveReferrer, storedReferralCode } from "@/lib/referral";
import type { ScannedAccount } from "@/lib/scan";
import { claimMethods } from "@/lib/walletBatch";

async function preview(connection: Connection, sponsor: PublicKey, owner: PublicKey, selection: ScannedAccount[]) {
  const code = storedReferralCode();
  const referral = code ? await resolveReferrer(code) : null;
  const plan = await prepareGasless(connection, sponsor, owner, selection.map(a => a.address), referral);
  check(plan.rows.every((row, i) => row.mint === selection[i]?.mint &&
    row.lamports === selection[i]?.lamports && row.programId === selection[i]?.programId));
  return { ...plan, code: referral ? code : null };
}

async function waitForConfirmation(connection: Connection, signature: string) {
  for (let i = 0; i < 30; i++) {
    const status = (await connection.getSignatureStatuses([signature])).value[0];
    if (status?.err) throw new GaslessError("The cleanup failed on Solana. Rescan to check your accounts.");
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new GaslessError("Confirmation is pending. Check the transaction before trying again.");
}

export function GaslessReview({ owner, sponsor, selection, onClose, onComplete }: {
  owner: PublicKey; sponsor: PublicKey; selection: ScannedAccount[];
  onClose: (rescan: boolean) => void; onComplete: (receipt: ClaimReceipt) => void;
}) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { signTransaction, signAllTransactions } = claimMethods(wallet.wallet?.adapter, wallet);
  const [plan, setPlan] = useState<Awaited<ReturnType<typeof preview>>>();
  const [error, setError] = useState("");
  const [phase, setPhase] = useState("");
  const [signature, setSignature] = useState("");
  const locked = useRef(false);
  const active = useRef(false);
  useEffect(() => {
    let current = true;
    active.current = true;
    void preview(connection, sponsor, owner, selection)
      .then(p => { if (current) setPlan(p); })
      .catch(e => { if (current) setError(e instanceof GaslessError ? e.message : "Couldn’t verify these accounts. Rescan and try again."); });
    return () => { current = false; active.current = false; };
  }, [connection, sponsor, owner, selection]);

  async function approve() {
    if (!plan || locked.current || !wallet.publicKey?.equals(owner)) return;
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
        body: JSON.stringify({ accounts: selection.map(a => a.address), code: plan.code,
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
      if (active.current) onComplete({ ok: true, signature: data.signature, index: 0, title: "Gasless cleanup",
        accounts: selection.length, netLamports: plan.net, estimated: true, tokenPayout: false });
    } catch (e) {
      setPhase("");
      setError(e instanceof GaslessError ? e.message : sent ? "Check your wallet history before retrying. Confirmation is unavailable." :
        isUserRejection(e) ? "Approval cancelled. Nothing was sent." : "The wallet couldn’t sign this cleanup. Nothing was sent.");
    }
  }

  return <ReviewScreen open title="Gasless cleanup" description={shortAddress(owner.toBase58()) + " · " + plural(selection.length, "empty account")}
    dismissible={!phase} onClose={() => onClose(!!error)}
    actions={!phase && <>
      <Button variant="ghost" onClick={() => onClose(!!error)}>{error ? "Rescan" : "Cancel"}</Button>
      {!error && <Button variant="primary" disabled={!plan} onClick={approve}>Confirm in wallet</Button>}
    </>}>
    {error ? <p role="alert" className="text-14 text-warn">{error}</p> :
      phase || !plan ? <p role="status" className="text-14 text-mid">{phase || "Checking accounts and simulating cleanup…"}</p> :
      <div className="space-y-4 text-14">
        <p className="text-mid">Close only these empty accounts. SolCleanup pays the network fee. No tokens will be burned or swapped.</p>
        <ul className="divide-y divide-line">{selection.map(a =>
          <li key={a.address} className="flex justify-between gap-3 py-2">
            <span className="truncate">{a.symbol || shortAddress(a.mint)} <span className="text-meta" title={a.address}>{shortAddress(a.address)}</span></span>
            <span className="font-mono text-12">{sol(a.lamports)}</span>
          </li>)}</ul>
        <dl className="grid grid-cols-[1fr_auto] gap-2 text-mid [&_dd]:text-right [&_dd]:font-mono">
          <dt>Rent recovered</dt><dd>{sol(plan.gross)}</dd>
          <dt>Your network fee</dt><dd>0 SOL</dd>
        </dl>
        <ServiceFeeNotice rows={[["Gasless cleanup · " + GASLESS_FEE_PERCENT_LABEL, sol(plan.fee)]]} />
        <div className="rounded-xl border border-line bg-overlay p-4">
          <p className="text-12 text-mid">You receive</p>
          <p className="font-mono text-20 text-accent-ink">+{sol(plan.net)}</p>
        </div>
      </div>}
    {signature && <a className="mt-3 block text-14 text-accent-ink" href={`https://solscan.io/tx/${signature}`} target="_blank" rel="noreferrer">View transaction ↗</a>}
  </ReviewScreen>;
}
