"use client";

/**
 * Account actions and protocol claims share selection and pagination.
 */
import { motion, useReducedMotion } from "framer-motion";
import { ArrowDown, ArrowUp, Coins, ExternalLink, Gem, Snowflake } from "lucide-react";
import { sol } from "@/lib/discover/transaction";
import { bulkEligible, rowKey, rewardUsd, type TableRow, type RewardRow } from "@/lib/discover/selection";
import { sourceInfo } from "@/components/scan/Rewards";

import { formatAmount, formatSol, formatBalanceUsd, formatUsd, shortAddress } from "@/lib/format";
import { VALUE_THRESHOLD_USD, WSOL_MINT, solscanToken, solscanAccount } from "@/lib/config";
import { eligible } from "@/lib/cleanup";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { TokenLogo } from "@/components/ui/TokenLogo";

export type SortKey = "token" | "balance" | "value" | "rent" | "status";
export interface Sort {
  key: SortKey;
  dir: "asc" | "desc";
}

interface Props {
  rows: TableRow[];
  prices: Map<string, number>;
  selected: Set<string>;
  onToggle: (address: string) => void;
  onTogglePage: (select: boolean) => void;
  sort: Sort;
  onSort: (key: SortKey) => void;
  /** Changes on each scan so rows stagger in once per scan. */
  animationKey: string;
  disabled?: boolean;
}

function SortHeader({
  label,
  k,
  sort,
  onSort,
  align = "left",
  className = "",
}: {
  label: string;
  k: SortKey;
  sort: Sort;
  onSort: (k: SortKey) => void;
  align?: "left" | "right";
  className?: string;
}) {
  const active = sort.key === k;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      className={`h-10 px-3 font-normal ${align === "right" ? "text-right" : "text-left"} ${className}`}
    >
      <button
        type="button"
        onClick={() => onSort(k)}
        className={`inline-flex items-center gap-1 rounded-md text-12 transition-colors ${active ? "text-hi" : "text-meta hover:text-mid"} ${align === "right" ? "flex-row-reverse" : ""}`}
      >
        {label}
        <span className="inline-flex w-3" aria-hidden>
          {active && (sort.dir === "asc" ? <ArrowUp size={12} strokeWidth={1.5} /> : <ArrowDown size={12} strokeWidth={1.5} />)}
        </span>
      </button>
    </th>
  );
}

