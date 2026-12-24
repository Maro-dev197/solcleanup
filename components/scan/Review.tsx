"use client";

import { reportReferredClaims } from "@/lib/referral";
import { rememberActivity } from "@/lib/portfolioSession";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { ArrowUpRight, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { solscanTx } from "@/lib/config";
import { isUserRejection } from "@/lib/errors";
import { plural, shortAddress } from "@/lib/format";
import type { Job } from "@/lib/discover/review";
import { prepareReview, reviewChange, type PreparedReview } from "@/lib/discover/prepareReview";
import { BatchSigningError, claimMethods, WalletBlockedError, WalletSubmissionUnknownError } from "@/lib/walletBatch";
import { approveSelection, requireCheck, ReviewError } from "@/lib/discover/transaction";
import { claimReceipt, type ClaimReceipt } from "@/lib/discover/receipts";
import { WalletProgressCard } from "@/components/app/ExecutingCard";
import { BurnConfirm } from "@/components/app/BurnConfirm";
import { ReviewScreen } from "@/components/app/ReviewScreen";
import { SelectionPreview } from "./SelectionPreview";
import { NetworkFeeLimit, useNetworkFeeReview } from "./NetworkFeeReview";

export function Review({ jobs, target, finish, onComplete }: {
  jobs: Job[]; target: string; finish: (refresh: boolean) => void; onComplete: (receipts: ClaimReceipt[]) => void;
}) {
  const { connection } = useConnection();
  const adapter = useWallet();
  const { publicKey } = adapter;
  const { beginFeeReview, feeReview, extraFee } = useNetworkFeeReview(publicKey?.toBase58());
  const { signTransaction, signAllTransactions, sendCreator } = claimMethods(adapter.wallet?.adapter, adapter);
  const [review, setReview] = useState<PreparedReview | null>(null);
  const { steps, skipped } = review ?? { steps: [], skipped: [] };
  const [confirmation, setConfirmation] = useState("");
  const core = steps[0]?.preview.action.kind === "core";
  const burnPhrase = core ? "BURN " + steps[0]?.preview.action.closedAsset?.toBase58().slice(-4) : "";
  const needsConfirmation = core && confirmation !== burnPhrase;
  const grouped = !!signAllTransactions && steps.length > 1;
  const directCreator = !!sendCreator && steps.length === 1 && !!steps[0]?.preview.action.pumpCreator;
  const estimatedFees = steps.reduce((sum, step) => sum + step.preview.fee, 0);
  const [prepared, setPrepared] = useState(0);
  const [error, setError] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [phase, setPhase] = useState<"preparing" | "signing" | "sending" | null>(null);
  const [retry, setRetry] = useState(0);
  const [sent, setSent] = useState("");
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const active = useRef(false);
  const lock = useRef(false);
  const matches = publicKey?.toBase58() === target;
  const changed = useRef(false);
  const included = review ? steps.flatMap(step => step.jobs) : jobs;
  const count = included.reduce((sum, job) => sum + (job.accounts?.length ?? 1) + Number(!!job.includesCashback), 0);
  const burns = included.some((job) => job.accounts?.some((a) => a.burn));
  useEffect(() => {
    active.current = matches;
    if (!matches) changed.current = true;
    return () => { active.current = false; };
  }, [matches]);

  useEffect(() => {
    let ignore = false;
    if (!publicKey || !matches || changed.current) return;
    const prepare = async () => {
      try {
        const needsSigning = "This selection needs a wallet that supports signing Solana v0 transactions.";
        requireCheck(signTransaction || signAllTransactions || sendCreator, needsSigning);
        const result = await prepareReview(connection, publicKey, jobs, () => !ignore, (n) => { if (!ignore) setPrepared(n); });
        requireCheck(!result.steps.length || signTransaction || signAllTransactions ||
          (result.steps.length === 1 && result.steps[0]?.preview.action.pumpCreator), needsSigning);
        if (!ignore) setReview(result);
      } catch (e) {
        if (!ignore) setError(e instanceof ReviewError ? e.message : "Couldn’t verify the full selection. Try again or rescan.");
      }
    };
    const start = setTimeout(() => void prepare(), 0);
    return () => { ignore = true; clearTimeout(start); };
  }, [jobs, publicKey, matches, connection, retry, signTransaction, signAllTransactions, sendCreator]);

  function refresh() {
    setConfirmation("");
    setReview(null);
    setPrepared(0);
    setError("");
    setRetry((n) => n + 1);
  }

  async function sign(confirmBurn = false) {
    if (needsConfirmation || !matches || !publicKey || !steps.length || lock.current || confirmed.length || sent || error || (burns && !confirmBurn)) return;
    lock.current = true;
    const confirmNetworkFee = beginFeeReview(directCreator ? undefined : estimatedFees);

    const current = () => active.current && !changed.current;
    try {
      requireCheck(steps.every(({preview}) => !preview.action.expires || preview.action.expires > Date.now()),
        "A swap quote expired. Review the selection again.");
      const receipts: ClaimReceipt[] = [];
      await approveSelection(connection, { publicKey, signTransaction, signAllTransactions, sendCreator, confirmNetworkFee },
        steps.map((step) => step.preview), {
          current, broadcast: setSent, phase: setPhase,
          confirmed(index, signature, adjustedFee, confirmedNet) {
            const step = steps[index]!;
            const receipt = claimReceipt(step, index, signature);
            if (adjustedFee !== undefined) receipt.netLamports += step.preview.fee - adjustedFee;
            if (confirmedNet !== undefined) {
              receipt.netLamports = confirmedNet;
              receipt.estimated = false;
            }
            receipts.push(receipt);
            if (step.preview.action.minimumGain !== undefined || step.preview.action.credits?.length) rememberActivity(target, signature);
            setConfirmed((prev) => [...prev, signature]);
            setSent("");
            const code = step.preview.action.referralCode;
            if (code) reportReferredClaims([signature], code);
          },
        });
      if (current()) onComplete(receipts);
    } catch (e) {
      setBlocked(e instanceof WalletBlockedError || e instanceof WalletSubmissionUnknownError);
      setError(e instanceof ReviewError || e instanceof BatchSigningError ? e.message : isUserRejection(e) ? "Wallet request declined." :
        "Couldn’t verify confirmation. Check your wallet activity before trying again.");
    } finally {
      setPhase(null);
      lock.current = false;
    }
  }

  const submitted = confirmed.length > 0 || !!sent;
  const wrongWallet = !matches || changed.current;
  const pending = !wrongWallet && !error && !review;
  useEffect(() => {
    if (!pending) return;
    const cancel = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish(false);
    };
    document.addEventListener("keydown", cancel);
    return () => document.removeEventListener("keydown", cancel);
  }, [pending, finish]);

  if (pending) {
    return (
      <div className="pointer-events-none fixed inset-x-0 bottom-[var(--tabbar-space)] z-40 px-4 pb-[max(16px,env(safe-area-inset-bottom))] max-md:pb-2">
        <div className="pointer-events-auto mx-auto flex max-w-[480px] items-center gap-3 rounded-3xl border border-line bg-[var(--frame)] p-3 pl-5 shadow-xl backdrop-blur-xl">
          <Loader2 aria-hidden className="shrink-0 text-accent-ink motion-safe:animate-spin" size={18} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-14 text-hi" role="status">
              {plural(count, "selected item")}
              <span className="sr-only"> · Checking selection</span>
            </p>
            <div role="progressbar" aria-label="Selection checks" aria-valuemin={0}
              aria-valuemax={jobs.length} aria-valuenow={prepared}
              className="mt-1.5 h-1 overflow-hidden rounded-full bg-line">
              <div className="h-full origin-left rounded-full bg-accent motion-safe:transition-transform"
                style={{ transform: `scaleX(${prepared / Math.max(1, jobs.length)})` }} />
            </div>
          </div>
          <Button onClick={() => finish(false)}>Cancel</Button>
        </div>
      </div>
    );
  }
  if (phase && !wrongWallet) {
    const accounts = included.reduce((sum, job) => sum + (job.accounts?.length ?? Number(!!job.swap)), 0);
    const change = Number(reviewChange(steps)) - extraFee;
    const tokens = steps.some(({ preview }) => preview.action.credits?.length);
    const swaps = steps.some(({ preview }) => preview.action.expires);
    const caption = accounts ? "from " + plural(accounts, "account") : plural(steps.length, "transaction");
    return (
      <Modal key="executing" open bare title="Claim in progress" dismissible={false}>
        <WalletProgressCard
          progress={{
            phase, grouped, batchIndex: confirmed.length + 1, batchCount: steps.length,
            outcomes: confirmed.map((signature) => ({ ok: true, signature })), pendingSignature: sent,
          }}
          lamports={change}
          feeReview={feeReview}
          label={swaps ? "Minimum SOL change" : directCreator || tokens || change <= 0 ? "Estimated SOL change" : "You'll receive"}
          caption={tokens ? "Token payouts are separate" : caption}
        />
      </Modal>
    );
  }
  const excluded = skipped.length > 0 && (
    <div role="status" className="mb-3 rounded-xl border border-line bg-overlay px-3 py-2 text-left text-12 text-mid">
      <p className="font-medium text-hi">{plural(skipped.length, "swap")} skipped · Tokens stay in your wallet</p>
      <ul className="mt-1 max-h-20 overflow-y-auto overscroll-contain">
        {skipped.map(({ account, reason }) => (
          <li key={account.address} className="break-words">
            <strong>{account.symbol || shortAddress(account.mint)}</strong> ({shortAddress(account.address)}) · {reason}
          </li>
        ))}
      </ul>
      {steps.length > 0 && <button type="button" className="mt-1 text-accent-ink hover:underline" onClick={refresh}>
        Retry all quotes
      </button>}
    </div>
  );
  if (!wrongWallet && !error && !steps.length) {
    return <Modal open title="No swaps available" description="Nothing was sent." onClose={() => finish(false)}
      actions={<>
        <Button variant="ghost" onClick={() => finish(false)}>Back to selection</Button>
        <Button onClick={refresh}>Retry quotes</Button>
      </>}>{excluded}</Modal>;
  }
  const title = wrongWallet ? "Wallet changed" : error ? "Action paused" :
    count > 1 ? "Review " + plural(count, "selected item") : steps[0]?.preview.action.title ?? jobs[0]?.label;
  const status = submitted ? confirmed.length + " of " + steps.length + " confirmed" :
    steps.length ? plural(steps.length, "transaction") : plural(count, "selected item");
  if (burns && steps.length && !wrongWallet && !phase && !submitted && !error) {
    return (
      <ReviewScreen open bare title="Burn tokens and claim" onClose={() => finish(false)}>
        <BurnConfirm accounts={included.flatMap((job) => job.accounts ?? [])}
          onCancel={() => finish(false)} onConfirm={() => void sign(true)}
          summary={<>
            {excluded}
            <SelectionPreview grouped={grouped} steps={steps} compact />
            <NetworkFeeLimit estimate={estimatedFees} />
          </>} />
      </ReviewScreen>
    );
  }
  return (
    <ReviewScreen open wide title={title} onClose={() => finish(submitted)} dismissible={!phase}
      description={shortAddress(target, 6) + " · " + status}
      actions={!phase && <>
        <Button variant="ghost" onClick={() => finish(submitted)}>{submitted ? "Rescan" : "Cancel"}</Button>
        {!wrongWallet && !submitted && !blocked && (error ? <Button onClick={refresh}>Review again</Button> :
          <Button variant={core ? "danger" : "primary"} disabled={!steps.length || burns || needsConfirmation} onClick={() => void sign()}>
            {core ? "Burn in wallet" : count > 1 ? "Confirm selection" : steps[0]?.preview.action.expires ? "Swap and close" : "Confirm in wallet"}
          </Button>)}
      </>}>
      {wrongWallet ? <p className="text-14 text-warn">Close this review and reconnect the scanned wallet.</p>
        : error ? <p role="alert" className="text-14 text-warn">{error} {submitted && "Check the transactions below and rescan for remaining items."}</p>
        : <>
          {excluded}
          <SelectionPreview grouped={grouped} steps={steps} />
          {core && <label className="mt-3 block text-14 text-warn">
            This permanently destroys the NFT and access to assets it controls. Check its address and value.
            Type <strong className="select-all font-mono">{burnPhrase}</strong> to continue.
            <input className="mt-2 block w-full rounded-lg border border-line bg-raised px-3 py-2 font-mono text-hi"
              autoComplete="off" autoCapitalize="off" spellCheck={false} value={confirmation}
              onChange={e => setConfirmation(e.target.value)} />
          </label>}
          {directCreator ? <p className="mt-2 text-12 text-mid">
            Check the final network fee in Solflare. Approving sends this claim immediately.
          </p> : <NetworkFeeLimit estimate={estimatedFees} />}
        </>}
      {confirmed.map((sig, i) => (
        <a key={sig} className="mt-3 flex items-center gap-1 text-14 text-accent-ink" href={solscanTx(sig)} target="_blank" rel="noopener noreferrer">Confirmed {i + 1} · {shortAddress(sig)} <ArrowUpRight size={14} /></a>
      ))}
      {sent && <a className="mt-3 block text-14 text-accent-ink" href={solscanTx(sent)} target="_blank" rel="noopener noreferrer">Check submitted transaction ↗</a>}
    </ReviewScreen>
  );
}
