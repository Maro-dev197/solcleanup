"use client";

import { PublicKey } from "@solana/web3.js";
import { notFound } from "next/navigation";
import { useEffect, useState } from "react";
import { BurnConfirm } from "@/components/app/BurnConfirm";
import { Dashboard } from "@/components/app/Dashboard";
import { WalletProgressCard } from "@/components/app/ExecutingCard";
import { ResultContent } from "@/components/app/ResultView";
import { SelectionPreview } from "@/components/scan/SelectionPreview";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { claimReceipt } from "@/lib/discover/receipts";
import { reviewChange, type ReviewStep } from "@/lib/discover/prepareReview";
import { sampleScan, sampleSteps, sampleRecovery, samplePayout } from "./sample";

type Stage = "review" | "preparing" | "signing" | "sending" | "complete";

export default function ClaimDemo() {
  const [steps, setSteps] = useState<ReviewStep[]>([]);
  const [index, setIndex] = useState(0);
  const step = steps[index];
  const [stage, setStage] = useState<Stage>("review");
  const [play, setPlay] = useState(0);
  const [run, setRun] = useState(0);

  // One explicit simulated approval covers the selection. Only confirmations advance on timers.
  useEffect(() => {
    if (stage === "complete") window.scrollTo({ top: 0, behavior: "instant" });
    if (stage !== "preparing" && stage !== "sending") return;
    const more = index + 1 < steps.length;
    const timer = setTimeout(() => {
      if (stage === "preparing") setStage("signing");
      else if (more) setIndex(index + 1);
      else setStage("complete");
    }, stage === "preparing" ? 1200 : more ? Math.max(240, Math.min(850, 5400 / steps.length)) : 1000);
    return () => clearTimeout(timer);
  }, [stage, index, steps.length]);

  if (process.env.NODE_ENV !== "development") notFound();

  function cancel() {
    setSteps([]);
    setIndex(0);
    setStage("review");
  }
  function restart() {
    cancel();
    setRun((n) => n + 1);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  const selected = steps.flatMap((s) => s.jobs.flatMap((j) => j.accounts ?? []));
  const receipts = steps.map((s, i) => ({ ...claimReceipt(s, i, ""), estimated: false }));
  const swapOnly = steps.every((s) => s.preview.action.expires);
  const total = Number(reviewChange(steps));
  const burns = selected.some((a) => a.burn);
  const start = () => setStage("preparing");

  return (
    <main id="main" className="mx-auto min-h-dvh max-w-[1200px] px-6 pb-48 pt-16">
      {step && stage === "complete" ? (
        <div className="pt-8">
          <ResultContent
            key={play}
            demo={{ restart }}
            outcomes={receipts}
            network={0}
            solPriceUsd={sampleScan.result.solPriceUsd}
            onRescan={() => setPlay((previous) => previous + 1)}
          />
        </div>
      ) : (
        <Dashboard key={run} owner={PublicKey.default} demo={{
          scan: sampleScan, busy: !!step, reset: restart,
          estimate: (...args) => Number(reviewChange(sampleSteps(...args))),
          onSlide: (...args) => setSteps(sampleSteps(...args)),
          onReward: (source) => setSteps([samplePayout(source)]),
          onRecovery: (item) => setSteps([sampleRecovery(item)]),
        }} />
      )}

      {step && stage === "review" && (burns ? (
        <Modal open bare title="Burn tokens and claim" onClose={cancel}>
          <BurnConfirm accounts={selected} onCancel={cancel} onConfirm={start}
            summary={<><p className="mb-1">Demo only · No tokens will be burned.</p><SelectionPreview steps={steps} demo compact /></>} />
        </Modal>
      ) : (
        <Modal open wide title={swapOnly ? "Sweep & Swap" : steps.length === 1 ? step.preview.action.title : "Review selection"} description="Demo only · No assets will move." onClose={cancel}
          actions={<>
            <Button variant="ghost" onClick={cancel}>Cancel</Button>
            <Button variant="primary" onClick={start}>Confirm selection</Button>
          </>}>
          <SelectionPreview steps={steps} demo />
        </Modal>
      ))}

      {step && stage !== "review" && stage !== "complete" && (
        <Modal open bare title="Claim simulation" dismissible={stage === "signing"} onClose={cancel}>
          <WalletProgressCard
            progress={{ phase: stage, grouped: true, batchIndex: index + 1, batchCount: steps.length, outcomes: receipts.slice(0, index) }}
            label="Simulated total" lamports={total}
            caption={steps.length > 1 && stage !== "sending" ? steps.length + " transactions · 1 demo approval" :
              (steps.length > 1 ? (index + 1) + " of " + steps.length + " · " : "") + step.preview.action.title}
            demoControls={
              <div className="mt-6 flex justify-center gap-2">
                <Button variant="ghost" onClick={cancel}>Cancel</Button>
                <Button variant="primary" onClick={() => setStage("sending")}>{steps.length > 1 ? "Approve all (demo)" : "Approve demo"}</Button>
              </div>
            }
          />
        </Modal>
      )}
    </main>
  );
}
