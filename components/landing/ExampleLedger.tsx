"use client";

import { motion, useInView, useReducedMotion } from "framer-motion";
import { Check, Coins, Layers, RotateCcw, Wallet } from "lucide-react";
import { useRef, useState } from "react";
import { rewardFeeFor, swapFeeFor } from "@/lib/cleanup";
import { FEE_BPS, GROUP_SWAP_MIN_USD, LAMPORTS_PER_SIGNATURE, SWAP_MIN_USD } from "@/lib/config";
import { HOW_STEPS } from "@/lib/content/howItWorks";
import { LEGACY_TOKEN_ACCOUNT_RENT as RENT } from "@/lib/content/rent";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { ShareCard } from "@/components/ui/ShareCard";

const ease = [0.16, 1, 0.3, 1] as const;
const sol = (lamports: number) => (lamports / 1e9).toFixed(6);
const cash = 1_200_000;
const netCash = cash - Number(rewardFeeFor(BigInt(cash)));
const rewards = [
  { name: "Raydium", logo: "raydium.png", note: "CLMM fees", cents: 125 },
  { name: "Meteora", logo: "meteora.png", note: "DLMM rewards", cents: 75 },
];
const swaps = [
  { name: "KMNO", logo: "kamino.png", usd: 0.06 },
  { name: "MET", logo: "meteora.png", usd: 0.12 },
];
const usd = (amount: number) => `$${amount.toFixed(2)}`;
const usdc = (cents: number) => `${(cents / 100).toFixed(2)} USDC`;
const tokens = usdc(rewards.reduce((total, reward) =>
  total + reward.cents - Number(rewardFeeFor(BigInt(reward.cents * 10_000))) / 10_000, 0));
const netRent = (amount: number) => amount - Math.floor(amount * FEE_BPS / 10_000);

// Illustrative minimums at $60/SOL with 0.5% slippage, before adding rent.
function proceeds(value: number) {
  const minimum = Math.floor(Math.round(value / 60 * 1e9) * 995 / 1000);
  return minimum - Number(swapFeeFor(BigInt(minimum)));
}

type Selection = { selected: string[]; toggle: (name: string) => void };

function example(selected: string[]) {
  const picked = swaps.filter((s) => selected.includes(s.name) && s.usd >= GROUP_SWAP_MIN_USD);
  const sales = picked.filter((s) => picked.length > 1 || s.usd >= SWAP_MIN_USD);
  // This example combines SOL cashback and two closures. Stranded SOL is reviewed separately.
  const transactions = ["Cashback + rent", ...rewards.map((r) => r.name), ...sales.map((s) => s.name)];
  const rent = netRent(2 * RENT) + sales.length * netRent(RENT);
  const output = sales.reduce((sum, s) => sum + proceeds(s.usd), 0);
  // Each swap also requires a temporary signature. Allow 6,000 priority lamports per transaction.
  const network = transactions.length * (LAMPORTS_PER_SIGNATURE + 6_000) + sales.length * LAMPORTS_PER_SIGNATURE;
  return { sales, transactions, rent, output, network, net: netCash + rent + output - network };
}

type Receipt = ReturnType<typeof example>;

function Logo({ file }: { file: string }) {
  return <img src={`/protocols/${file}`} width={24} height={24} alt="" className="size-6 shrink-0 rounded-full" />;
}

function Scan({ play }: { play: boolean }) {
  const rows = [
    { name: "2 empty accounts", note: "Refundable rent", amount: `${sol(2 * RENT)} SOL`, icon: <Layers size={18} /> },
    { name: "Pump.fun", note: "Cashback", amount: `${sol(cash)} SOL`, icon: <Logo file="pump.webp" /> },
    ...rewards.map((r) => ({ ...r, amount: usdc(r.cents), icon: <Logo file={r.logo} /> })),
    { name: "Stranded SOL", note: "Recover separately", amount: "0.003000 SOL", icon: <Coins size={18} /> },
    ...swaps.map((s) => ({ ...s, note: "Optional swap", amount: usd(s.usd), icon: <Logo file={s.logo} /> })),
  ];
  return (
    <div className="relative mt-4">
      {play && <motion.div aria-hidden className="pointer-events-none absolute inset-x-0 z-10 h-px bg-accent shadow-[0_0_10px_var(--accent)]"
        initial={{ top: "0%", opacity: 0 }} animate={{ top: "100%", opacity: [0, 1, 1, 0] }}
        transition={{ duration: 1.85, ease: "linear", opacity: { times: [0, 0.08, 0.92, 1], duration: 1.85 } }} />}
      <ul>
        {rows.map((row, i) => (
          <motion.li key={row.name} className="flex items-center gap-2.5 border-b border-dashed border-line py-2.5 text-14 last:border-b-0"
            initial={play ? { opacity: 0.35, x: -5 } : false} animate={{ opacity: 1, x: 0 }}
            transition={{ delay: play ? i * 0.26 : 0, duration: 0.38, ease }}>
            <span aria-hidden className="flex size-6 shrink-0 items-center justify-center text-accent-ink">{row.icon}</span>
            <span className="min-w-0 text-hi">{row.name}<span className="block text-12 text-meta">{row.note}</span></span>
            <span className="ml-auto shrink-0 font-mono text-12 text-mid tnum">{row.amount}</span>
          </motion.li>
        ))}
      </ul>
    </div>
  );
}

