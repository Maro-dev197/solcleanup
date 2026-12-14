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
import { ArrowRight, ArrowUpRight, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "framer-motion";
import {
  CU_PADDING_FLAT,
  CU_PADDING_PER_CLOSE,
  CU_PADDING_RATIO,
  FEE_BPS,
  FEE_PERCENT_LABEL,
  FEE_WALLET,
  LAMPORTS_PER_SIGNATURE,
  MAX_CLOSES_PER_TX,
  PRIORITY_FEE_MAX,
  PRIORITY_FEE_MIN,
  PRIORITY_FEE_PERCENTILE,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  VALUE_THRESHOLD_USD,
  solscanAccount,
} from "@/lib/config";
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

const sol = (lamports: number, digits = 5) => (lamports / 1e9).toFixed(digits);
const lam = (n: number) => n.toLocaleString("en-US");
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

const SECTIONS: { id: SectionId; n: number; title: string }[] = [
  { id: "read", n: 1, title: "What the scan reads" },
  { id: "close", n: 2, title: "What gets closed, and what never does" },
  { id: "checks", n: 3, title: "Checked again before your wallet opens" },
  { id: "anatomy", n: 4, title: "Every instruction, in order" },
  { id: "fees", n: 5, title: `The ${FEE_PERCENT_LABEL} fee` },
  { id: "privacy", n: 6, title: "What leaves your browser" },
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
  { id: "sim", section: "checks", n: 3, label: "Simulation", value: "no errors" },
  { id: "budget", section: "anatomy", n: 4, label: "Compute budget", value: "2 instructions" },
  { id: "fee", section: "fees", also: ["anatomy"], n: 5, label: `Transfer ${sol(figures(count).fee)} SOL`, value: `→ ${short(FEE_WALLET)}`, mono: true },
  { id: "network", section: "fees", n: 5, label: "Network fee", value: `${sol(figures(count).network, 6)} SOL`, mono: true },
];

/* ---------- scroll spy ---------- */

function useActiveSection() {
  const [active, setActive] = useState<SectionId | null>(null);
  useEffect(() => {
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter((e): e is HTMLElement => !!e);
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = SECTIONS.find((s) => seen.get(s.id));
        setActive(first ? first.id : null);
      },
      { rootMargin: "-30% 0px -55% 0px" },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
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
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-28 pt-20 first:pt-0">
      <h2 id={`${id}-title`} className="heading flex items-start gap-3 text-[26px] font-medium text-hi md:gap-4 md:text-32">
        <Marker n={s.n} className="mt-[3px] size-7 text-12 md:mt-[7px]" />
        <span className="text-balance">{s.title}</span>
      </h2>
      <OnYourWallet {...wallet} />
      <div className="mt-6 space-y-4 text-16 leading-7 text-mid [&_p]:max-w-[68ch]">{children}</div>
    </section>
  );
}

const Code = ({ children }: { children: ReactNode }) => <code className="rounded bg-overlay px-1.5 py-0.5 font-mono text-14 text-hi">{children}</code>;

/* ---------- page ---------- */

export function DocsView() {
  const active = useActiveSection();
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
                This is an example of the approval screen for a SolCleanup claim. Every line on it is explained below, so you can check
                it against your own wallet before you sign.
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
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-12 text-meta transition-colors hover:text-hi"
              >
                <RotateCcw size={12} strokeWidth={1.75} aria-hidden /> Replay
              </button>
            </div>
          </header>

          <main id="main" className="mt-24 lg:mt-16">
            <Section id="read" wallet={{ label: "Balance change", value: `+${sol(EX_NET)} SOL` , mono: true }}>
              <p>
                The balance change your wallet shows is the rent locked in the accounts you picked, minus the fees below. To find those
                accounts, the app calls <Code>getParsedTokenAccountsByOwner</Code> once for each Solana token program, then reads every
                mint those accounts point to.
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
                It also looks for your pump.fun and PumpSwap reward accounts. Prices and token names come from Jupiter, and only for
                mints that matter: empty accounts and anything with a balance.
              </p>
              <p>
                Each account returns exactly the SOL it holds. Solana has lowered its rent over time, so accounts opened recently hold
                less than older ones. The example uses {sol(EX_RENT_EACH)} SOL per account, what older accounts hold.
              </p>
            </Section>

            <Section id="close" wallet={{ label: `Close account × ${EX_COUNT}`, value: "→ your wallet" }}>
              <p>
                Every account gets exactly one outcome. The risky cases are decided first, so an account you might want to keep never
                looks like an empty one.
              </p>
              <Table
                head={["Account", "What happens", "Picked for you?"]}
                rows={[
                  ["Balance is exactly 0", "Closed. The rent comes back to your wallet.", "Yes. The only kind picked by default."],
                  [
                    `Priced balance under $${VALUE_THRESHOLD_USD}`,
                    "Burn: the exact balance is burned, then the account is closed. You confirm every burn by name.",
                    "No, you pick it.",
                  ],
                  [
                    `Worth $${VALUE_THRESHOLD_USD} or more, no price found, NFTs, LP and liquid-staking tokens`,
                    "Marked in the list. You can still pick them one by one to burn and close.",
                    "Never.",
                  ],
                  [
                    "Token-2022 account holding withheld transfer fees",
                    "Those fees belong to the token, not to you. They are moved to the mint first, then the account is closed.",
                    "Same rules as above.",
                  ],
                  ["pump.fun or PumpSwap reward account", "Closed only when nothing is left to claim in it.", "Yes, when it's empty."],
                  [
                    "Frozen, closable by another wallet, confidential balance, unverifiable mint, wrapped SOL with a balance",
                    "Never closed. Frozen accounts are hidden from the list; the others can't be selected.",
                    "Never.",
                  ],
                ]}
              />
            </Section>

            <Section id="checks" wallet={{ label: "Simulation", value: "no errors" }}>
              <p>Right before your wallet opens, SolCleanup checks everything again against the live chain:</p>
              <ol className="space-y-3">
                {[
                  "Each selected account is re-read. Empty ones must still hold zero; tokens you chose to burn must still hold exactly the balance you saw.",
                  "Each transaction is simulated. One that fails is shown with its decoded error and never reaches your wallet.",
                  "The compute limit is taken from that simulation, so you don't pay for space you don't use.",
                ].map((t, i) => (
                  <li key={t} className="flex gap-4">
                    <span className="mt-0.5 font-mono text-14 text-accent-ink tnum">{String.fromCharCode(97 + i)}.</span>
                    <span className="max-w-[64ch]">{t}</span>
                  </li>
                ))}
              </ol>
            </Section>

            <Section id="anatomy" wallet={{ label: "Compute budget", value: "2 instructions" }}>
              <p>
                Selected accounts are grouped into versioned (v0) transactions of at most {MAX_CLOSES_PER_TX} closes, which keeps each
                one under Solana&apos;s 1,232-byte limit. Every transaction contains, in this order:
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
                  ["Token", "burnChecked", "Only for tokens you chose to burn: exactly the scanned balance."],
                  ["Token-2022", "harvestWithheldTokensToMint", "Only if the account holds withheld transfer fees: moves them to the mint."],
                  ["Token", "closeAccount", "Closes the account. Rent → your wallet; the authority is you."],
                  ["pump.fun", "close_user_volume_accumulator", "Your pump.fun reward account, only with nothing left to claim."],
                  ["System", "transfer", `The ${FEE_PERCENT_LABEL} fee: your wallet → the fee wallet.`],
                ]}
              />
              <p>All instructions succeed together, or none of them do.</p>
            </Section>

            <Section id="fees" wallet={{ label: `Transfer ${sol(EX_FEE)} SOL`, value: `→ ${short(FEE_WALLET)}` , mono: true }}>
              <p>
                The service fee is {FEE_PERCENT_LABEL} ({FEE_BPS} basis points) of the rent each transaction returns, rounded down to the
                lamport:
              </p>
              <div className="mt-6 rounded-2xl border border-line bg-raised p-5 font-mono text-14 leading-7 text-hi">
                <p>fee = floor(rent returned × {FEE_BPS} / 10,000)</p>
                <p className="text-meta">
                  example: floor({lam(EX_RENT)} × {FEE_BPS} / 10,000) = {lam(EX_FEE)} lamports = {sol(EX_FEE)} SOL
                </p>
              </div>
              <p>
                It is a transfer inside the same transaction as the closes, so it only settles if they do. It goes to the public service
                fee wallet:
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
                The network fee ({lam(LAMPORTS_PER_SIGNATURE)} lamports per signature plus the priority fee) goes to Solana validators,
                not to SolCleanup.
              </p>
            </Section>

            <Section id="privacy" wallet={{ label: "Your keys", value: "stay in your wallet" }}>
              <p>Your private key and seed phrase are never asked for. This is everything that does leave your browser:</p>
              <Table
                head={["What", "Goes to", "What's in it"]}
                rows={[
                  ["Account reads", "The site's Solana RPC", "Your wallet address, to list your token accounts."],
                  ["Prices and token names", "Jupiter", "Public mint addresses only, never your wallet address."],
                  [
                    "Completed claims",
                    "SolCleanup's stats",
                    "Copied from the fee wallet's public history: the transaction, the wallet, the SOL returned, the fee and the number of accounts. The same data anyone can see on Solscan.",
                  ],
                  [
                    "Page views",
                    "SolCleanup's stats",
                    "The page section and the country and city of your connection. No IP address, no cookie, no wallet. Not counted with Do Not Track or Global Privacy Control on.",
                  ],
                  ["Attack-like requests", "SolCleanup's logs", "SQL injection, scans for hidden files, fake claims: logged with their IP address for 30 days so they can be blocked."],
                ]}
              />
              <p>No analytics on wallet contents and no storage of what you hold.</p>
            </Section>

            <section aria-labelledby="close-title" className="mt-28 border-t border-line pt-12">
              <h2 id="close-title" className="heading text-32 font-medium text-hi">
                Now compare it with your own wallet.
              </h2>
              <p className="mt-4 max-w-[56ch] text-16 leading-7 text-mid">
                Scan any address without connecting, or open the app. Your wallet will show the same lines, with your numbers.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <a href="/check" className="inline-flex h-11 items-center gap-2 rounded-xl bg-hi px-5 text-14 font-medium text-[var(--bg-base)] transition-opacity hover:opacity-90">
                  Check a wallet <ArrowRight size={16} strokeWidth={1.75} aria-hidden />
                </a>
                <a href="/app" className="inline-flex h-11 items-center rounded-xl border border-line-hover px-5 text-14 font-medium text-hi transition-colors hover:bg-overlay">
                  Open the app
                </a>
              </div>
            </section>
          </main>
        </div>

        {/* ---- Right: the sheet, beside the reading column all the way down ---- */}
        <aside aria-label="Example wallet approval" className="hidden lg:block">
          <div ref={sheet} className="sticky top-28">
            <Sheet active={active} count={landed} arrivals={landed} flash={done && active === null ? ["close", "fee"] : landed > 0 && !done ? ["close"] : []} />
          </div>
        </aside>
      </div>
    </div>
  );
}

function Sheet({
  active,
  count,
  arrivals,
  countUp = true,
  flash,
}: {
  active: SectionId | null;
  count: number;
  arrivals?: number;
  countUp?: boolean;
  flash?: string[];
}) {
  return (
    <ApprovalSheet
      title={`Close ${EX_COUNT} token accounts`}
      balanceLamports={figures(count).net}
      arrivals={arrivals}
      countUp={countUp}
      rows={rowsFor(count)}
      active={active}
      flash={flash}
      footer={
        <a
          href="#privacy"
          className={`flex items-center gap-2.5 rounded-xl px-2 py-2 text-12 transition-colors ${active === "privacy" ? "bg-[rgb(100_149_237/0.08)] text-hi" : "text-meta hover:text-hi"}`}
        >
          <Marker n={6} on={active === "privacy"} />
          Signed in your wallet. Your keys never leave it.
        </a>
      }
    />
  );
}
