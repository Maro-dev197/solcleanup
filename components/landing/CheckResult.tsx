"use client";

/**
 * Result of a read-only wallet check. Leads with the one number that matters
 * (SOL the visitor would receive), then shows how the wallet's accounts split
 * into what gets claimed, optional dust and what stays untouched.
 */
import { motion, useReducedMotion } from "framer-motion";
import { Check, Link2, ShieldCheck } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Results } from "@/lib/discover";
import { incompleteRewards, rewardTotals } from "@/lib/discover/totals";
import { rewardRows } from "@/lib/discover/selection";
import type { CheckSummary } from "@/lib/checkSummary";
import { VALUE_THRESHOLD_USD } from "@/lib/config";
import { formatUsd, plural, shortAddress } from "@/lib/format";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { LinkButton } from "@/components/ui/Button";
import { StrandedSummary } from "@/components/scan/Stranded";
import { sourceInfo } from "@/components/scan/Rewards";
import { ExtraAssets } from "@/components/app/ExtraAssets";
import type { ScanEstimate } from "@/lib/discover/scanEstimate";
import { sol } from "@/lib/discover/transaction";
import { ConnectButton } from "@/components/ui/ConnectButton";

const ease = [0.16, 1, 0.3, 1] as const;

function formatEstimate(value: number) {
  if (value > 0 && value < 0.000000001) return "<0.000000001";
  return value.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: value < 0.0001 ? 9 : 4 });
}

const SEGMENTS = [
  { key: "empty", label: "Ready to claim", short: "To claim", dot: "bg-accent" },
  { key: "dust", label: `Dust under $${VALUE_THRESHOLD_USD}`, short: "Dust", dot: "bg-[rgb(100_149_237/0.4)]" },
  { key: "protected", label: "Kept safe", short: "Safe", dot: "bg-line-hover" },
] as const;

function Tile({ dot, label, short, value, hint, delay, reduce }: { dot: string; label: string; short: string; value: number; hint: ReactNode; delay: number; reduce: boolean }) {
  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, ease, delay }}
      className="min-w-0 rounded-2xl border border-line bg-base px-3 py-3 sm:px-4 sm:py-3.5"
    >
      <p className="flex items-start gap-1.5 text-12 leading-4 text-meta sm:items-center sm:gap-2">
        <span className={`mt-1 size-2 shrink-0 rounded-full sm:mt-0 ${dot}`} aria-hidden />
        <span className="sm:hidden">{short}</span>
        <span className="max-sm:hidden">{label}</span>
      </p>
      <p className="mt-1.5 font-mono text-20 leading-none text-hi tnum">{value.toLocaleString("en-US")}</p>
      <p className="mt-1.5 hidden text-12 text-meta sm:block">{hint}</p>
    </motion.div>
  );
}