export function AccountTable({ rows, prices, selected, onToggle, onTogglePage, sort, onSort, animationKey, disabled }: Props) {
  const reduce = useReducedMotion();
  const selectableOnPage = rows.filter(bulkEligible);
  const allOnPageSelected = selectableOnPage.length > 0 && selectableOnPage.every((r) => selected.has(rowKey(r)));
  const someOnPageSelected = selectableOnPage.some((r) => selected.has(rowKey(r)));

  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-raised">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[320px] border-collapse text-14" aria-label="Token accounts and rewards">
          <thead className="border-b border-line">
            <tr>
              <th scope="col" className="h-10 w-12 pl-4 pr-1 text-left">
                <input
                  type="checkbox"
                  aria-label="Select eligible accounts and rewards on this page"
                  className="size-4 cursor-pointer accent-[var(--text-hi)] disabled:cursor-not-allowed"
                  checked={allOnPageSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = !allOnPageSelected && someOnPageSelected;
                  }}
                  disabled={disabled || selectableOnPage.length === 0}
                  onChange={(e) => onTogglePage(e.target.checked)}
                />
              </th>
              <SortHeader label="Token or protocol" k="token" sort={sort} onSort={onSort} />
              <SortHeader label="Balance" k="balance" sort={sort} onSort={onSort} align="right" className="hidden md:table-cell" />
              <SortHeader label="Value" k="value" sort={sort} onSort={onSort} align="right" className="hidden md:table-cell" />
              <SortHeader label="Rent" k="rent" sort={sort} onSort={onSort} align="right" />
              <SortHeader label="Status" k="status" sort={sort} onSort={onSort} className="hidden sm:table-cell" />
            </tr>
          </thead>
          <tbody>
            {rows.map((a, i) => {
              if (a.kind === "stranded") {
                const { address, excess, kind } = a.item;
                const checked = selected.has(a.id);
                return <tr key={a.id} className={`border-b border-line last:border-b-0 ${checked ? "bg-accent/[0.07]" : "hover:bg-overlay/60"}`}>
                  <td className="relative h-12 w-12 pl-4 pr-1">
                    {checked && <span className="absolute inset-y-0 left-0 w-0.5 bg-accent" />}
                    <input type="checkbox" className="size-4 cursor-pointer accent-[var(--text-hi)]" disabled={disabled}
                      checked={checked} onChange={() => onToggle(a.id)}
                      aria-label={`Recover ${sol(excess)} of stranded SOL from ${shortAddress(address)} and keep the account open`} />
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-3">
                      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-accent/10 text-accent-ink"><Coins size={16} aria-hidden /></span>
                      <div>
                        <div className="font-medium text-hi">Stranded SOL</div>
                        <a href={solscanAccount(address)} target="_blank" rel="noopener noreferrer" title={address} className="text-12 text-meta hover:underline">
                          <span className="hidden sm:inline">{kind} · </span>{shortAddress(address)} ↗
                        </a>
                        <div className="font-mono text-12 text-accent-ink md:hidden">{sol(excess)}</div>
                        <div className="text-12 text-mid sm:hidden">Keep account open</div>
                      </div>
                    </div>
                  </td>
                  <td className="hidden px-3 text-right font-mono text-accent-ink md:table-cell">{sol(excess)}</td>
                  <td className="hidden px-3 text-right font-mono text-mid md:table-cell">{formatUsd(prices.has(WSOL_MINT) ? excess / 1e9 * prices.get(WSOL_MINT)! : null)}</td>
                  <td className="px-3 text-right text-meta">—</td>
                  <td className="hidden px-3 pr-4 text-12 sm:table-cell">
                    <span className="font-medium text-accent-ink">Recover SOL</span>
                    <p className="text-meta">Keep account open · No burn</p>
                  </td>
                </tr>;
              }
              if (a.kind === "reward") return (
                <RewardLine key={a.id} row={a} prices={prices} checked={selected.has(a.id)} disabled={disabled} onToggle={onToggle} />
              );
              const isSelected = a.closable && selected.has(a.address);
              const label = a.symbol || shortAddress(a.mint);
              // Frozen by the token issuer (pNFTs are frozen by design and are not shown as such).
              const swap = eligible(a);
              const frozen = a.frozen && a.kind === "token";
              // Worth $2 or more: marked and tinted so it is never burned by accident.
              const valuable = a.kind === "token" && (a.valueUsd ?? 0) >= VALUE_THRESHOLD_USD;
              return (
                <motion.tr
                  key={`${animationKey}-${a.address}`}
                  initial={reduce ? false : { opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1], delay: Math.min(i, 30) * 0.025 }}
                  className={`border-b border-line last:border-b-0 transition-colors ${isSelected ? "bg-[rgb(100_149_237/0.07)]" : frozen ? "bg-frozen/[0.06] hover:bg-frozen/10" : valuable ? "bg-valuable/[0.07] hover:bg-valuable/[0.11]" : "hover:bg-overlay/60"}`}
                >
                  <td className="relative h-12 w-12 pl-4 pr-1">
                    <motion.span
                      aria-hidden
                      className="absolute inset-y-0 left-0 w-0.5 origin-center bg-accent"
                      initial={false}
                      animate={{ scaleY: isSelected ? 1 : 0 }}
                      transition={{ type: "spring", stiffness: 260, damping: 30 }}
                    />
                    <input
                      type="checkbox"
                      className="size-4 cursor-pointer accent-[var(--text-hi)] disabled:cursor-not-allowed disabled:opacity-30"
                      checked={isSelected}
                      disabled={disabled || !a.closable}
                      onChange={() => onToggle(a.address)}
                      aria-label={!a.closable ? `${label} — cannot be closed: ${a.reasons.join(", ")}`
                        : swap ? `Select ${label} to swap to SOL and close`
                        : !a.burn ? `Select ${label} account for closing`
                        : a.kind === "cnft" ? `Select ${label} to burn without a rent refund`
                        : a.status === "protected" ? `Select ${label} to burn and close (protected: ${a.reasons.join(", ")})`
                        : `Select ${label} to burn the dust and close`}
                    />
                  </td>
                  <td className="px-3 py-1.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="relative shrink-0">
                        <TokenLogo src={a.logo} label={label} />
                        {frozen && (
                          <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-frozen text-[var(--bg-base)] ring-2 ring-[var(--bg-raised)]" aria-hidden>
                            <Snowflake size={10} strokeWidth={2.5} />
                          </span>
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className={`max-w-[150px] truncate sm:max-w-[260px] ${frozen ? "text-mid" : "text-hi"}`} title={a.name || label}>
                            {label}
                          </span>
                          {a.program === "token2022" && <span className="shrink-0 font-mono text-12 text-meta">2022</span>}
                          {valuable && (
                            <span
                              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-valuable/40 bg-valuable/10 px-2 py-0.5 text-[11px] font-medium tracking-wide text-valuable uppercase"
                              title={`Worth about ${formatBalanceUsd(a.valueUsd)}. Excluded from burns.`}
                            >
                              <Gem size={10} strokeWidth={2.25} aria-hidden />${VALUE_THRESHOLD_USD}+
                            </span>
                          )}
                          {frozen && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-frozen/40 bg-frozen/10 px-2 py-0.5 text-[11px] font-medium tracking-wide text-frozen uppercase">
                              <Snowflake size={10} strokeWidth={2.25} aria-hidden />
                              Frozen
                            </span>
                          )}
                        </div>
                        <a
                          href={solscanAccount(a.address)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="group inline-flex items-center gap-1 rounded font-mono text-12 text-meta hover:text-mid"
                        >
                          {shortAddress(a.address)}
                          <ExternalLink size={12} strokeWidth={1.5} className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden />
                          <span className="sr-only">(opens Solscan)</span>
                        </a>
                        {a.status !== "empty" && a.reasons.length > 0 && (
                          <p className="mt-0.5 truncate text-12 text-meta sm:hidden">{a.reasons[0]}</p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="hidden px-3 text-right font-mono text-mid tnum md:table-cell">{formatAmount(a.uiAmount)}</td>
                  <td className="hidden px-3 text-right font-mono text-mid tnum md:table-cell">
                    {a.kind === "pump" && a.closable ? formatUsd(prices.has(WSOL_MINT) ? a.lamports / 1e9 * prices.get(WSOL_MINT)! : null) : a.status === "empty" ? <span className="text-meta">—</span> : <span className={valuable ? "font-medium text-valuable" : undefined}>{formatBalanceUsd(a.valueUsd)}</span>}
                  </td>
                  <td className={`px-3 text-right font-mono tnum ${a.closable ? "text-hi" : "text-meta"}`}>{a.kind === "pump" ? (a.closable ? String(a.lamports / 1e9) : "—") : formatSol(a.lamports, 5)}</td>
                  <td className="hidden px-3 pr-4 sm:table-cell">
                    {swap ? <span className="inline-flex items-center gap-2 text-12 font-medium text-accent-ink"><span className="size-1.5 rounded-full bg-accent" />Swap to SOL</span>
                      : <StatusBadge status={a.status} frozen={frozen} closable={a.closable} burn={a.burn} />}
                    {!swap && a.status !== "empty" && a.reasons[0] && (
                      <p className="max-w-[220px] truncate text-12 text-meta" title={a.reasons.join(" · ")}>
                        {a.reasons[0]}
                      </p>
                    )}
                  </td>
                </motion.tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RewardLine({ row, checked, onToggle, disabled, prices }: {
  row: RewardRow; checked: boolean; onToggle: Props["onToggle"]; disabled?: boolean; prices: Map<string, number>;
}) {
  const { logo, title } = sourceInfo(row.source);
  const account = row.items[0]?.account;
  const usd = rewardUsd(row.items, prices);
  const amounts = row.items.map(({ mint, amount }, i) => (
    <span key={i} className="block [overflow-wrap:anywhere]">
      {mint ? <a href={solscanToken(mint)} title={mint} target="_blank" rel="noopener noreferrer" className="hover:underline">{amount}</a> : amount}
    </span>
  ));
  return (
    <tr className={`border-b border-line last:border-b-0 ${checked ? "bg-[rgb(100_149_237/0.07)]" : "hover:bg-overlay/60"}`}>
      <td className="relative h-12 w-12 pl-4 pr-1">
        {checked && <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-accent" />}
        <input type="checkbox" className="size-4 cursor-pointer accent-[var(--text-hi)]" checked={checked} disabled={disabled}
          aria-label={`Claim ${title} · ${row.items.map((i) => i.amount).join(" + ")}`} onChange={() => onToggle(row.id)} />
      </td>
      <td className="px-3 py-2">
        <div className="flex items-center gap-3">
          <TokenLogo src={logo} label={title} />
          <div className="min-w-0">
            <div className="font-medium text-hi">{title}</div>
            <div className="text-12 text-meta">{row.items[0]?.label} {account &&
              <a className="font-mono hover:underline" href={solscanAccount(account)} target="_blank" rel="noopener noreferrer">{shortAddress(account)} ↗</a>}
            </div>
            <div className="mt-1 font-mono text-12 text-accent-ink md:hidden">{amounts}</div>
          </div>
        </div>
      </td>
      <td className="hidden max-w-[260px] px-3 py-2 text-right font-mono text-accent-ink tnum md:table-cell">{amounts}</td>
      <td className="hidden px-3 text-right font-mono text-mid md:table-cell">{formatUsd(usd)}</td>
      <td className="px-3 text-right text-meta">—</td>
      <td className="hidden px-3 pr-4 sm:table-cell">
        <span className="inline-flex items-center gap-2 text-12 font-medium text-accent-ink"><span className="size-1.5 rounded-full bg-accent" />Reward</span>
      </td>
    </tr>
  );
}
