"use client";

/**
 * LOCAL TEST PAGE for the glass "Slide to claim" control. Nothing here touches a
 * wallet: sliding only counts a confirm. Returns 404 in production builds.
 * Delete this folder when testing is done.
 */
import { notFound } from "next/navigation";
import { useState } from "react";
import { SlideToConfirm } from "@/components/ui/SlideToConfirm";
import { Button } from "@/components/ui/Button";

export default function SlideLab() {
  const [count, setCount] = useState(0);
  const [last, setLast] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [disabled, setDisabled] = useState(false);
  if (process.env.NODE_ENV === "production") notFound();

  const confirm = (where: string) => {
    setCount((c) => c + 1);
    setLast(`${where} · ${new Date().toLocaleTimeString()}`);
  };

  return (
    <main id="main" className="mx-auto max-w-[960px] px-6 pb-48 pt-28">
      <h1 className="text-32 font-medium text-hi">Slide to claim · test</h1>
      <p className="mt-2 text-14 text-mid">
        Local test page. Sliding does nothing real, it only counts. Drag the knob all the way, let go early to see it spring back, or focus
        it and press Enter or Space.
      </p>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={() => setResetKey((k) => k + 1)}>
          Reset sliders
        </Button>
        <Button variant="secondary" onClick={() => setDisabled((d) => !d)}>
          {disabled ? "Enable review" : "Disable review"}
        </Button>
        <p className="text-14 text-mid" aria-live="polite">
          Confirmed <span className="font-mono text-hi tnum">{count}</span> {count === 1 ? "time" : "times"}
          {last && <span className="text-meta"> · last: {last}</span>}
        </p>
      </div>

      <section className="mt-10 space-y-3">
        <h2 className="text-14 text-meta">Like the claim bar on the App page</h2>
        <div className="flex flex-col gap-3 rounded-3xl border border-line bg-[var(--frame)] p-3 shadow-[inset_0_1px_0_var(--frame-highlight),0_24px_48px_-20px_rgb(var(--shadow-ink)/0.45)] backdrop-blur-xl sm:flex-row sm:items-center sm:gap-6 sm:pl-6">
          <div className="min-w-0 flex-1">
            <p className="flex items-baseline gap-2">
              <span className="text-14 text-mid">You get</span>
              <span className="font-mono text-20 text-accent-ink tnum">0.0021</span>
              <span className="text-14 text-accent-dim">SOL</span>
            </p>
            <p className="mt-0.5 text-12 text-meta">3 accounts</p>
          </div>
          <SlideToConfirm className="w-full sm:w-[340px]" label="Slide to review selection" disabled={disabled} resetKey={`bar-${resetKey}`} onConfirm={() => confirm("claim bar")} />
        </div>
      </section>

      <section className="mt-10 space-y-3">
        <h2 className="text-14 text-meta">Full width</h2>
        <SlideToConfirm label="Slide to claim 0.2697 SOL" resetKey={`wide-${resetKey}`} onConfirm={() => confirm("full width")} />
      </section>

      <section className="mt-10 space-y-3">
        <h2 className="text-14 text-meta">Phone width</h2>
        <div className="max-w-[343px]">
          <SlideToConfirm label="Slide to claim 0.0021 SOL" resetKey={`phone-${resetKey}`} onConfirm={() => confirm("phone width")} />
        </div>
      </section>

      <section className="mt-10 space-y-3">
        <h2 className="text-14 text-meta">Disabled (nothing selected)</h2>
        <SlideToConfirm className="sm:w-[340px]" label="Select accounts to claim" disabled onConfirm={() => confirm("disabled — should never fire")} />
      </section>
    </main>
  );
}
