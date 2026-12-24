"use client";

/**
 * Docs as an annotated approval sheet. The page opens on an example of the
 * screen a wallet shows for one SolCleanup claim: fifteen empty accounts close
 * and their rent runs along one line into the sheet's balance. The sheet then
 * stays beside the reading column; every row is numbered after the section
 * that explains it, and the row for the section being read is lit.
 *
 * Every figure on the sheet is an example, labelled as one, computed from the
 * same constants the transaction builder uses.
 */
import Link from "next/link";
import { ArrowRight, ArrowUpRight, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { useReducedMotion } from "./useReducedMotion";
import {
  CU_PADDING_FLAT,
  CU_PADDING_PER_CLOSE,
  CU_PADDING_RATIO,
  FEE_BPS,
  FEE_PERCENT_LABEL,
  FEE_WALLET,
  GASLESS_FEE_PERCENT_LABEL,
  LAMPORTS_PER_SIGNATURE,
  MAX_CLOSES_PER_TX,
  PRIORITY_FEE_MAX,
  PRIORITY_FEE_MIN,
  PRIORITY_FEE_PERCENTILE,
  SWAP_LIMIT,
  SWAP_PERCENT_LABEL,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  VALUE_THRESHOLD_USD,
  solscanAccount,
} from "@/lib/config";
import { gaslessQuote, swapRule } from "@/lib/cleanup";
import { plural } from "@/lib/format";
import { recoveryQuote } from "@/lib/excess";
import { ApprovalFlow } from "./ApprovalFlow";
import { GaslessExample } from "./GaslessExample";
import { LEGACY_TOKEN_ACCOUNT_RENT } from "@/lib/content/rent";
import { ApprovalSheet, Marker, type SectionId, type SheetRow } from "./ApprovalSheet";

/* ---------- the example claim ---------- */

const EX_COUNT = MAX_CLOSES_PER_TX;
const EX_RENT_EACH = LEGACY_TOKEN_ACCOUNT_RENT;
const EX_RENT = EX_COUNT * EX_RENT_EACH;
const EX_FEE = Math.floor((EX_RENT * FEE_BPS) / 10_000);
const EX_PRIORITY = 6_000; // an example priority fee for one transaction
const EX_NETWORK = LAMPORTS_PER_SIGNATURE + EX_PRIORITY;
const EX_NET = EX_RENT - EX_FEE - EX_NETWORK;
const EX_RECOVERY = recoveryQuote(3_000_000);

const sol = (lamports: number, digits = 5) => (lamports / 1e9).toFixed(digits);
const lam = (n: number) => n.toLocaleString("en-US");
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

const SECTIONS: { id: SectionId; n: number; title: string }[] = [
  { id: "read", n: 1, title: "What the scan reads" },
  { id: "close", n: 2, title: "Selecting accounts and using the slider" },
  { id: "gasless", n: 3, title: "Gasless cleanup with zero SOL" },
  { id: "assets", n: 4, title: "OpenOrders, Core NFTs and .sol domains" },
  { id: "rewards", n: 5, title: "Rewards Finder" },
  { id: "stranded", n: 6, title: "Stranded SOL" },
  { id: "sweep", n: 7, title: "Sweep & Swap" },
  { id: "checks", n: 8, title: "One approval for multiple transactions" },
  { id: "anatomy", n: 9, title: "Inside an account closure" },
  { id: "fees", n: 10, title: "Service and network fees" },
  { id: "privacy", n: 11, title: "Privacy and share cards" },
];

/** The sheet's lines for `count` closed accounts: the opening builds them up live. */
const figures = (count: number) => {
  const rent = count * EX_RENT_EACH;
  const fee = Math.floor((rent * FEE_BPS) / 10_000);
  const network = count > 0 ? EX_NETWORK : 0;
  return { rent, fee, network, net: rent - fee - network };
};

const rowsFor = (count: number): SheetRow[] => [
  { id: "close", section: "close", also: ["anatomy"], n: 2, label: `Close account × ${count}`, value: "→ your wallet" },
  { id: "burn", section: "close", also: ["anatomy"], n: 2, label: "Burn", value: "only tokens you pick" },
  { id: "sim", section: "checks", n: 8, label: "Simulation", value: "no errors" },
  { id: "budget", section: "anatomy", n: 9, label: "Compute budget", value: "2 instructions" },
  { id: "fee", section: "fees", also: ["anatomy"], n: 10, label: `Transfer ${sol(figures(count).fee)} SOL`, value: `→ ${short(FEE_WALLET)}`, mono: true },
  { id: "network", section: "fees", n: 10, label: "Network fee", value: `${sol(figures(count).network, 6)} SOL`, mono: true },
];

/* ---------- scroll spy ---------- */

function useActiveSection() {
  const [active, setActive] = useState<SectionId | null>(null);
  useEffect(() => {
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter((e): e is HTMLElement => !!e);
    const seen = new Map<string, boolean>();
    // IntersectionObserver percentage margins are based on width, even vertically.
    let io: IntersectionObserver;
    const watch = () => {
      io?.disconnect();
      seen.clear();
      const h = window.innerHeight;
      io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) seen.set(e.target.id, e.isIntersecting);
          const first = SECTIONS.find((s) => seen.get(s.id));
          setActive(first ? first.id : null);
        },
        { rootMargin: `-${h * 0.3}px 0px -${h * 0.55}px 0px` },
      );
      els.forEach((e) => io.observe(e));
    };
    watch();
    window.addEventListener("resize", watch);
    return () => {
      io.disconnect();
      window.removeEventListener("resize", watch);
    };
  }, []);
  return active;
}

