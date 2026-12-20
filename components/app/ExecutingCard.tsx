"use client";

/**
 * The "in flight" card: preparing → waiting for the wallet → sending.
 * A wallet mark sits at the centre: a spinning arc while preparing, calm
 * pulses while it waits for approval, and coins flowing in while the
 * transactions land. A three-step tracker says where things stand.
 */
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, type ReactNode } from "react";
import { Check, ExternalLink, Loader2, Wallet, X } from "lucide-react";
import type { ExecutionProgress, Plan } from "@/lib/close";
import { formatSol, plural, shortAddress } from "@/lib/format";
import { FEE_PERCENT_LABEL, solscanTx } from "@/lib/config";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";

const ease = [0.16, 1, 0.3, 1] as const;
const STEPS = ["Prepare", "Approve", "Confirm"] as const;

function stepIndex(phase: ExecutionProgress["phase"]): number {
  return phase === "preparing" ? 0 : phase === "signing" ? 1 : 2;
}

/** Wallet mark with a phase-specific animation around it. */
function WalletMark({ phase, reduce }: { phase: ExecutionProgress["phase"]; reduce: boolean }) {
  return (
    <div className="relative mx-auto flex size-28 items-center justify-center [@media(max-height:740px)]:h-20 [@media(max-height:740px)]:scale-75 [@media(max-height:540px)]:hidden">
      {!reduce && phase === "preparing" && (
        <motion.span
          aria-hidden
          className="absolute inset-1 rounded-full border-2 border-transparent border-t-accent border-r-[rgb(100_149_237/0.35)]"
          animate={{ rotate: 360 }}
          transition={{ duration: 1.1, repeat: Infinity, ease: "linear" }}
        />
      )}
      {!reduce &&
        phase === "signing" &&
        [0, 1].map((i) => (
          <motion.span
            key={i}
            aria-hidden
            className="absolute inset-3 rounded-full border-2 border-accent"
            initial={{ scale: 0.85, opacity: 0.55 }}
            animate={{ scale: 1.45, opacity: 0 }}
            transition={{ duration: 2, repeat: Infinity, ease: "easeOut", delay: i * 1 }}
          />
        ))}
      {!reduce &&
        phase === "sending" &&
        Array.from({ length: 6 }, (_, i) => {
          const a = (i / 6) * Math.PI * 2;
          return (
            <motion.span
              key={i}
              aria-hidden
              className="absolute size-2.5 rounded-full bg-accent shadow-[0_0_10px_rgb(100_149_237/0.7)]"
              initial={{ x: Math.cos(a) * 64, y: Math.sin(a) * 64, opacity: 0, scale: 1 }}
              animate={{ x: 0, y: 0, opacity: [0, 1, 0], scale: [1, 1, 0.4] }}
              transition={{ duration: 1.2, repeat: Infinity, ease: "easeIn", delay: i * 0.2 }}
            />
          );
        })}
      <motion.div
        className="relative flex size-20 items-center justify-center rounded-[22px] bg-[linear-gradient(160deg,#8fb1f4,#4a78d6)] text-white shadow-[0_18px_40px_-12px_rgb(47_94_196/0.7),inset_0_1px_0_rgb(255_255_255/0.35)]"
        animate={reduce || phase !== "signing" ? { y: 0 } : { y: [0, -4, 0] }}
        transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
      >
        <Wallet size={34} strokeWidth={1.75} aria-hidden />
      </motion.div>
    </div>
  );
}

export function ExecutingCard({ progress: p, plan }: { progress: ExecutionProgress; plan: Plan }) {
  const t = plan.totals;
  const sent = p.outcomes.length > 0;
  return (
    <WalletProgressCard progress={p}
      rentFeeLamports={plan.ready.some((batch) => batch.accounts.some((a) => a.burn)) ? t.feeLamports : 0}
      label={sent ? "Claimed so far" : "You'll receive"}
      lamports={sent ? p.recoveredLamports : t.netLamports}
      caption={sent ? `${p.closedAccounts} of ${t.accounts} accounts closed` : `from ${plural(t.accounts, "account")}`} />
  );
}

type WalletProgress = Pick<ExecutionProgress, "phase" | "batchIndex" | "batchCount" | "grouped"> & {
  outcomes: { ok: boolean; signature: string | null }[];
  pendingSignature?: string;
};