export function CheckResult({
  result,
  isOwnWallet,
  estimate,
  rewards,
  copied,
  onCopy,
  onRetry,
}: {
  /** Aggregates only: never token names, mints or balances. */
  result: CheckSummary;
  isOwnWallet: boolean;
  estimate?: ScanEstimate;
  rewards?: Results;
  copied: boolean;
  onCopy: () => void;
  onRetry: () => void;
}) {
  const [assetsOpen, setAssetsOpen] = useState(false);
  const reduce = !!useReducedMotion();
  const t = result.totals;
  const stranded = estimate?.stranded;
  const value = estimate?.solValue ?? t.netLamports / 1e9;
  const positive = value > 0;
  const has = t.closable > 0;
  const { amounts, partial } = rewardTotals(rewards ?? {});
  const paused = Object.values(rewards ?? {}).some((result) => result?.items.some((item) => item.feeUnavailable));
  const canClaim = has || !!stranded?.items.length || rewardRows(rewards ?? {}).length > 0 || !!rewards?.stake?.items.length;
  const counts = { empty: t.empty, dust: t.dust, protected: t.protected };
  const total = Math.max(1, t.empty + t.dust + t.protected);

  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.5, ease }}
      className="relative overflow-hidden rounded-3xl border border-line bg-raised shadow-[0_32px_64px_-32px_rgb(var(--shadow-ink)/0.35)]"
    >
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-32 size-80 rounded-full bg-[radial-gradient(circle,rgb(100_149_237/0.2),transparent_65%)]" />

      <div className="relative p-6 sm:p-8">
        {/* Wallet */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span aria-hidden className="size-7 shrink-0 rounded-full bg-[conic-gradient(from_200deg,#8fb1f4,#4a78d6,#b9cdf7,#8fb1f4)]" />
            <span className="truncate font-mono text-14 text-hi">{shortAddress(result.owner, 6)}</span>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-base px-2.5 py-1 text-12 text-mid">
            <ShieldCheck size={13} strokeWidth={1.75} aria-hidden />
            Read-only
          </span>
        </div>

        <div className="mt-8 flex flex-wrap items-center gap-2 text-14 text-mid">
          <p>{estimate ? "Estimated total" : "Estimated rent refund"}</p>
          {estimate?.partial && <span className="rounded-full border border-line bg-base px-2 py-0.5 text-12 text-warn">Partial estimate</span>}
        </div>
        <p className={`mt-2 flex flex-wrap items-baseline gap-2 font-mono text-32 leading-none tracking-tight sm:text-48 ${positive ? "text-accent-ink" : "text-meta"}`}>
          <AnimatedNumber value={value} format={formatEstimate} duration={0.85} className="min-w-0 [overflow-wrap:anywhere]" />
          <span className={`text-20 ${positive ? "text-accent-dim" : "text-meta"}`}>SOL</span>
        </p>
        <p className="mt-3 text-14 text-meta tnum">
          {estimate?.usdValue != null && <span className="text-mid">≈ {formatUsd(estimate.usdValue)} · </span>}
          {estimate?.tokenEquivalent ? "SOL equivalent · Rewards stay in their original tokens" : "Before network fees"}
        </p>
        {estimate?.tokenEquivalent && <p className="mt-1 text-12 text-meta">Before network fees and any new account deposits.</p>}
        {!!estimate?.excluded.length && (
          <p className="mt-2 text-12 text-warn [overflow-wrap:anywhere]">
            Excluded from the total because prices are unavailable · {estimate.excluded.join(" · ")}
          </p>
        )}
        {estimate && !canClaim && !estimate.partial && <p className="mt-2 text-14 text-mid">No refundable token rent, rewards or stranded SOL found.</p>}

        {t.accounts > 0 && (
          <>
            {/* Composition bar */}
            <div className="mt-8 flex h-2 w-full gap-1 overflow-hidden rounded-full" role="img" aria-label={`${t.empty} ready to claim, ${t.dust} dust, ${t.protected} kept safe`}>
              {SEGMENTS.map((s, i) =>
                counts[s.key] > 0 ? (
                  <motion.span
                    key={s.key}
                    className={`h-full origin-left rounded-full ${s.dot}`}
                    style={{ flexGrow: counts[s.key], flexBasis: 0, minWidth: 6 }}
                    initial={reduce ? false : { scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ duration: 0.7, ease, delay: 0.25 + i * 0.12 }}
                  />
                ) : null,
              )}
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2">
              <Tile reduce={reduce} delay={0.3} dot={SEGMENTS[0].dot} label={SEGMENTS[0].label} short={SEGMENTS[0].short} value={t.empty} hint="Closed for you" />
              <Tile reduce={reduce} delay={0.38} dot={SEGMENTS[1].dot} label={SEGMENTS[1].label} short={SEGMENTS[1].short} value={t.dust} hint="Optional, your pick" />
              <Tile reduce={reduce} delay={0.46} dot={SEGMENTS[2].dot} label={SEGMENTS[2].label} short={SEGMENTS[2].short} value={t.protected} hint={`${Math.round((t.protected / total) * 100)}% never touched`} />
            </div>
          </>
        )}
        {has && (
          <div className="mt-5 flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-4">
            <p className="text-14 text-mid">Rent after fees · {plural(t.closable, "empty account")}</p>
            <span className="font-mono text-16 font-medium text-accent-ink">{sol(t.netLamports)}</span>
          </div>
        )}
        {rewards && (
          <div className="mt-5 border-t border-line pt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-14 text-mid">Unclaimed rewards{amounts.length > 0 && " before fees"}</p>
              <div className="min-w-0 text-right font-mono text-16 font-medium text-accent-ink [overflow-wrap:anywhere]">
                {amounts.length ? amounts.map((amount) => <p key={amount}>{amount}</p>) :
                  <span className="font-sans text-14 text-mid">{partial ? "Partial check" : "None found"}</span>}
              </div>
            </div>
            {partial && <div className="mt-2 space-y-1 text-12 text-warn">
              {incompleteRewards(rewards).map(source => <p key={source}>
                {sourceInfo(source).title} · {rewards[source]?.warning || "Couldn’t verify this source."}
              </p>)}
              {paused && <p>Claims with unavailable SolCleanup receiving accounts are paused and excluded from the total.</p>}
              <button type="button" onClick={onRetry} className="py-2 font-medium text-accent-ink hover:underline">Retry scan</button>
            </div>}
          </div>
        )}
        {estimate && estimate.stakeLamports > 0n && (
          <div className="mt-4 flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-4">
            <p className="text-14 text-mid">Inactive stake · includes principal</p>
            <span className="font-mono text-16 font-medium text-accent-ink">{sol(estimate.stakeLamports)}</span>
          </div>
        )}
        {stranded && <StrandedSummary data={stranded} />}
        {estimate && <ExtraAssets key={result.owner} owner={result.owner} readOnly
          open={assetsOpen} toggle={() => setAssetsOpen(open => !open)} />}
      </div>

      {/* Actions */}
      <div className="relative flex flex-col-reverse gap-3 border-t border-line bg-base/60 px-6 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <button type="button" onClick={onCopy} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg text-14 text-mid transition-colors hover:text-hi">
          {copied ? <Check size={16} strokeWidth={1.75} aria-hidden /> : <Link2 size={16} strokeWidth={1.5} aria-hidden />}
          {copied ? "Link copied" : "Copy share link"}
        </button>
        {canClaim &&
          (isOwnWallet ? (
            <LinkButton href="/app" variant="primary">
              Claim in App
            </LinkButton>
          ) : (
            <ConnectButton variant="primary" label="Connect to claim" />
          ))}
      </div>
    </motion.div>
  );
}