/* ---------- the opening: fifteen accounts close into the sheet ---------- */

const START_MS = 500;
const STEP_MS = 120;
const TRAVEL_MS = 900;
const DONE_MS = START_MS + (EX_COUNT - 1) * STEP_MS + TRAVEL_MS;

type Flow = {
  /** One curve per account, ending where the lines merge. */
  lines: string[];
  /** Account → merge point → sheet edge, for the travelling dots. */
  dots: string[];
  /** Merge point → the Balance change row. */
  trunk: string;
  /** Merge point → the fee transfer row. */
  branch: string;
  edge: number;
  balanceY: number;
  feeY: number;
};

const MERGE_GAP = 84; // the lines meet this far left of the sheet

function useFlow(stage: React.RefObject<HTMLDivElement | null>, chips: React.RefObject<(HTMLLIElement | null)[]>, sheet: React.RefObject<HTMLElement | null>) {
  const [flow, setFlow] = useState<Flow | null>(null);
  const measure = useCallback(() => {
    const s = stage.current?.getBoundingClientRect();
    const root = sheet.current;
    const fig = root?.querySelector("figure")?.getBoundingClientRect();
    const bal = root?.querySelector("[data-balance]")?.getBoundingClientRect();
    const fee = root?.querySelector('[data-row="fee"]')?.getBoundingClientRect();
    if (!s || !fig || !bal || !fee || fig.width === 0) return setFlow(null);
    const edge = fig.left - s.left;
    const balanceY = bal.top - s.top + bal.height / 2;
    const feeY = fee.top - s.top + fee.height / 2;
    const mx = edge - MERGE_GAP;
    const f = (n: number) => n.toFixed(1);
    const lines: string[] = [];
    const dots: string[] = [];
    for (const c of chips.current ?? []) {
      const r = c?.getBoundingClientRect();
      if (!r || r.width === 0) return setFlow(null);
      const x = r.right - s.left;
      const y = r.top - s.top + r.height / 2;
      const dx = (mx - x) * 0.6;
      const curve = `M ${f(x)} ${f(y)} C ${f(x + dx)} ${f(y)}, ${f(mx - dx)} ${f(balanceY)}, ${f(mx)} ${f(balanceY)}`;
      lines.push(curve);
      dots.push(`${curve} L ${f(edge)} ${f(balanceY)}`);
    }
    const half = MERGE_GAP / 2;
    setFlow({
      lines,
      dots,
      trunk: `M ${f(mx)} ${f(balanceY)} L ${f(edge)} ${f(balanceY)}`,
      branch: `M ${f(mx - 18)} ${f(balanceY)} C ${f(mx + half)} ${f(balanceY)}, ${f(mx - half / 2)} ${f(feeY)}, ${f(edge)} ${f(feeY)}`,
      edge,
      balanceY,
      feeY,
    });
  }, [stage, chips, sheet]);

  // The sheet is sticky, so it moves against the page while scrolling: re-measure,
  // and fade the lines out once the reader leaves the opening.
  const [fade, setFade] = useState(1);
  useLayoutEffect(() => {
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        setFade(Math.max(0, 1 - window.scrollY / 320));
        if (window.scrollY < 360) measure();
      });
    };
    measure();
    onScroll();
    const ro = new ResizeObserver(measure);
    if (stage.current) ro.observe(stage.current);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", onScroll);
    };
  }, [measure]);
  return { flow, fade };
}

/* ---------- small building blocks ---------- */

