"use client";

/**
 * How it works as one example wallet, cleaned in front of the reader. A single
 * ledger sits beside the steps and changes with them: the scan lists every
 * account and what happens to it, the review drops what's kept and prints the
 * receipt, and signing folds the picked accounts into one transaction.
 *
 * Every figure is an example, labelled as one, computed from lib/config.
 */
import { AnimatePresence, LayoutGroup, motion, useInView, useReducedMotion, useScroll, useSpring } from "framer-motion";
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FEE_BPS, FEE_PERCENT_LABEL, LAMPORTS_PER_SIGNATURE } from "@/lib/config";
import { HOW_STEPS } from "@/lib/content/howItWorks";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { Marker } from "@/components/docs/ApprovalSheet";

const ease = [0.16, 1, 0.3, 1] as const;

/* ---------- the example wallet ---------- */

type Kind = "empty" | "burn" | "kept";
type Account = { id: string; name: string; program: "SPL" | "2022"; kind: Kind; note: string; rent: number };

const SPL_RENT = 2_039_280; // what older SPL token accounts hold
const T22_RENT = 2_074_080; // what older Token-2022 accounts hold

const ACCOUNTS: Account[] = [
  { id: "a", name: "$ROCKET", program: "SPL", kind: "empty", note: "0 tokens", rent: SPL_RENT },
  { id: "b", name: "$HAMSTER", program: "SPL", kind: "empty", note: "0 tokens", rent: SPL_RENT },
  { id: "c", name: "$CHEF", program: "2022", kind: "empty", note: "0 tokens", rent: T22_RENT },
  { id: "d", name: "$WAGMI", program: "SPL", kind: "empty", note: "0 tokens", rent: SPL_RENT },
  { id: "e", name: "$GLOOP", program: "SPL", kind: "burn", note: "$0.12 left", rent: SPL_RENT },
  { id: "f", name: "Pixel #0412", program: "SPL", kind: "kept", note: "NFT", rent: SPL_RENT },
  { id: "g", name: "USDC", program: "SPL", kind: "kept", note: "$41.20", rent: SPL_RENT },
];

const PICKED = ACCOUNTS.filter((a) => a.kind !== "kept");
const KEPT = ACCOUNTS.filter((a) => a.kind === "kept");
const RENT = PICKED.reduce((n, a) => n + a.rent, 0);
const FEE = Math.floor((RENT * FEE_BPS) / 10_000);
const NETWORK = LAMPORTS_PER_SIGNATURE + 6_000; // one signature plus an example priority fee
const NET = RENT - FEE - NETWORK;

const sol = (lamports: number, digits = 5) => (lamports / 1e9).toFixed(digits);

/* ---------- ledger pieces ---------- */

function Tick({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={`flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors duration-300 ${
        on ? "border-hi bg-hi text-[var(--bg-base)]" : "border-line-hover"
      }`}
    >
      {on && <Check size={11} strokeWidth={2.5} />}
    </span>
  );
}

function Status({ a, step }: { a: Account; step: number }) {
  if (a.kind === "empty")
    return (
      <span className="text-hi">
        Empty
        {step >= 1 && <span className="text-meta"> · still empty</span>}
      </span>
    );
  if (a.kind === "burn")
    return (
      <span className="text-warn">
        Burn · {a.note}
        {step >= 1 && <span className="text-meta"> · you picked it</span>}
      </span>
    );
  return <span className="text-meta">Never picked · {a.note}</span>;
}

function Leader({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <p className={`flex items-baseline text-14 ${strong ? "text-hi" : "text-mid"}`}>
      <span>{label}</span>
      <span className="leader" aria-hidden />
      <span className="font-mono text-12 tnum">{value}</span>
    </p>
  );
}

/**
 * The ledger for one step. `scope` namespaces the shared-layout ids so the
 * desktop ledger and the inline phone copies don't animate into each other.
 */