function Leader({ label, value }: { label: string; value: string }) {
  return (
    <p className="flex items-baseline text-14 text-mid">
      <span>{label}</span>
      <span className="leader" aria-hidden />
      <span className="shrink-0 font-mono text-12 tnum">{value}</span>
    </p>
  );
}

function Review({ selected, toggle, receipt, play }: Selection & { receipt: Receipt; play: boolean }) {
  const { sales, output, rent, network } = receipt;
  return (
    <div className="mt-4">
      <fieldset>
        <legend className="text-12 text-meta">Try Sweep &amp; Swap with sample balances</legend>
        {swaps.map((s) => {
          const checked = selected.includes(s.name);
          const selling = sales.includes(s);
          return (
            <label key={s.name} className="flex min-h-14 cursor-pointer items-center gap-2.5 border-b border-dashed border-line py-2 text-14 text-hi">
              <input type="checkbox" checked={checked} onChange={() => toggle(s.name)} className="size-4 shrink-0 cursor-pointer accent-hi" />
              <Logo file={s.logo} />
              <span>{s.name}<span className="block font-mono text-12 text-meta">{usd(s.usd)}</span></span>
              <span aria-hidden className="relative mx-1 h-px flex-1 bg-line">
                {selling && play && <motion.span className="absolute -top-0.5 size-[5px] rounded-full bg-accent shadow-[0_0_8px_var(--accent)]"
                  initial={{ left: "0%", opacity: 0 }} animate={{ left: "100%", opacity: [0, 1, 1, 0] }} transition={{ duration: 0.85 }} />}
              </span>
              <motion.span key={String(selling)} initial={play ? { opacity: 0, y: 4 } : false} animate={{ opacity: 1, y: 0 }}
                className={selling ? "font-mono text-12 text-accent-ink tnum" : "text-12 text-meta"}>
                {selling ? `+${sol(proceeds(s.usd))} SOL` : checked ? "Needs a pair" : "Keep"}
              </motion.span>
            </label>
          );
        })}
      </fieldset>
      <p className="mt-3 text-12 text-meta" role="status">
        {sales.length ? `${sales.length === 1 ? "1 Jupiter quote" : "2 Jupiter quotes"} · Minimum output after swap fees` :
          selected.length ? "Select MET to swap both balances." : "Both balances stay in the wallet."}
      </p>
      <div className="mt-5 space-y-2">
        <Leader label="Net Pump.fun cashback" value={`+${sol(netCash)}`} />
        <Leader label={`Net rent · ${2 + sales.length} accounts`} value={`+${sol(rent)}`} />
        <Leader label="Swap proceeds" value={`+${sol(output)}`} />
        <Leader label="Network estimate" value={`−${sol(network)}`} />
      </div>
    </div>
  );
}