function Table({ head, rows, mono = [] }: { head: string[]; rows: ReactNode[][]; mono?: number[] }) {
  return (
    <>
      {/* Wide screens: a real table. */}
      <div className="mt-6 hidden overflow-hidden rounded-2xl border border-line bg-raised sm:block">
        <table className="w-full border-collapse text-left text-14">
          <thead>
            <tr className="border-b border-line">
              {head.map((h) => (
                <th key={h} scope="col" className="px-4 py-3 text-12 font-medium text-meta">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-b border-line align-top last:border-b-0">
                {r.map((c, j) => (
                  <td key={j} className={`px-4 py-3 leading-6 ${j === 0 ? "text-hi" : "text-mid"} ${mono.includes(j) ? "break-all font-mono text-12 tnum" : ""}`}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Phones: one block per row, each cell under its heading. */}
      <dl className="mt-6 divide-y divide-line rounded-2xl border border-line bg-raised sm:hidden">
        {rows.map((r, i) => (
          <div key={i} className="space-y-2 px-4 py-4 text-14 leading-6">
            {r.map((c, j) =>
              j === 0 ? (
                <dt key={j} className={`font-medium text-hi ${mono.includes(j) ? "break-all font-mono text-12" : ""}`}>
                  {c}
                </dt>
              ) : (
                <dd key={j} className="text-mid">
                  <span className="block text-12 text-meta">{head[j]}</span>
                  <span className={mono.includes(j) ? "break-all font-mono text-12" : ""}>{c}</span>
                </dd>
              ),
            )}
          </div>
        ))}
      </dl>
    </>
  );
}

/** On narrow screens the sheet isn't beside the text, so each section shows its own line from it. */
function OnYourWallet({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <p className="mt-5 rounded-xl border border-dashed border-line-hover px-3 py-2.5 lg:hidden">
      <span className="block text-12 text-meta">On the wallet screen</span>
      <span className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3 text-14 text-hi">
        {label}
        <span className={`text-12 text-meta ${mono ? "font-mono tnum" : ""}`}>{value}</span>
      </span>
    </p>
  );
}

function Section({ id, children, wallet }: { id: SectionId; children: ReactNode; wallet: { label: string; value: string; mono?: boolean } }) {
  const s = SECTIONS.find((x) => x.id === id)!;
  const reduce = useReducedMotion();
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-28 pt-20 first:pt-0">
      <h2 id={`${id}-title`} className="heading flex items-start gap-3 text-[26px] font-medium text-hi md:gap-4 md:text-32">
        <motion.span className="mt-[3px] flex shrink-0 md:mt-[7px]" initial={false}
          whileInView={reduce ? undefined : { scale: [0.8, 1.12, 1], rotate: [-16, 5, 0] }}
          viewport={{ once: true }} transition={{ duration: 0.52 }}>
          <Marker n={s.n} className="size-7 text-12" />
        </motion.span>
        <motion.span className="text-balance" initial={false}
          whileInView={reduce ? undefined : { x: [12, 0], opacity: [0.6, 1] }}
          viewport={{ once: true }} transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}>{s.title}</motion.span>
      </h2>
      <OnYourWallet {...wallet} />
      <div className="mt-6 space-y-4 text-16 leading-7 text-mid [&_p]:max-w-[68ch]">{children}</div>
    </section>
  );
}

const Code = ({ children }: { children: ReactNode }) => <code className="break-all rounded bg-overlay px-1.5 py-0.5 font-mono text-14 text-hi">{children}</code>;

/* ---------- page ---------- */

export function DocsView({ maxSponsored }: { maxSponsored: number }) {
  const active = useActiveSection();
  const [sponsoredCount, setSponsoredCount] = useState(Math.min(4, maxSponsored));
  const reduce = useReducedMotion();

  const stage = useRef<HTMLDivElement>(null);
  const chips = useRef<(HTMLLIElement | null)[]>([]);
  const sheet = useRef<HTMLDivElement>(null);
  const { flow, fade } = useFlow(stage, chips, sheet);

  // The opening run: accounts land one by one; `run` remounts it for a replay.
  const [run, setRun] = useState(0);
  const [landed, setLanded] = useState(0);
  useEffect(() => {
    if (reduce) {
      setLanded(EX_COUNT);
      return;
    }
    setLanded(0);
    const timers = Array.from({ length: EX_COUNT }, (_, i) =>
      window.setTimeout(() => setLanded(i + 1), START_MS + i * STEP_MS + TRAVEL_MS * 0.92),
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [run, reduce]);
  const done = landed === EX_COUNT;

  return (
    <div ref={stage} className="relative mx-auto w-full max-w-[1280px] px-6 pb-32 pt-28 lg:pt-36">
      {/* The SOL path: every account's rent runs into one line to the balance; 3.5% branches off to the fee wallet. */}
      {flow && fade > 0 && (
        <div aria-hidden style={{ opacity: fade }} className="pointer-events-none absolute inset-0 hidden xl:block">
          <svg className="absolute inset-0 h-full w-full overflow-visible">
            {flow.lines.map((d, i) => (
              <path key={i} d={d} fill="none" stroke="var(--accent)" strokeOpacity={done ? 0.42 : 0.26} strokeWidth={1} className="transition-[stroke-opacity] duration-700" />
            ))}
            <path d={flow.trunk} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeOpacity={landed > 0 ? 0.9 : 0.3} className="transition-[stroke-opacity] duration-500" />
            {done && <path key={`b-${run}`} d={flow.branch} pathLength={1} fill="none" stroke="var(--accent)" strokeWidth={1.5} className={reduce ? "" : "docs-branch"} />}
          </svg>
          <span
            className="absolute -translate-x-full -translate-y-full whitespace-nowrap rounded bg-base px-1 pb-1 text-[11px] font-medium text-accent-ink"
            style={{ left: flow.edge - 6, top: flow.balanceY - 2 }}
          >
            Your wallet
          </span>
          {done && (
            <span
              className={`absolute -translate-x-full -translate-y-full whitespace-nowrap rounded bg-base px-1 pb-1 text-[11px] text-meta ${reduce ? "" : "docs-branch-label"}`}
              style={{ left: flow.edge - 6, top: flow.feeY - 2 }}
            >
              Fee wallet · {FEE_PERCENT_LABEL}
            </span>
          )}
        </div>
      )}
      {!reduce &&
        flow?.dots.map((d, i) => (
          <span
            key={`${run}-${i}`}
            aria-hidden
            className="docs-sol-dot pointer-events-none absolute left-0 top-0 hidden size-[9px] rounded-full bg-accent shadow-[0_0_0_4px_rgb(100_149_237/0.2),0_0_14px_rgb(100_149_237/0.6)] xl:block"
            style={{ offsetPath: `path('${d}')`, animationDelay: `${START_MS + i * STEP_MS}ms`, animationDuration: `${TRAVEL_MS}ms` }}
          />
        ))}

      <div className="grid grid-cols-1 gap-x-16 lg:grid-cols-[minmax(0,1fr)_400px]">
        {/* ---- Left: the opening, then the reading column ---- */}
        <div className="min-w-0">
          <header id="overview" className="grid grid-cols-1 gap-10 lg:min-h-[640px] xl:grid-cols-[minmax(0,1fr)_300px]">
            <div>
              <h1 className="display max-w-[11ch] text-48 font-medium text-hi md:text-72 xl:max-w-none xl:text-[60px]">Everything your wallet will show you.</h1>
              <p className="mt-6 max-w-[46ch] text-20 leading-8 text-mid">
                Follow a rent refund from scan to approval. See what you can close, which assets stay protected and when SolCleanup can cover the network fee.
              </p>
              {/* Phones and tablets: the sheet sits here, once, before the contents. */}
              <div className="mt-8 max-w-[420px] lg:hidden">
                <Sheet active={active} count={EX_COUNT} countUp={false} />
              </div>
              <nav aria-label="On this page" className="mt-10 max-w-[420px]">
                <ol className="border-t border-line">
                  {SECTIONS.map((s) => (
                    <li key={s.id}>
                      <a href={`#${s.id}`} className="group flex items-center gap-3 border-b border-line py-2.5 text-14 text-mid transition-colors hover:text-hi">
                        <Marker n={s.n} on={active === s.id} />
                        {s.title}
                        <ArrowRight size={14} strokeWidth={1.75} className="ml-auto -translate-x-1 text-meta opacity-0 transition-[opacity,transform] duration-300 group-hover:translate-x-0 group-hover:opacity-100" aria-hidden />
                      </a>
                    </li>
                  ))}
                </ol>
              </nav>
            </div>

            {/* Fifteen example accounts, closed one by one. Wide screens only: elsewhere the sheet stands alone. */}
            <div className="hidden xl:block xl:pr-[112px]">
              <p className="text-12 text-meta">Example: {EX_COUNT} empty accounts</p>
              <ol className="mt-3 space-y-1">
                {Array.from({ length: EX_COUNT }, (_, i) => (
                  <li
                    key={`${run}-${i}`}
                    ref={(el) => {
                      chips.current[i] = el;
                    }}
                    className={`flex h-[26px] items-center justify-between rounded-lg border border-line bg-raised px-2.5 font-mono text-[11px] text-meta tnum ${reduce || i < landed ? "docs-chip-closed" : "docs-chip"}`}
                    style={reduce || i < landed ? undefined : { animationDelay: `${START_MS + i * STEP_MS}ms` }}
                  >
                    <span>
                      #{String(i + 1).padStart(2, "0")} {reduce || i < landed ? "closed" : "empty"}
                    </span>
                    <span>{sol(EX_RENT_EACH)}</span>
                  </li>
                ))}
              </ol>
              <button
                type="button"
                onClick={() => setRun((r) => r + 1)}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-12 text-meta transition-colors hover:text-hi motion-reduce:hidden"
              >
                <RotateCcw size={12} strokeWidth={1.75} aria-hidden /> Replay
              </button>
            </div>
          </header>

          <main id="main" className="mt-24 lg:mt-16">
            <Section id="read" wallet={{ label: "Balance change", value: `+${sol(EX_NET)} SOL` , mono: true }}>
              <p>
                Paste a public address into <Link href="/check" className="text-accent-ink hover:underline">Scan</Link>. You can check a wallet without connecting or signing.
                SolCleanup reads accounts under both token programs, checks their mints and looks for rewards and stranded SOL.
                The example here shows only the refund from closing {EX_COUNT} empty accounts.
              </p>
              <Table
                head={["Token program", "Address"]}
                mono={[1]}
                rows={[
                  ["SPL Token", TOKEN_PROGRAM_ID],
                  ["Token-2022", TOKEN_2022_PROGRAM_ID],
                ]}
              />
              <p>
                The scan total estimates the SOL value of net empty-account refunds, additional stranded SOL, priced rewards
                and unlocked inactive stake. Any excess already in a refund counts once. Unpriced rewards appear separately.
                Your final return depends on what you select, current prices, network costs and any new account deposits.
              </p>
              <p>
                For example, a USDC payout contributes to the SOL estimate, but arrives as USDC. Wrapped SOL stays wrapped.
                The estimate excludes optional sales, burns and <a href="#assets" className="text-accent-ink hover:underline">OpenOrders deposits</a>.
              </p>
            </Section>

            <Section id="close" wallet={{ label: `Close account × ${EX_COUNT}`, value: "→ your wallet" }}>
              <p>
                Connect the same wallet in <Link href="/app" className="text-accent-ink hover:underline">App</Link>.
                Check the selected rows under <strong className="font-medium text-hi">All</strong> and untick anything you want to keep.
                Accounts needed to receive rewards stay open.
              </p>
              <p>
                If an empty hSOL account shows <strong className="font-medium text-hi">Close</strong>, select it by hand.
                The slider works even when Empty and Burn both show zero. Closing that account returns its rent without
                burning any hSOL. An account that still holds hSOL stays locked.
              </p>
              <Table
                head={["Selection", "What happens"]}
                rows={[
                  ["Empty account", "Closing it returns the SOL it holds. The balance varies with the account’s size and when it opened."],
                  ["Reward", "Collect the payout in its original currency. An empty Pump.fun or PumpSwap rewards account can also return rent."],
                  ["Swap to SOL", "Selecting an eligible balance in Burn sends it to swap review. You can also choose it in Sweep & Swap."],
                  ["Burn", "Check the asset and amount before confirming. Burning is permanent. A compressed NFT (cNFT) returns no rent and still costs a network fee."],
                  ["Manual selection", `SolCleanup skips NFTs, unpriced balances and balances worth $${VALUE_THRESHOLD_USD} or more by default. An unpriced token can still have value.`],
                  ["Protected", "SolCleanup blocks burns and swaps for recognized liquidity pool and liquid staking balances. It also protects identified DeFi position NFTs."],
                  ["Unavailable", "Frozen accounts, unverifiable mints, confidential balances, another wallet’s close authority or a wrapped SOL balance can prevent closure."],
                ]}
              />
              <p>
                To review a single NFT or cNFT, clear the selection, open its tab and tick the item.
                Drag the slider to the end or focus it and press Enter or Space. Review the burn warning before you approve.
                If the slider is disabled, check the message beside it for network fees or swap requirements.
              </p>
            </Section>

            <Section id="gasless" wallet={{ label: "Your network fee", value: "0 SOL" }}>
              <p>
                If your wallet has little or no SOL, look for <strong className="font-medium text-hi">Gasless cleanup</strong> in App.
                When sponsorship is available, SolCleanup pays the network fee for up to {maxSponsored} eligible items.
                Choose “Select all ready” to combine eligible payouts in one transaction without burning tokens or NFTs.
                The gasless fee is <strong className="font-medium text-hi">{GASLESS_FEE_PERCENT_LABEL} of recovered SOL</strong>.
                It replaces the standard {FEE_PERCENT_LABEL} fee.
              </p>
              <GaslessExample count={sponsoredCount} limit={maxSponsored} onChange={setSponsoredCount} />
              <ol className="list-decimal space-y-2 pl-5 marker:text-accent-ink">
                <li>Check the selected rows. Recovering stranded SOL keeps the source open. Closing the same account already returns its excess.</li>
                <li>You can combine Pump.fun SOL creator fees and cashback with eligible Pump.fun and PumpSwap rent, empty token accounts and stranded SOL.
                  The combined payout must leave your wallet at or above the Solana minimum. The service fee retained by SolCleanup
                  must cover at least three times the network cost. For smaller rewards, wait for more SOL or use a funded wallet.</li>
                <li>To close an account holding a tiny USDC balance, select it manually. The combined balance must be below 0.01 USDC.
                  Confirm the exact amount to burn. Burning permanently destroys the USDC and returns only the account’s SOL deposit after fees.</li>
                <li>Slide to review gasless cleanup. Check the addresses and net SOL. Choose “View fee breakdown in Docs” to see the charge before signing.</li>
                <li>After confirmation, rescan to review other actions. Other rewards, swaps, burns and OpenOrders closures require a separate transaction.</li>
              </ol>
            </Section>

            <Section id="assets" wallet={{ label: "OpenOrders or Core NFT", value: "One item per review" }}>
              <p>
                Open <strong className="font-medium text-hi">Open orders, Core NFTs &amp; domains</strong> in Scan or App.
                Scan is read-only. In App, use the review button beside an eligible item. These actions have their own review
                and stay separate from the table slider.
              </p>
              <Table
                head={["Asset", "What to check"]}
                rows={[
                  ["OpenOrders", "Check the market and account address for OpenBook v1, OpenBook v2 or Serum v3. Orders, unsettled funds or rebates block closure. Choose Review close to see the estimated refund after fees."],
                  ["Metaplex Core NFT", "Check the asset address and collection before choosing Review burn. A burn permanently destroys the NFT and may return only part of its deposit. SolCleanup blocks the burn if it detects activity or holdings tied to the NFT’s signer or cannot verify them."],
                  [".sol domains", "Choose Show domains to check direct Solana Name Service (SNS) registrations. Domains are view-only and excluded from cleanup."],
                ]}
              />
              <p>
                The SOL held in an account can differ from what you’ll receive. SolCleanup simulates each close or burn
                and checks for a positive return after the {FEE_PERCENT_LABEL} rent fee and network costs.
                If a source couldn’t load, choose <strong className="font-medium text-hi">Retry</strong> in this panel.
              </p>
            </Section>

            <Section id="rewards" wallet={{ label: "Reward payout", value: "SOL or tokens" }}>
              <p>
                Open Rewards to see each protocol and the amounts found. For example, select Raydium fees and a Meteora reward
                alongside an empty account, then slide to review all three. Collecting the rewards leaves your liquidity in place.
              </p>
              <Table
                head={["Source", "What you can collect"]}
                rows={[
                  ["Pump.fun", "SOL and USDC cashback, trading incentives and direct creator fees."],
                  ["PumpSwap", "Wrapped SOL cashback, trading incentives and direct creator fees in wrapped SOL or USDC."],
                  ["Raydium", "CLMM trading fees and liquidity rewards, V3, V5 and V6 farm harvests, and LaunchLab creator fees in wrapped SOL or USDC."],
                  ["Meteora", "DAMM v2 trading fees and farming rewards. DLMM V2 trading fees and liquidity mining rewards on positions you own. Wide positions can take several transactions."],
                  ["Orca", "Trading fees and incentives from standard Whirlpool positions. Bundled positions are excluded."],
                  ["Kamino", "Farm and lending incentives, including eligible delegated positions. Your deposits and loans stay in place."],
                ]}
              />
              <p>
                If a reward check is incomplete, Scan names the affected source. Choose <strong className="font-medium text-hi">Retry scan</strong> to check it again.
                For some Pump.fun accounts, SolCleanup uses an unsigned simulation to verify the SOL cashback while keeping the rent reserve protected.
              </p>
              <p>
                Shared creator fees, fees assigned to another wallet and off-chain airdrops are outside these checks.
              </p>
              <p>
                <strong className="font-medium text-hi">Inactive stake includes your principal.</strong> Review it separately.
                A full withdrawal closes the unlocked stake account. Active and locked stake stay in place.
              </p>
            </Section>

            <Section id="stranded" wallet={{ label: "Recover excess SOL", value: "Account stays open" }}>
              <p>
                SOL sent to a token account or mint can leave it above its minimum rent balance. For example, if an account holds
                0.005 SOL and needs 0.002 SOL to stay open, the excess is 0.003 SOL. The {FEE_PERCENT_LABEL} recovery fee
                is {sol(Number(EX_RECOVERY.fee), 6)} SOL, leaving {sol(Number(EX_RECOVERY.net), 6)} SOL before network costs.
              </p>
              <p>
                Scan checks your token accounts and the mints they reference where you hold mint authority. You can also paste
                a mint, token account or SPL multisig address directly to check its balance and authority.
              </p>
              <p>
                Choose a Stranded SOL row in App as the token owner or mint authority. Selecting a recovery replaces a close of that same account. Other selections stay checked.
                The combined gasless payout must cover sponsorship and leave your wallet at or above its minimum balance. <Code>WithdrawExcessLamports</Code> returns the
                excess to your wallet and leaves the tokens untouched. Closing an empty account already returns the excess.
                Wrapped SOL is excluded. Multisig and program-controlled sources are read-only.
              </p>
            </Section>

            <Section id="sweep" wallet={{ label: "Sell selected balances", value: "Receive SOL" }}>
              <p>
                {swapRule} Select up to {SWAP_LIMIT} eligible balances at a time. The same rules apply when you select a token in Burn.
              </p>
              <Table
                head={["Example selection", "What you review"]}
                rows={[
                  ["One $0.06 balance", "It stays in your wallet until you select another eligible balance."],
                  ["Two $0.06 balances", "Both qualify. Each gets its own Jupiter quote and transaction."],
                  ["One $0.10 balance", "It qualifies on its own. Review the full amount to sell and the minimum SOL output."],
                ]}
              />
              <p>
                Each sale uses the full selected balance and a 0.5% slippage limit. If there’s no supported route or the minimum
                proceeds won’t cover the network cost, the tokens stay in your wallet. An expired quote needs a fresh review.
                A failed swap never triggers a burn.
              </p>
              <p>
                The same transaction closes the original account and returns its rent along with the temporary deposits.
                Choose <strong className="font-medium text-hi">Check for more rent</strong> on the result screen to find other eligible accounts.
              </p>
            </Section>

            <Section id="checks" wallet={{ label: "Simulation", value: "no errors" }}>
              <p>
                Slide to review your selection. Check the payouts, any full balances being sold and the names of any tokens
                you intend to burn. SolCleanup rechecks balances and simulates the transactions before requesting signatures.
              </p>
              <ApprovalFlow />
              <p>
                Wallets that support <Code>signAllTransactions</Code> can receive the group in one signing request.
                Your wallet controls how many prompts you see. Without batch signing, approve each transaction in turn.
              </p>
              <p>
                Signed transactions are submitted in order and confirm separately. If you decline or a step fails, earlier
                confirmations still count. Check wallet activity or Solscan before retrying, then rescan for remaining items.
              </p>
            </Section>

            <Section id="anatomy" wallet={{ label: "Compute budget", value: "2 instructions" }}>
              <p>
                SolCleanup groups up to {MAX_CLOSES_PER_TX} account closures in a versioned transaction.
                These are the instructions you may see for rent recovery. Rewards and swaps add instructions from their own programs.
              </p>
              <Table
                head={["Program", "Instruction", "What it does"]}
                mono={[1]}
                rows={[
                  ["ComputeBudget", "setComputeUnitLimit", `Simulated units × ${CU_PADDING_RATIO} + ${lam(CU_PADDING_FLAT)}, plus ${lam(CU_PADDING_PER_CLOSE)} per closed account.`],
                  [
                    "ComputeBudget",
                    "setComputeUnitPrice",
                    `Your RPC's "high" estimate, else p${Math.round(PRIORITY_FEE_PERCENTILE * 100)} of recent fees, kept between ${lam(PRIORITY_FEE_MIN)} and ${lam(PRIORITY_FEE_MAX)} µ-lamports.`,
                  ],
                  ["Token", "burnChecked", "Burns exactly the balance you confirmed."],
                  ["Token-2022", "harvestWithheldTokensToMint", "Moves any withheld transfer fees to the mint before closing."],
                  ["Token", "closeAccount", "Closes your account and returns rent to your wallet."],
                  ["Pump.fun or PumpSwap", "close_user_volume_accumulator", "Closes an empty rewards account."],
                  ["System", "transfer", `Transfers ${FEE_PERCENT_LABEL} of recovered rent for standard cleanup or ${GASLESS_FEE_PERCENT_LABEL} for gasless cleanup.`],
                ]}
              />
              <p>Within one transaction, the instructions succeed together or their changes roll back.</p>
            </Section>

            <Section id="fees" wallet={{ label: `Transfer ${sol(EX_FEE)} SOL`, value: `→ ${short(FEE_WALLET)}` , mono: true }}>
              <p>
                For standard claims, SolCleanup takes {FEE_PERCENT_LABEL} of each reviewed reward, including cashback, trading fees, creator fees
                and farm incentives. The fee is paid in the same asset and rounded down to its smallest unit.
                Select “View fee breakdown in Docs” during reward review to see each charge before signing. Inactive stake withdrawals are exempt.
              </p>
              <p>
                If SolCleanup cannot receive a token yet, the affected claim is paused. Other claims remain available.
                You only fund receiving accounts for your own wallet.
              </p>
              <p>
                Sweep & Swap charges {SWAP_PERCENT_LABEL} once per swap. Jupiter includes it in the quote or SolCleanup deducts it
                from the minimum SOL output. The rent fee applies only to the original account. For a separate stranded SOL
                withdrawal, SolCleanup charges {FEE_PERCENT_LABEL} of the excess with standard recovery or {GASLESS_FEE_PERCENT_LABEL} with gasless recovery.
                Excess returned by closing an account carries no additional recovery fee.
              </p>
              <p>
                Standard cleanup costs {FEE_PERCENT_LABEL} of recovered rent plus network fees. With{" "}
                <a href="#gasless" className="text-accent-ink hover:underline">gasless cleanup</a>, you pay {GASLESS_FEE_PERCENT_LABEL} of recovered SOL, including eligible Pump.fun rewards,
                and SolCleanup covers the network fee. Both rates round down to the lamport. Here’s the standard calculation
                for the {EX_COUNT} empty accounts in the example.
              </p>
              <div className="mt-6 rounded-2xl border border-line bg-raised p-5 font-mono text-14 leading-7 text-hi">
                <p>fee = floor(rent returned × {FEE_BPS} / 10,000)</p>
                <p className="text-meta">
                  floor({lam(EX_RENT)} × {FEE_BPS} / 10,000) = {lam(EX_FEE)} lamports = {sol(EX_FEE)} SOL
                </p>
              </div>
              <p>
                Service fees settle only when the transaction succeeds. If you followed a referral link,
                SolCleanup can share the fee with the referrer in the same transaction. Your service fee stays the same.
                The public fee wallet receives the remainder.
              </p>
              <a
                href={solscanAccount(FEE_WALLET)}
                target="_blank"
                rel="noopener noreferrer"
                className="group inline-flex max-w-full items-center gap-2 rounded-xl border border-line bg-raised px-4 py-3 font-mono text-12 text-hi transition-colors hover:border-line-hover sm:text-14"
              >
                <span className="min-w-0 break-all">{FEE_WALLET}</span>
                <ArrowUpRight size={16} strokeWidth={1.75} className="shrink-0 text-meta transition-colors group-hover:text-hi" aria-hidden />
              </a>
              <p>
                Each transaction has its own network cost, even with one approval. The example uses {lam(LAMPORTS_PER_SIGNATURE)} lamports
                per signature plus a priority fee. An on-chain failure can still cost a network fee.
                A new account for a reward token may also require a refundable SOL deposit.
              </p>
            </Section>

            <Section id="privacy" wallet={{ label: "Your keys", value: "stay in your wallet" }}>
              <p>Your keys stay in your wallet. SolCleanup uses public addresses to check balances and prepare your selection.</p>
              <Table
                head={["What", "Goes to", "What's in it"]}
                rows={[
                  ["Account reads", "The site's Solana RPC", "Public wallet, account and mint addresses for balances, reward checks and simulations."],
                  ["Prices and token names", "Jupiter", "Public mint addresses only, never your wallet address."],
                  ["Swap quotes", "Jupiter", "Token mints, the selected balance and a temporary trading address."],
                  [
                    "Completed claims",
                    "SolCleanup's stats",
                    "Public transaction details from the fee wallet history, including the wallet, SOL returned, fee and account count.",
                  ],
                  [
                    "Page views",
                    "SolCleanup's stats",
                    "The page section and the country and city of your connection. No IP address, no cookie, no wallet. Not counted with Do Not Track or Global Privacy Control on.",
                  ],
                  ["Attack-like requests", "SolCleanup's logs", "Suspicious requests such as fake claims are logged with their IP address for 30 days so they can be blocked."],
                ]}
              />
              <p>
                After a successful claim, open your share card. Choose Paper, Blue or Ink, or use a background image from your device.
                The preview is generated locally. Copy, download or share the 1600 × 900 PNG. SolCleanup leaves your wallet address
                and transaction IDs off the image.
              </p>
            </Section>

            <section aria-labelledby="next-title" className="mt-28 border-t border-line pt-12">
              <h2 id="next-title" className="heading text-32 font-medium text-hi">
                Now compare it with your own wallet.
              </h2>
              <p className="mt-4 max-w-[56ch] text-16 leading-7 text-mid">
                Scan a public address or connect your wallet in App to review your selection.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link href="/check" className="inline-flex h-11 items-center gap-2 rounded-xl bg-hi px-5 text-14 font-medium text-[var(--bg-base)] transition-opacity hover:opacity-90">
                  Check a wallet <ArrowRight size={16} strokeWidth={1.75} aria-hidden />
                </Link>
                <Link href="/app" className="inline-flex h-11 items-center rounded-xl border border-line-hover px-5 text-14 font-medium text-hi transition-colors hover:bg-overlay">
                  Open the app
                </Link>
              </div>
            </section>
          </main>
        </div>

        {/* ---- Right: the sheet, beside the reading column all the way down ---- */}
        <aside aria-label="Example wallet approval" className="hidden lg:block">
          <div ref={sheet} className="sticky top-28">
            <Sheet active={active} count={landed} arrivals={landed} sponsoredCount={active === "gasless" ? sponsoredCount : undefined}
              flash={done && active === null ? ["close", "fee"] : landed > 0 && !done ? ["close"] : []} />
          </div>
        </aside>
      </div>
    </div>
  );
}

function Sheet({
  active,
  count,
  sponsoredCount,
  arrivals,
  countUp = true,
  flash,
}: {
  active: SectionId | null;
  count: number;
  sponsoredCount?: number;
  arrivals?: number;
  countUp?: boolean;
  flash?: string[];
}) {
  const sponsored = sponsoredCount && gaslessQuote(sponsoredCount * EX_RENT_EACH);
  return (
    <ApprovalSheet
      title={sponsoredCount ? `Gasless · ${plural(sponsoredCount, "account")}` : `Close ${EX_COUNT} token accounts`}
      balanceLamports={sponsored ? sponsored.net : figures(count).net}
      arrivals={sponsoredCount ?? arrivals}
      countUp={countUp}
      rows={sponsored ? [
        { id: "close", section: "close", n: 2, label: `Close account × ${sponsoredCount}`, value: "→ your wallet" },
        { id: "fee", section: "gasless", n: 3, label: `Gasless fee · ${GASLESS_FEE_PERCENT_LABEL}`, value: `${sol(sponsored.fee, 9)} SOL`, mono: true },
        { id: "network", section: "gasless", n: 3, label: "Your network fee", value: "0 SOL", mono: true },
        { id: "sim", section: "checks", n: 8, label: "Simulation", value: "no errors" },
      ] : rowsFor(count)}
      active={active}
      flash={flash}
      footer={
        <a
          href="#privacy"
          className={`flex items-center gap-2.5 rounded-xl px-2 py-2 text-12 transition-colors ${active === "privacy" ? "bg-[rgb(100_149_237/0.08)] text-hi" : "text-meta hover:text-hi"}`}
        >
          <Marker n={11} on={active === "privacy"} />
          Signed in your wallet. Your keys never leave it.
        </a>
      }
    />
  );
}
