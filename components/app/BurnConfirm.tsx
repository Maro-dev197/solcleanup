"use client";

/**
 * Shown only when the selection includes dust: the one question that matters
 * before the wallet opens — "burn these tokens?". Plain closes skip it.
 */
import styles from "./BurnConfirm.module.css";
import { ArrowRight, Flame } from "lucide-react";
import type { ReactNode } from "react";
import type { ScannedAccount } from "@/lib/scan";
import { formatAmount, formatSol, formatBalanceUsd, formatUsd, plural, shortAddress } from "@/lib/format";
import { TokenLogo } from "@/components/ui/TokenLogo";

export function BurnConfirm({ accounts, summary, onConfirm, onCancel }: {
  accounts: ScannedAccount[]; summary: ReactNode; onConfirm: () => void; onCancel: () => void;
}) {
  const burns = accounts.filter((a) => a.burn);
  const burnedUsd = burns.reduce((s, a) => s + (a.valueUsd ?? 0), 0);
  // Protected picks first: they are the ones worth a second look.
  const ordered = [...burns].sort((a, b) => Number(b.status === "protected") - Number(a.status === "protected"));
  const protectedCount = burns.filter((a) => a.status === "protected").length;
  const unpriced = burns.some((a) => a.valueUsd === null && a.kind === "token");
  const cnfts = burns.filter((a) => a.kind === "cnft").length;

  return (
    <div className="relative flex max-h-[92dvh] flex-col overflow-hidden rounded-t-3xl border border-line bg-raised shadow-[0_40px_80px_-24px_rgb(var(--shadow-ink)/0.45),0_0_0_1px_rgb(227_112_43/0.06)] sm:rounded-3xl">
      {/* Warm glow behind the icon */}
      <div aria-hidden className="pointer-events-none absolute -top-24 left-1/2 size-72 -translate-x-1/2 rounded-full bg-[radial-gradient(circle,rgb(240_140_60/0.28),transparent_65%)]" />

      <div className="relative min-h-0 overflow-y-auto overscroll-contain" tabIndex={0} role="region" aria-label="Tokens to burn">
        <div className="relative px-5 pb-4 pt-6 text-center sm:px-6 [@media(max-height:720px)]:py-3">
          <div className={styles.mark} aria-hidden>
            <svg className={styles.orbits} viewBox="0 0 240 96" fill="none" stroke="currentColor">
              {[-12, 12].map((angle, i) => (
                <g key={angle} transform={`rotate(${angle} 120 48)`}>
                  <ellipse cx="120" cy="48" rx="94" ry="18" opacity=".23" />
                  <ellipse cx="120" cy="48" rx="94" ry="18" pathLength="100" strokeLinecap="round"
                    className={styles.trail} style={{ animationDelay: 160 + 220 * i + "ms" }} />
                  <circle cx={i ? 26 : 214} cy="48" r="2.5" fill="currentColor" stroke="none" />
                </g>
              ))}
            </svg>
            <span className={styles.tile}><Flame size={27} strokeWidth={1.9} /></span>
          </div>

          <p className="heading mt-4 [@media(max-height:720px)]:mt-2 text-20 font-medium text-hi">
            Burn {plural(burns.length, burns.some((a) => a.kind !== "token") ? "item" : "token")}?
          </p>
          <p className="mx-auto mt-1 max-w-[350px] text-14 text-mid">
            Burning is permanent. {cnfts !== burns.length && <span className="[@media(max-height:600px)]:hidden">You get the rent back.</span>}
            {(!unpriced || burnedUsd > 0) && <> Estimated value {burns.length === 1 ? formatBalanceUsd(burnedUsd) : formatUsd(burnedUsd)}{unpriced ? ", excluding unpriced tokens" : ""}.</>}
          </p>
          {cnfts > 0 && (
            <p className="mx-auto mt-3 max-w-[360px] text-12 text-meta">
              {plural(cnfts, "compressed NFT")} hold no rent, so burning {cnfts === 1 ? "it" : "them"} returns no SOL and costs only the network fee.
            </p>
          )}
          {protectedCount > 0 && (
            <p className="mx-auto mt-3 max-w-[360px] rounded-xl border border-[rgb(185_58_38/0.3)] bg-[rgb(185_58_38/0.08)] px-3 py-2 text-12 text-danger">
              {plural(protectedCount, "protected token")} · {unpriced ? "Unpriced tokens may still have value." : "Check their value before burning."}
            </p>
          )}
        </div>

        <ul className="relative mx-4 divide-y divide-line rounded-2xl border border-line bg-base sm:mx-6">
          {ordered.map((a, i) => {
            const label = a.symbol || a.name || shortAddress(a.mint);
            return (
              <li
                key={a.address}
                className={`${styles.row} flex items-center gap-3 px-4 py-2.5 [@media(max-height:600px)]:py-1.5`}
                style={{ animationDelay: 50 * Math.min(i, 5) + "ms" }}
              >
                <TokenLogo src={a.logo} label={label} size={28} />
                <div className="min-w-0 flex-1 text-left">
                  <p className="truncate text-14 text-hi">{label}</p>
                  <p className="truncate font-mono text-12 text-meta tnum">
                    {formatAmount(a.uiAmount)}
                    {a.status === "protected" && a.reasons[0] && (a.valueUsd !== null || a.reasons[0] !== "No price found") && <span className="font-sans text-danger"> · {a.reasons[0]}</span>}
                  </p>
                </div>
                <span className={`font-mono text-12 tnum ${a.status === "protected" ? "text-danger" : "text-warn"}`}>
                  {a.kind === "nft" ? `+${formatSol(a.lamports, 4)} SOL` : a.kind === "cnft" ? "cNFT" : a.valueUsd === null ? "No price found" : formatBalanceUsd(a.valueUsd)}
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="relative mx-4 mt-2 max-h-[55dvh] shrink-0 overflow-y-auto text-center text-12 text-meta sm:mx-6">{summary}</div>

      <div className="relative mt-4 flex shrink-0 gap-2 border-t border-line bg-overlay/40 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 [@media(max-height:720px)]:mt-3 [@media(max-height:720px)]:py-3">
        <button
          type="button"
          onClick={onCancel}
          className="lift inline-flex h-12 flex-1 items-center justify-center rounded-xl border border-line bg-raised text-14 font-medium text-hi"
        >
          Keep my tokens
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="group inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-[linear-gradient(160deg,#e07a36,#b9501a)] text-14 font-medium text-white shadow-[0_10px_24px_-10px_rgb(227_112_43/0.8),inset_0_1px_0_rgb(255_255_255/0.3)] transition-[filter,transform] hover:brightness-105 active:translate-y-px"
        >
          Burn and claim
          <ArrowRight size={16} strokeWidth={2} className="hidden min-[370px]:block transition-transform group-hover:translate-x-0.5" aria-hidden />
        </button>
      </div>
    </div>
  );
}