function Ledger({ step, scope }: { step: number; scope: string }) {
  const reduce = useReducedMotion();
  const t = reduce ? { duration: 0 } : { duration: 0.6, ease };
  const signed = step >= 2;

  return (
    <LayoutGroup id={scope}>
      <motion.figure
        layout
        transition={t}
        aria-label={`Example wallet, step ${step + 1}: ${HOW_STEPS[step]?.title}`}
        className="relative rounded-[28px] border border-line-hover bg-raised p-5 shadow-[0_40px_80px_-40px_rgb(var(--shadow-ink)/0.38),0_2px_6px_-2px_rgb(var(--shadow-ink)/0.08)] sm:p-6"
      >
        <span className="absolute -top-3 right-6 rounded-full bg-hi px-3 py-1 text-12 font-medium text-[var(--bg-base)]">Example</span>

        <motion.figcaption layout="position" transition={t} className="flex items-baseline justify-between gap-4">
          <span className="text-16 font-medium text-hi">
            {step === 0 ? "Scan" : step === 1 ? "Review" : "Signed"}
          </span>
          <span className="text-12 text-meta">
            {step === 0
              ? `${ACCOUNTS.length} accounts found`
              : step === 1
                ? `${PICKED.length} picked · ${KEPT.length} kept`
                : "1 transaction · 1 approval"}
          </span>
        </motion.figcaption>

        {/* Accounts: every one while scanning, the picked ones while reviewing. */}
        {!signed && (
          <ul className="relative mt-4">
            {step === 0 && !reduce && (
              <motion.span
                key={`sweep-${scope}`}
                aria-hidden
                className="pointer-events-none absolute inset-x-0 top-0 z-10 h-px bg-accent"
                initial={{ top: "0%", opacity: 0 }}
                animate={{ top: ["0%", "100%"], opacity: [0, 1, 1, 0] }}
                transition={{ duration: 1.3, ease: "easeInOut", times: [0, 1], opacity: { times: [0, 0.1, 0.85, 1], duration: 1.3 } }}
              />
            )}
            <AnimatePresence initial={false}>
              {ACCOUNTS.filter((a) => step === 0 || a.kind !== "kept").map((a, i) => (
                <motion.li
                  key={a.id}
                  layoutId={`acct-${a.id}`}
                  initial={reduce ? false : { opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, height: 0, transition: { duration: reduce ? 0 : 0.35, ease } }}
                  transition={reduce ? { duration: 0 } : { duration: 0.5, ease, delay: step === 0 ? i * 0.06 : 0 }}
                  className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 overflow-hidden border-b border-dashed border-line py-2.5 text-14"
                >
                  <Tick on={a.kind === "empty" || (a.kind === "burn" && step >= 1)} />
                  <span className="min-w-0">
                    <span className="mr-2 text-hi">{a.name}</span>
                    <span className="text-12 text-meta">{a.program === "2022" ? "Token-2022" : "SPL"}</span>
                    <span className="block truncate text-12">
                      <Status a={a} step={step} />
                    </span>
                  </span>
                  <span className={`font-mono text-12 tnum ${a.kind === "kept" ? "text-low" : "text-mid"}`}>{sol(a.rent)}</span>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}

        {step === 1 && (
          <motion.p
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.4, delay: reduce ? 0 : 0.3 }}
            className="mt-3 text-12 text-meta"
          >
            Kept in your wallet, never picked: {KEPT.map((k) => `${k.name} (${k.note})`).join(", ")}.
          </motion.p>
        )}

        {/* Signing: the picked accounts fold into one transaction. */}
        {signed && (
          <motion.div layout transition={t} className="mt-4 border-t border-dashed border-line pt-4">
            <p className="flex items-center justify-between text-12 text-meta">
              <span>Transaction 1 of 1</span>
              <span className="inline-flex items-center gap-1.5 text-hi">
                <Check size={12} strokeWidth={2.5} aria-hidden /> Confirmed
              </span>
            </p>
            <ol className="mt-3 space-y-2 text-14 text-mid">
              <li className="flex justify-between gap-3">
                <span>Compute budget</span>
                <span className="text-12 text-meta">limit and price</span>
              </li>
              <li className="flex justify-between gap-3">
                <span>Burn</span>
                <span className="text-12 text-meta">$GLOOP, the one you picked</span>
              </li>
              <li>
                <span className="flex justify-between gap-3 text-hi">
                  <span>Close account × {PICKED.length}</span>
                  <span className="text-12 text-meta">rent → your wallet</span>
                </span>
                <span className="mt-2 flex flex-wrap gap-1.5">
                  {PICKED.map((a) => (
                    <motion.span
                      key={a.id}
                      layoutId={`acct-${a.id}`}
                      transition={t}
                      className="rounded-md border border-line bg-overlay px-2 py-0.5 text-12 text-mid"
                    >
                      {a.name}
                    </motion.span>
                  ))}
                </span>
              </li>
              <li className="flex justify-between gap-3">
                <span>Transfer {FEE_PERCENT_LABEL} fee</span>
                <span className="font-mono text-12 text-meta tnum">{sol(FEE)} SOL</span>
              </li>
            </ol>
          </motion.div>
        )}

        {/* The receipt: printed at review, settled at signing. */}
        {step >= 1 && (
          <motion.div layout="position" transition={t} className="mt-5 space-y-2">
            {!signed && (
              <>
                <Leader label={`Rent returned, ${PICKED.length} accounts`} value={`+${sol(RENT, 6)}`} />
                <Leader label={`Service fee, ${FEE_PERCENT_LABEL}`} value={`−${sol(FEE, 6)}`} />
                <Leader label="Network fee, estimated" value={`−${sol(NETWORK, 6)}`} />
                <p className="text-12 text-meta">Simulated against the live chain: passes.</p>
              </>
            )}
            <motion.div layoutId="net" transition={t} className="flex items-baseline justify-between gap-3 border-t border-hi pt-3">
              <span className="whitespace-nowrap text-14 font-medium text-hi">{signed ? "Landed in your wallet" : "You get"}</span>
              <span className="font-mono text-20 font-medium leading-none text-accent-ink tnum sm:text-32 sm:tracking-[-0.02em]">
                <AnimatedNumber value={NET} format={(n) => `+${sol(n)}`} duration={1.1} />
                <span className="ml-1 text-14 text-meta">SOL</span>
              </span>
            </motion.div>
          </motion.div>
        )}
      </motion.figure>
    </LayoutGroup>
  );
}

/* ---------- page ---------- */

const STEP_IDS = ["scan", "review", "sign"] as const;

function Step({ index, active, onActive }: { index: number; active: boolean; onActive: (i: number) => void }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { margin: "-45% 0px -45% 0px" });
  useEffect(() => {
    if (inView) onActive(index);
  }, [inView, index, onActive]);
  const s = HOW_STEPS[index]!;
  return (
    <section
      ref={ref}
      id={STEP_IDS[index]}
      aria-labelledby={`${STEP_IDS[index]}-title`}
      className={`scroll-mt-28 pt-20 lg:flex lg:flex-col lg:justify-center ${index === HOW_STEPS.length - 1 ? "lg:min-h-[70vh]" : "lg:min-h-[88vh]"} lg:pt-0`}
    >
      <h2 id={`${STEP_IDS[index]}-title`} className="heading flex items-center gap-4 text-32 font-medium text-hi lg:text-48">
        <span className="relative flex rounded-full bg-base">
          <Marker n={index + 1} on={active} tone="ink" className="size-7! text-12!" />
        </span>
        {s.title}
      </h2>
      {/* Phones and tablets: this step's ledger comes first, under its title. */}
      <div className="mt-8 max-w-[480px] lg:hidden">
        <Ledger step={index} scope={`inline-${index}`} />
      </div>
      <p className="mt-8 lg:mt-5 max-w-[60ch] text-16 leading-7 text-mid lg:pl-11">{s.text}</p>
      <ul className="mt-6 space-y-2.5 lg:pl-11">
        {s.details.map((d) => (
          <li key={d} className="flex items-start gap-3 text-14 text-mid">
            <Check size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-meta" aria-hidden />
            {d}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function HowItWorks() {
  const [active, setActive] = useState(0);
  const reduce = useReducedMotion();
  const steps = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: steps, offset: ["start center", "end center"] });
  const progress = useSpring(scrollYProgress, { stiffness: 120, damping: 30, mass: 0.4 });

  return (
    <section id="how" className="mx-auto w-full max-w-[1200px] scroll-mt-24 px-6" aria-labelledby="how-title">
      <div className="grid grid-cols-1 gap-x-20 lg:grid-cols-[minmax(0,1fr)_460px]">
        <div className="min-w-0">
          <header className="lg:flex lg:min-h-[72vh] lg:flex-col lg:justify-center">
            <h1 id="how-title" className="display max-w-[12ch] text-48 font-medium text-hi md:text-72">
              Three steps. One approval.
            </h1>
            <p className="mt-6 max-w-[46ch] text-20 leading-8 text-mid">
              Follow one example wallet from scan to signature. Nothing reaches your wallet until it has passed every check.
            </p>
            <ol aria-label="Steps" className="mt-10 flex flex-wrap gap-x-8 gap-y-3">
              {HOW_STEPS.map((s, i) => (
                <li key={s.title}>
                  <a
                    href={`#${STEP_IDS[i]}`}
                    aria-current={active === i ? "step" : undefined}
                    className={`flex items-center gap-2.5 text-16 transition-colors duration-300 ${active === i ? "text-hi" : "text-meta hover:text-hi"}`}
                  >
                    <Marker n={i + 1} on={active === i} tone="ink" />
                    {s.title}
                  </a>
                </li>
              ))}
            </ol>
          </header>

          <div ref={steps} className="relative">
            {/* The rail: fills as the reader moves through the steps. */}
            <span aria-hidden className="absolute bottom-[18vh] left-[13.5px] top-[30vh] hidden w-px bg-line lg:block">
              <motion.span style={{ scaleY: reduce ? 1 : progress }} className="absolute inset-0 origin-top bg-accent" />
            </span>
            {HOW_STEPS.map((s, i) => (
              <Step key={s.title} index={i} active={active === i} onActive={setActive} />
            ))}
          </div>
        </div>

        {/* The ledger stays beside the steps and follows them. */}
        <aside aria-label="Example wallet" className="hidden lg:block">
          <div className="sticky top-28 pt-[14vh]">
            <Ledger step={active} scope="desk" />
            <p className="mt-4 text-center text-12 text-meta">
              Example figures. Your scan shows your own accounts and amounts.
            </p>
          </div>
        </aside>
      </div>
    </section>
  );
}