const formatReturn = (value: number) => formatSol(value, value !== 0 && Math.abs(value) < 1_000_000 ? 9 : 4);

export function WalletProgressCard({ progress: p, label, lamports, caption, demoControls, rentFeeLamports = 0 }: {
  progress: WalletProgress; label: string; lamports: number; caption: string; demoControls?: ReactNode; rentFeeLamports?: number;
}) {
  const reduce = !!useReducedMotion();
  const step = stepIndex(p.phase);
  const multi = p.batchCount > 1;
  const groupRequest = multi && p.grouped && p.phase === "signing";
  const current = Math.min(Math.max(p.batchIndex, 1), Math.max(p.batchCount, 1));
  // Follow the active approval inside the list without moving the dialog or its buttons.
  const transactions = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = transactions.current;
    const row = list?.children[current - 1] as HTMLElement | undefined;
    if (!list || !row) return;
    list.scrollTo({ top: row.offsetTop - (list.clientHeight - row.offsetHeight) / 2, behavior: reduce ? "instant" : "smooth" });
  }, [current, p.phase, reduce]);
  const title = groupRequest
    ? (demoControls ? "Approve the demo claim" : "Review all in your wallet")
    : p.phase === "preparing"
      ? "Getting things ready"
      : p.phase === "signing"
        ? multi
          ? `Approve ${current} of ${p.batchCount} in your wallet`
          : "Approve in your wallet"
        : "Claiming your SOL";
  const sub = groupRequest
    ? `Review all ${p.batchCount} transactions in one request. Each confirms separately.`
    : p.phase === "preparing"
      ? "Re-checking your accounts and building the transaction"
      : p.phase === "signing"
        ? multi
          ? "Your wallet asks for one transaction at a time. Check its window and approve. Nothing is sent until you do."
          : "Check your wallet window and approve. Nothing is sent until you do."
        : multi
          ? `Transaction ${current} of ${p.batchCount} landing on Solana`
          : "Landing on Solana";

  return (
    <div className="relative flex max-h-[92dvh] flex-col overflow-hidden rounded-t-3xl border border-line bg-raised px-6 pb-6 pt-10 [@media(max-height:740px)]:py-4 text-center shadow-[0_40px_80px_-24px_rgb(var(--shadow-ink)/0.5)] sm:rounded-3xl sm:px-8">
      <div aria-hidden className="pointer-events-none absolute -top-32 left-1/2 size-96 -translate-x-1/2 rounded-full bg-[radial-gradient(circle,rgb(100_149_237/0.22),transparent_62%)]" />

      <div className="relative flex min-h-0 flex-col overflow-y-auto [@media(max-height:740px)]:[&>*.mt-6]:mt-3" aria-live="polite">
        <WalletMark phase={p.phase} reduce={reduce} />

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={p.phase}
            initial={reduce ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: reduce ? 0 : 0.3, ease }}
          >
            <p className="heading mt-6 [@media(max-height:740px)]:mt-2 text-20 font-medium text-hi">{demoControls && p.phase === "signing" ? "Approve the demo claim" : title}</p>
            <p className="mx-auto mt-2 max-w-[320px] text-14 text-mid">{demoControls ? "Simulation only. No wallet signature or transfer." : sub}</p>
          </motion.div>
        </AnimatePresence>

        {/* Amount */}
        <div className="mx-auto mt-6 w-fit shrink-0 max-w-full rounded-2xl border border-[rgb(100_149_237/0.3)] bg-[rgb(100_149_237/0.07)] px-5 py-3">
          <p className="text-12 text-meta">{label}</p>
          <p className="mt-1 break-words font-mono text-32 leading-none text-accent-ink">
            {lamports > 0 && "+"}<AnimatedNumber value={lamports} format={formatReturn} />
            <span className="ml-1.5 text-14 text-accent-dim">SOL</span>
          </p>
          <p className="mt-1 text-12 text-meta tnum">
            {caption}
            {p.phase === "signing" && rentFeeLamports > 0 && (
              <span className="block">SolCleanup · {formatSol(rentFeeLamports, 9)} SOL ({FEE_PERCENT_LABEL} of rent)</span>
            )}
          </p>
        </div>

        {/* Step tracker */}
        <ol className="mx-auto mt-6 flex w-full max-w-[320px] items-center" aria-label="Progress">
          {STEPS.map((label, i) => {
            const done = i < step;
            const active = i === step;
            return (
              <li key={label} className="flex flex-1 items-center last:flex-none">
                <div className="flex flex-col items-center gap-1.5">
                  <span
                    className={`flex size-7 items-center justify-center rounded-full border text-12 transition-colors duration-300 ${
                      done ? "border-accent bg-accent text-[var(--on-accent)]" : active ? "border-accent text-accent-ink" : "border-line text-meta"
                    }`}
                    aria-current={active ? "step" : undefined}
                  >
                    {done ? <Check size={14} strokeWidth={2.5} aria-hidden /> : active ? <Loader2 size={14} strokeWidth={2.25} className="animate-spin motion-reduce:animate-none" aria-hidden /> : i + 1}
                  </span>
                  <span className={`text-12 ${active || done ? "text-hi" : "text-meta"}`}>{label}</span>
                </div>
                {i < STEPS.length - 1 && (
                  <span className="relative mx-2 mb-5 h-0.5 flex-1 overflow-hidden rounded-full bg-overlay">
                    <motion.span
                      className="absolute inset-0 origin-left rounded-full bg-accent"
                      initial={false}
                      animate={{ scaleX: done ? 1 : 0 }}
                      transition={{ duration: reduce ? 0 : 0.5, ease }}
                    />
                  </span>
                )}
              </li>
            );
          })}
        </ol>

        {/* Live transactions */}
        {p.batchCount > 0 && (multi || p.phase !== "preparing") && (
          <ul ref={transactions} aria-label="Approval progress" className="relative mx-auto mt-6 max-h-36 min-h-12 w-full max-w-[360px] divide-y divide-line overflow-y-auto overscroll-contain rounded-2xl border border-line bg-base text-left text-14">
            {Array.from({ length: p.batchCount }, (_, i) => {
              // Transactions run in order, so outcome i belongs to transaction i.
              const o = p.outcomes[i];
              const isCurrent = !o && !groupRequest && i + 1 === current;
              const waiting = isCurrent && p.phase === "signing";
              const signature = o?.signature ?? (isCurrent ? p.pendingSignature : undefined);
              return (
                <motion.li
                  key={i}
                  aria-current={isCurrent ? "step" : undefined}
                  initial={reduce ? false : { opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.35, ease, delay: Math.min(i, 3) * 0.05 }}
                  className="flex items-center gap-3 px-4 py-2.5"
                >
                  <span className={`flex size-6 items-center justify-center rounded-full ${o ? (o.ok ? "bg-[rgb(100_149_237/0.15)] text-accent-ink" : "bg-overlay text-danger") : "text-meta"}`}>
                    {o ? (
                      o.ok ? <Check size={14} strokeWidth={2.25} aria-hidden /> : <X size={14} strokeWidth={2.25} aria-hidden />
                    ) : waiting ? (
                      <Wallet size={14} strokeWidth={2} className="text-accent-ink" aria-hidden />
                    ) : isCurrent ? (
                      <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden />
                    ) : (
                      <span className="size-1.5 rounded-full bg-line-hover" aria-hidden />
                    )}
                  </span>
                  <span className={isCurrent || o ? "text-mid" : "text-meta"}>Transaction {i + 1}</span>
                  {groupRequest && <span className="ml-auto text-12 text-accent-ink">Included</span>}
                  {waiting && <span className="ml-auto text-12 text-accent-ink">Waiting for you</span>}
                  {signature && (
                    <a href={solscanTx(signature)} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-1 font-mono text-12 text-meta hover:text-hi">
                      {shortAddress(signature, 4)}
                      <ExternalLink size={12} strokeWidth={1.5} aria-hidden />
                    </a>
                  )}
                </motion.li>
              );
            })}
          </ul>
        )}

      </div>
      {p.phase === "signing" && (demoControls ?? (
        <p className="mx-auto mt-6 max-w-[320px] text-12 text-meta">Approve within about a minute, or your wallet will expire the request and you&apos;ll need to slide again.</p>
      ))}
    </div>
  );
}
