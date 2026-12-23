"use client";

import { motion, useInView } from "framer-motion";
import { useReducedMotion } from "./useReducedMotion";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { LogoMark } from "@/components/ui/Logo";
import { gaslessQuote } from "@/lib/cleanup";
import { GASLESS_FEE_PERCENT_LABEL } from "@/lib/config";
import { LEGACY_TOKEN_ACCOUNT_RENT, sol } from "@/lib/content/rent";
import { plural } from "@/lib/format";

const amount = (lamports: number) => sol(Math.round(lamports), 9);

// A short highlight travels along the curve once. The base path stays visible
// before hydration and when the reader prefers reduced motion.
function Stream({ d, delay, play }: { d: string; delay: number; play: boolean }) {
  return <g fill="none" stroke="currentColor" strokeLinecap="round">
    <path d={d} strokeWidth="1.5" opacity=".33" />
    {play && <motion.path d={d} pathLength={1} strokeWidth="3" strokeDasharray=".13 1"
      initial={{ strokeDashoffset: 0.13 }} animate={{ strokeDashoffset: -1 }}
      transition={{ duration: 0.73, delay, ease: "easeInOut" }} />}
  </g>;
}

export function GaslessExample({ count, limit, onChange }: { count: number; limit: number; onChange: (count: number) => void }) {
  const [run, setRun] = useState(0);
  const ref = useRef<HTMLElement>(null);
  const visible = useInView(ref, { once: true, amount: 0.45 });
  const reduce = useReducedMotion();
  const play = visible && !reduce;
  const gross = count * LEGACY_TOKEN_ACCOUNT_RENT;
  const { fee, net } = gaslessQuote(gross);
  const splitAt = 0.59 + (count - 1) * 0.065;
  const control = "grid size-10 place-items-center rounded-full text-hi transition-colors hover:bg-raised disabled:opacity-30";

  return (
    <figure ref={ref} className="overflow-hidden rounded-2xl border border-line bg-raised">
      <figcaption className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 sm:px-5">
        <div>
          <p className="text-14 font-medium text-hi">Gasless example</p>
          <p className="text-12 leading-5 text-meta">{amount(LEGACY_TOKEN_ACCOUNT_RENT)} SOL per account</p>
        </div>
        <div role="group" aria-label="Example account count" className="flex items-center rounded-full bg-overlay p-0.5">
          <button type="button" aria-label="Remove one account" className={control} disabled={count <= 1}
            onClick={() => onChange(count - 1)}><Minus size={16} /></button>
          <span className="w-24 text-center text-14 font-medium text-hi tnum">{plural(count, "account")}</span>
          <button type="button" aria-label="Add one account" className={control} disabled={count >= limit}
            onClick={() => onChange(count + 1)}><Plus size={16} /></button>
        </div>
      </figcaption>
      <div className="grid grid-cols-[minmax(0,1fr)_9rem] items-center gap-2 px-4 py-5 sm:grid-cols-[minmax(0,1fr)_12rem] sm:gap-5 sm:px-5">
        <svg key={count + "-" + run} viewBox="0 0 300 136" preserveAspectRatio="none" aria-hidden
          className="col-start-1 row-start-1 h-36 w-full text-accent">
          {Array.from({ length: count }, (_, i) => {
            const y = 68 + (i - (count - 1) / 2) * Math.min(26, 112 / Math.max(1, count - 1));
            return <g key={i}>
              <Stream d={`M12 ${y} C68 ${y} 76 68 146 68`} delay={i * 0.065} play={play} />
              <path d={`M10 ${y}h.01`} stroke="currentColor" strokeWidth="7" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </g>;
          })}
          <Stream d="M146 68 C222 68 214 32 290 32" delay={splitAt} play={play} />
          <Stream d="M146 68 C222 68 214 104 290 104" delay={splitAt + 0.1} play={play} />
          {[32, 104].map(y => <path key={y} d={`M290 ${y}h.01`} stroke="currentColor" strokeWidth="6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
        </svg>
        <div className="pointer-events-none col-start-1 row-start-1 grid place-items-center">
          <motion.div key={count + "-" + run} className="relative rounded-2xl bg-raised p-1 shadow-[0_6px_26px_rgb(100_149_237/0.22)]"
            animate={play ? { scale: [1, 1.14, 1] } : { scale: 1 }} transition={{ delay: splitAt, duration: 0.42 }}>
            <LogoMark size={40} />
          </motion.div>
        </div>
        <div className="col-start-2 row-start-1 grid h-36 grid-rows-2 items-center text-12 leading-6 text-mid">
          <div>Your wallet
            <p className="font-mono text-16 font-medium text-accent-ink sm:text-20"><AnimatedNumber value={net} format={amount} /> SOL</p>
          </div>
          <div>Gasless fee · {GASLESS_FEE_PERCENT_LABEL}
            <p className="font-mono text-14 text-hi sm:text-16"><AnimatedNumber value={fee} format={amount} /> SOL</p>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line bg-base/60 px-4 py-3 text-12 leading-5 text-mid sm:px-5">
        <span>Rent recovered · {amount(gross)} SOL</span>
        <span>Your network fee · 0 SOL</span>
        {!reduce && <button type="button" onClick={() => setRun(n => n + 1)} className="inline-flex items-center gap-1 py-1 hover:text-hi">
          <RotateCcw size={12} aria-hidden />Replay
        </button>}
      </div>
      <span aria-live="polite" className="sr-only">{plural(count, "account")}. Your wallet receives {amount(net)} SOL after a {amount(fee)} SOL fee.</span>
    </figure>
  );
}