function Signed({ receipt, play }: { receipt: Receipt; play: boolean }) {
  const { transactions } = receipt;
  return (
    <div className="mt-4 border-t border-dashed border-line pt-3">
      <p className="flex flex-wrap justify-between gap-1 text-12 text-meta">
        <span>{transactions.length} transactions</span><span>1 wallet approval</span>
      </p>
      <svg aria-hidden viewBox="0 0 340 112" className="mx-auto block w-full max-w-[360px] text-accent">
        {transactions.map((name, i) => {
          const y = 56 + (i - (transactions.length - 1) / 2) * 21;
          const d = `M27 ${y} C94 ${y} 100 56 149 56`;
          return (
            <g key={name}>
              <circle cx="23" cy={y} r="3.5" fill="currentColor" />
              <path d={d} stroke="currentColor" strokeOpacity=".4" fill="none" />
              {play && <motion.path d={d} initial={{ pathLength: 0, pathOffset: 0 }} stroke="currentColor" strokeWidth="3" strokeLinecap="round" fill="none"
                animate={{ pathLength: [0, 0.2, 0], pathOffset: [0, 0.4, 1] }}
                transition={{ duration: 0.8, delay: i * 0.1 }} />}
            </g>
          );
        })}
        <path d="M191 56H295" stroke="currentColor" strokeOpacity=".4" />
        {play && <>
          <motion.circle cx="170" cy="56" fill="currentColor" initial={{ r: 20, opacity: 0 }} animate={{ r: [20, 42], opacity: [0.25, 0] }} transition={{ delay: 1, duration: 0.75 }} />
          <motion.circle cy="56" r="4" fill="currentColor" initial={{ cx: 191, opacity: 0 }} animate={{ cx: 295, opacity: [0, 1, 1, 0] }} transition={{ delay: 1.2, duration: 0.6 }} />
        </>}
        <rect x="149" y="35" width="42" height="42" rx="13" fill="var(--bg-raised)" stroke="currentColor" />
        <Wallet x="159" y="45" size={22} strokeWidth={1.6} className="text-accent-ink" />
        <circle cx="310" cy="56" r="15" fill="currentColor" fillOpacity=".12" stroke="currentColor" />
        <motion.path d="M303 56l5 5 9 -10" fill="none" stroke="var(--accent-ink)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
          initial={play ? { pathLength: 0 } : false} animate={{ pathLength: 1 }} transition={{ delay: play ? 1.7 : 0 }} />
      </svg>
      <ul className="flex flex-wrap gap-1.5">
        {transactions.map((name, i) => (
          <motion.li key={name} initial={play ? { y: 6, opacity: 0.3 } : false} animate={{ y: 0, opacity: 1 }}
            transition={{ duration: 0.4, ease, delay: play ? 1.8 + i * 0.12 : 0 }}
            className="flex items-center gap-1 rounded-md border border-line bg-overlay px-2 py-1 text-12 text-mid">
            <Check size={12} aria-hidden className="text-accent-ink" />{name}
          </motion.li>
        ))}
      </ul>
    </div>
  );
}

export function ExampleLedger({ step, selected, toggle }: Selection & { step: number }) {
  const ref = useRef<HTMLElement>(null);
  const visible = useInView(ref, { once: true, amount: 0.35 });
  const reduce = useReducedMotion();
  const [run, setRun] = useState(0);
  const receipt = example(selected);
  const play = visible && !reduce;
  const signed = step === 2;
  return (
    <motion.figure ref={ref} layout={reduce ? false : "size"} transition={{ duration: 0.45, ease }}
      aria-label={`Example wallet, step ${step + 1}, ${HOW_STEPS[step]!.title}`}
      className="relative rounded-[28px] border border-line-hover bg-raised p-5 shadow-[0_40px_80px_-40px_rgb(var(--shadow-ink)/0.38),0_2px_6px_-2px_rgb(var(--shadow-ink)/0.08)] sm:p-6">
      <span className="absolute -top-3 right-6 rounded-full bg-hi px-3 py-1 text-12 font-medium text-[var(--bg-base)]">Example</span>
      <figcaption className="flex items-center justify-between gap-4">
        <span className="text-16 font-medium text-hi">{["Scan", "Review", "Signed"][step]}</span>
        <button type="button" className="inline-flex motion-reduce:hidden items-center gap-1.5 rounded-lg px-1 py-1 text-12 text-meta hover:text-hi" onClick={() => setRun((n) => n + 1)}>
          <RotateCcw size={12} aria-hidden /> Replay
        </button>
      </figcaption>
      <motion.div key={`${step}-${run}-${play}`} initial={play ? { opacity: 0, y: 6 } : false} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.32, ease }}>
        {step === 0 ? <Scan play={play} /> : signed ? <Signed receipt={receipt} play={play} /> :
          <Review selected={selected} toggle={toggle} receipt={receipt} play={play} />}
      </motion.div>
      {step > 0 && (
        <div className="mt-5 space-y-2 border-t border-hi pt-3" aria-live="polite">
          <div className="flex flex-wrap items-baseline justify-between gap-1">
            <span className="text-14 font-medium text-hi">{signed ? "Received" : "Estimated return"}</span>
            <span className="font-mono text-20 font-medium leading-none text-accent-ink tnum sm:text-32 sm:tracking-[-0.02em]">
              +<AnimatedNumber value={receipt.net} format={sol} duration={0.7} />
              <span className="ml-1 text-14 text-meta">SOL</span>
            </span>
          </div>
          <Leader label="Raydium + Meteora" value={`+${tokens}`} />
          {signed && <div className="flex items-center justify-between gap-3 pt-4">
            <span className="text-12 text-meta">Simulated claim</span>
            <ShareCard demo lamports={receipt.net} count={receipt.transactions.length} />
          </div>}
        </div>
      )}
    </motion.figure>
  );
}
