"use client";

/**
 * The example approval sheet: what a wallet shows for one SolCleanup claim,
 * line by line. Every row carries the number of the Docs section that
 * explains it and links there; the row for the section being read is lit.
 * All figures are an example (see EXAMPLE in DocsView), labelled as such.
 */
import { motion } from "framer-motion";
import { useEffect, useState, type ReactNode } from "react";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";

export type SectionId = "read" | "close" | "checks" | "anatomy" | "fees" | "privacy";

export type SheetRow = {
  id: string;
  section: SectionId;
  /** Other sections that also light this row (the anatomy lights every instruction). */
  also?: SectionId[];
  n: number;
  label: ReactNode;
  value: ReactNode;
  /** Amounts and addresses only. */
  mono?: boolean;
};

const ease = [0.16, 1, 0.3, 1] as const;

export function Marker({ n, on = false, tone = "accent", className = "" }: { n: number; on?: boolean; tone?: "accent" | "ink"; className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-flex size-[22px] shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-semibold tnum transition-colors duration-300 ${
        on ? "bg-accent text-[var(--on-accent)]" : tone === "ink" ? "border border-line-hover text-meta" : "border border-[rgb(100_149_237/0.45)] text-accent-ink"
      } ${className}`}
    >
      {n}
    </span>
  );
}

type Props = {
  title: string;
  balanceLamports: number;
  /** Increments each time an account's rent lands: the balance line pulses. */
  arrivals?: number;
  /** Count the balance up (desktop opening) or show it as is. */
  countUp?: boolean;
  rows: SheetRow[];
  active: SectionId | null;
  /** Row ids currently flashed by the opening sequence. */
  flash?: string[];
  footer: ReactNode;
};

const fmt = (lamports: number) => `+${(lamports / 1e9).toFixed(5)}`;

export function ApprovalSheet({ title, balanceLamports, arrivals = 0, countUp = true, rows, active, flash = [], footer }: Props) {
  const [pulse, setPulse] = useState(false);
  useEffect(() => {
    if (arrivals === 0) return;
    setPulse(true);
    const t = window.setTimeout(() => setPulse(false), 300);
    return () => window.clearTimeout(t);
  }, [arrivals]);
  const balanceOn = active === "read" || pulse;
  return (
    <figure
      aria-label="Example of the approval screen your wallet shows for a SolCleanup claim"
      className="relative rounded-[28px] border border-line-hover bg-raised p-4 sm:p-6 shadow-[0_40px_80px_-40px_rgb(var(--shadow-ink)/0.38),0_2px_6px_-2px_rgb(var(--shadow-ink)/0.08)]"
    >
      <span className="absolute -top-3 right-6 rounded-full bg-hi px-3 py-1 text-12 font-medium text-[var(--bg-base)]">Example</span>

      <figcaption className="flex items-center gap-3">
        <span aria-hidden className="flex size-9 items-center justify-center rounded-xl bg-overlay font-mono text-12 font-semibold text-hi">
          sc
        </span>
        <span className="min-w-0">
          <span className="block font-mono text-12 text-meta">solcleanup.xyz</span>
          <span className="block text-16 font-medium text-hi">{title}</span>
        </span>
      </figcaption>

      <a
        href="#read"
        data-balance
        className={`group relative mt-5 flex items-center justify-between gap-3 rounded-2xl border px-3 sm:px-4 py-3.5 transition-colors duration-300 ${
          balanceOn ? "border-[rgb(100_149_237/0.5)] bg-[rgb(100_149_237/0.08)]" : "border-line hover:border-line-hover"
        }`}
      >
        <span className="flex items-center gap-2.5 whitespace-nowrap text-14 text-mid">
          <Marker n={1} on={balanceOn} />
          Balance change
        </span>
        <span className="font-mono text-[20px] font-medium sm:text-[26px] leading-none tracking-[-0.02em] text-accent-ink tnum">
          {countUp ? <AnimatedNumber value={balanceLamports} format={fmt} duration={0.35} /> : fmt(balanceLamports)}
          <span className="ml-1 text-14 text-meta">SOL</span>
        </span>
      </a>

      <ul className="mt-3">
        {rows.map((r) => {
          const on = active !== null && (active === r.section || (r.also?.includes(active) ?? false));
          const lit = flash.includes(r.id);
          return (
            <li key={r.id} data-row={r.id} className="relative">
              {(on || lit) && (
                <motion.span
                  aria-hidden
                  className={`absolute inset-0 rounded-xl ${lit ? "bg-[rgb(100_149_237/0.16)]" : "bg-[rgb(100_149_237/0.08)]"}`}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.4, ease }}
                />
              )}
              <a
                href={`#${r.section}`}
                aria-current={on ? "location" : undefined}
                className={`relative grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-3 border-b border-dashed px-2 py-2.5 text-14 transition-colors duration-300 ${
                  on || lit ? "border-transparent text-hi" : "border-line text-mid hover:text-hi"
                }`}
              >
                <Marker n={r.n} on={on || lit} />
                <span className="min-w-0 truncate">{r.label}</span>
                <span className={`text-12 text-meta ${r.mono ? "font-mono tnum" : ""}`}>{r.value}</span>
              </a>
            </li>
          );
        })}
      </ul>

      <div className="mt-4">{footer}</div>

      <div aria-hidden className="mt-5 grid grid-cols-2 gap-3">
        <span className="flex h-11 items-center justify-center rounded-xl border border-line-hover text-14 font-medium text-mid">Cancel</span>
        <span className="flex h-11 items-center justify-center rounded-xl bg-hi text-14 font-medium text-[var(--bg-base)]">Confirm</span>
      </div>
    </figure>
  );
}
