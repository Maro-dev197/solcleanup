"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { ArrowUpRight, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { solscanTx } from "@/lib/config";
import { isUserRejection } from "@/lib/errors";
import { plural, shortAddress } from "@/lib/format";
import type { Job } from "@/lib/discover/review";
import { prepareReview, reviewChange, type ReviewStep } from "@/lib/discover/prepareReview";
import { BatchSigningError } from "@/lib/walletBatch";
import { approveSelection, requireCheck, ReviewError } from "@/lib/discover/transaction";
import { claimReceipt, type ClaimReceipt } from "@/lib/discover/receipts";
import { WalletProgressCard } from "@/components/app/ExecutingCard";
import { BurnConfirm } from "@/components/app/BurnConfirm";
import { SelectionPreview } from "./SelectionPreview";

export function Review({ jobs, target, finish, onComplete }: {
  jobs: Job[]; target: string; finish: (refresh: boolean) => void; onComplete: (receipts: ClaimReceipt[]) => void;
}) {
  const { connection } = useConnection();
  const { publicKey, signTransaction, signAllTransactions } = useWallet();
  const [steps, setSteps] = useState<ReviewStep[]>([]);
  const grouped = !!signAllTransactions && steps.length > 1;
  const [prepared, setPrepared] = useState(0);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"preparing" | "signing" | "sending" | null>(null);
  const [retry, setRetry] = useState(0);
  const [sent, setSent] = useState("");
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const active = useRef(false);
  const lock = useRef(false);
  const matches = publicKey?.toBase58() === target;
  const changed = useRef(false);
  const count = jobs.reduce((sum, job) => sum + (job.accounts?.length ?? 1) + Number(!!job.includesCashback), 0);
  const burns = jobs.some((job) => job.accounts?.some((a) => a.burn));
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
        const result = await prepareReview(connection, publicKey, jobs, () => !ignore, (n) => { if (!ignore) setPrepared(n); });
        if (!ignore) setSteps(result);
      } catch (e) {
        if (!ignore) setError(e instanceof ReviewError ? e.message : "Couldn’t verify the full selection. Try again or rescan.");
      }
    };
    const start = setTimeout(() => void prepare(), 0);
    return () => { ignore = true; clearTimeout(start); };
  }, [jobs, publicKey, matches, connection, retry]);

  function refresh() {
    setSteps([]);
    setPrepared(0);
    setError("");
    setRetry((n) => n + 1);
  }

  async function sign(confirmBurn = false) {
    if (!matches || !publicKey || !steps.length || lock.current || confirmed.length || sent || error || (burns && !confirmBurn)) return;
    lock.current = true;

    const current = () => active.current && !changed.current;
    try {
      requireCheck(steps.every(({preview}) => !preview.action.expires || preview.action.expires > Date.now()),
        "A swap quote expired. Review the selection again.");
      const receipts: ClaimReceipt[] = [];
      await approveSelection(connection, { publicKey, signTransaction, signAllTransactions },
        steps.map((step) => step.preview), {
          current, broadcast: setSent, phase: setPhase,
          confirmed(index, signature) {
            const step = steps[index]!;
            receipts.push(claimReceipt(step, index, signature));
            setConfirmed((prev) => [...prev, signature]);
            setSent("");
            for (const job of step.jobs) job.confirmed?.(signature);
          },
        });
      if (current()) onComplete(receipts);
    } catch (e) {
      setError(e instanceof ReviewError || e instanceof BatchSigningError ? e.message : isUserRejection(e) ? "Wallet request declined." :
        "Couldn’t verify confirmation. Check your wallet activity before trying again.");
    } finally {
      setPhase(null);
      lock.current = false;
    }
  }

  const submitted = confirmed.length > 0 || !!sent;
  const wrongWallet = !matches || changed.current;
  if (phase && !wrongWallet) {
    const accounts = jobs.reduce((sum, job) => sum + (job.accounts?.length ?? 0), 0);
    const change = Number(reviewChange(steps));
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
          rentFeeLamports={burns ? steps.reduce((sum, s) => sum + (s.preview.action.rentFee ?? 0), 0) : 0}
          label={swaps ? "Minimum SOL change" : tokens || change <= 0 ? "Estimated SOL change" : "You'll receive"}
          caption={tokens ? "Token payouts are separate" : caption}
        />
      </Modal>
    );
  }
  const title = wrongWallet ? "Wallet changed" : error ? "Action paused" :
    count > 1 ? "Review " + plural(count, "selected item") : steps[0]?.preview.action.title ?? jobs[0]?.label;
  const status = submitted ? confirmed.length + " of " + steps.length + " confirmed" :
    steps.length ? plural(steps.length, "transaction") : "Checking selection";
  if (burns && steps.length && !wrongWallet && !phase && !submitted && !error) {
    return (
      <Modal open bare title="Burn tokens and claim" onClose={() => finish(false)}>
        <BurnConfirm accounts={jobs.flatMap((job) => job.accounts ?? [])}
          onCancel={() => finish(false)} onConfirm={() => void sign(true)}
          summary={<SelectionPreview grouped={grouped} steps={steps} compact />} />
      </Modal>
    );
  }
  return (
    <Modal open wide title={title} onClose={() => finish(submitted)} dismissible={!phase}
      description={shortAddress(target, 6) + " · " + status}
      actions={!phase && <>
        <Button variant="ghost" onClick={() => finish(submitted)}>{submitted ? "Rescan" : "Cancel"}</Button>
        {!wrongWallet && !submitted && (error ? <Button onClick={refresh}>Review again</Button> :
          <Button variant="primary" disabled={!steps.length || burns} onClick={() => void sign()}>
            {count > 1 ? "Confirm selection" : steps[0]?.preview.action.expires ? "Swap and close" : "Confirm in wallet"}
          </Button>)}
      </>}>
      {wrongWallet ? <p className="text-14 text-warn">Close this review and reconnect the scanned wallet.</p>
        : error ? <p role="alert" className="text-14 text-warn">{error} {submitted && "Check the transactions below and rescan for remaining items."}</p>
        : !steps.length ? (
          <p role="status" className="flex items-center gap-3 text-14 text-mid"><Loader2 className="motion-safe:animate-spin" size={18} />
            Simulating your selection{jobs.length > 1 ? " · " + prepared + " of " + jobs.length : ""}…
          </p>
        ) : <SelectionPreview grouped={grouped} steps={steps} />}
      {confirmed.map((sig, i) => (
        <a key={sig} className="mt-3 flex items-center gap-1 text-14 text-accent-ink" href={solscanTx(sig)} target="_blank" rel="noopener noreferrer">Confirmed {i + 1} · {shortAddress(sig)} <ArrowUpRight size={14} /></a>
      ))}
      {sent && <a className="mt-3 block text-14 text-accent-ink" href={solscanTx(sent)} target="_blank" rel="noopener noreferrer">Check submitted transaction ↗</a>}
    </Modal>
  );
}
