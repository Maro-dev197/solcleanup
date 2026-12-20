"use client";

import { useEffect, useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Coins,
  Flame,
  Gift,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { assetTotals, type PortfolioClaim as Claim, type Kind, type Asset } from "@/lib/portfolioActivity";
import { formatSol, formatUsd, plural, shortAddress } from "@/lib/format";
import { rewardSymbol, units } from "@/lib/discover/balances";
import { solscanTx } from "@/lib/config";
import { fetchTokenMeta, type TokenMeta } from "@/lib/market";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { Button, LinkButton } from "@/components/ui/Button";
import { TokenLogo } from "@/components/ui/TokenLogo";
import { ShareCard } from "@/components/ui/ShareCard";
import { LensTabs } from "@/components/ui/LensTabs";
import { ClaimsChart, type Range } from "./ClaimsChart";
import { ReclaimCurve } from "./ReclaimCurve";
import { WalletHistory } from "./WalletHistory";
import styles from "./ActivityView.module.css";

const types = {
  claim: { label: "Claims", color: "var(--chart-bar)", Icon: ArrowDownToLine },
  reward: { label: "Rewards", color: "var(--reward)", Icon: Gift },
  swap: { label: "Sweep & Swap", color: "var(--swap)", Icon: ArrowLeftRight },
  stranded: { label: "Stranded SOL", color: "var(--stranded)", Icon: Coins },
  burn: { label: "Burns", color: "var(--burn)", Icon: Flame },
};
const categories = Object.keys(types) as Kind[];
const ranges: { key: Range; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "month", label: "Month" },
  { key: "year", label: "Year" },
];
const periods = { day: "Last 30 days", month: "Last 12 months", year: "All years" };
const int = (n: number) => Math.round(n).toLocaleString("en-US");
const amount = (n: number) => formatSol(n, n && Math.abs(n) < 100000 ? 9 : 4);
const total = (rows: Claim[]) => rows.reduce((sum, r) => sum + Math.max(0, r.receivedLamports), 0);
const meta = new Map<string, TokenMeta>();
const art = (mint: string) =>
  meta.get(mint)?.logo ??
  (rewardSymbol(mint) === "RAY"
    ? "/protocols/raydium.png"
    : rewardSymbol(mint) === "wSOL"
      ? "/protocols/solana.png"
      : null);
const symbol = (mint: string) => meta.get(mint)?.symbol || rewardSymbol(mint);
const size = 10;
type Filter = Kind | "all";

function Token({ asset }: { asset: Asset }) {
  return (
    <span className={styles.token} title={asset.mint}>
      <TokenLogo size={20} src={art(asset.mint)} label={symbol(asset.mint)} />
      <span>
        {units(BigInt(asset.raw), asset.decimals)} {symbol(asset.mint)}
      </span>
    </span>
  );
}

function Mix({ rows, selected, pick }: { rows: Claim[]; selected: Filter; pick: (key: Filter) => void }) {
  const reduce = useReducedMotion();
  const [hover, setHover] = useState<Kind | null>(null);
  const focus = hover ?? selected;
  const known = rows.filter((r) => r.activity);
  const groups = categories.map((key) => ({ key, count: known.filter((r) => r.activity?.kinds.includes(key)).length }));
  const center = focus === "all" ? rows.length : groups.find((g) => g.key === focus)!.count;
  return (
    <div className={styles.mix} onMouseLeave={() => setHover(null)}>
      <div className={styles.orbit} aria-hidden>
        <svg viewBox="0 0 220 220" fill="none">
          {groups.map(({ key, count }, i) => {
            const r = 102 - 10 * i;
            const length = 2 * Math.PI * r;
            return (
              <g key={key} transform="rotate(-90 110 110)" strokeWidth="6">
                <circle cx="110" cy="110" r={r} stroke="var(--border)" opacity=".48" />
                <motion.circle
                  cx="110"
                  cy="110"
                  r={r}
                  stroke={types[key].color}
                  strokeLinecap="round"
                  strokeDasharray={length}
                  initial={reduce ? false : { strokeDashoffset: length }}
                  animate={{
                    strokeDashoffset: length * (1 - count / Math.max(1, rows.length)),
                    opacity: !count ? 0 : focus === key || focus === "all" ? 1 : 0.28,
                  }}
                  transition={
                    reduce ? { duration: 0 } : { duration: 0.75, ease: [0.16, 1, 0.3, 1], opacity: { duration: 0.18 } }
                  }
                />
              </g>
            );
          })}
        </svg>
        <div>
          <AnimatedNumber value={center} format={int} duration={0.32} className="font-mono text-32" />
          <span>{focus === "all" ? "Transactions" : types[focus].label}</span>
        </div>
      </div>
      <div className={styles.key}>
        {groups.map(({ key, count }) => (
          <button
            type="button"
            key={key}
            aria-pressed={selected === key}
            onMouseEnter={() => setHover(key)}
            onFocus={() => setHover(key)}
            onBlur={() => setHover(null)}
            onClick={() => pick(key === selected ? "all" : key)}
          >
            <i style={{ background: types[key].color }} />
            {types[key].label}
            <span className="font-mono">{count || known.length === rows.length ? count : "…"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Entry({ row }: { row: Claim }) {
  const { activity, receivedLamports: net } = row;
  const kind = activity?.kinds.find((k) => k !== "claim") ?? "claim";
  const { Icon, color } = types[kind];
  const protocol = activity?.protocol;
  const name = protocol === "Pump.fun" ? "pump.webp" : protocol?.toLowerCase().split(" ")[0] + ".png";
  const token = activity?.assets[0];
  const label = !activity
    ? "Transaction"
    : kind === "reward"
      ? (protocol ?? "Protocol") + " rewards"
      : kind === "burn"
        ? plural(row.burned ?? 0, "item") + " burned"
        : kind === "claim"
          ? protocol === "Stake"
            ? "Stake withdrawn"
            : row.closed
              ? plural(row.closed, "account") + " closed"
              : "SOL claimed"
          : kind === "swap"
            ? "Sweep & Swap"
            : "Stranded SOL recovered";
  const date = new Date(row.time * 1000);
  return (
    <details className={styles.entry}>
      <summary>
        <span className={styles.mark} style={{ color }}>
          {protocol && kind === "reward" ? (
            <TokenLogo size={32} label={protocol} src={"/protocols/" + name} />
          ) : token && art(token.mint) ? (
            <TokenLogo size={32} label={symbol(token.mint)} src={art(token.mint)} />
          ) : (
            <Icon size={19} />
          )}
        </span>
        <span className={styles.title}>
          <b>{label}</b>
          <span>
            {token ? units(BigInt(token.raw), token.decimals) + " " + symbol(token.mint) : shortAddress(row.signature, 6)}
            {activity && activity.assets.length > 1 && " +" + (activity.assets.length - 1)}
            {!!row.closed && kind !== "claim" && " · " + row.closed + " closed"}
          </span>
        </span>
        <time dateTime={date.toISOString()}>
          {date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
        </time>
        <span className={styles.value} style={{ color: net > 0 ? "var(--accent-ink)" : "var(--text-mid)" }}>
          {net > 0 ? "+" : ""}
          {amount(net)} SOL
        </span>
        <ChevronDown size={16} className={styles.chevron} />
      </summary>
      <div className={styles.receipt}>
        <div className="flex flex-wrap justify-between gap-2">
          <span>
            {date.toLocaleString()} · {activity?.kinds.map((k) => types[k].label).join(" + ") ?? "Details pending"}
          </span>
          <a
            className="inline-flex items-center gap-1 text-accent-ink"
            href={solscanTx(row.signature)}
            target="_blank"
            rel="noopener noreferrer"
          >
            View on Solscan <ArrowUpRight size={14} />
          </a>
        </div>
        {activity?.assets.map((a, i) => (
          <div className={styles.line} key={i}>
            <span>{a.kind === "reward" ? "Received" : a.kind === "swap" ? "Sold" : "Burned"}</span>
            <Token asset={a} />
            <span className="break-all font-mono text-12">{a.mint}</span>
          </div>
        ))}
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          <span>
            Wallet change{" "}
            <b className="font-mono">
              {net > 0 ? "+" : net < 0 ? "−" : ""}
              {units(BigInt(Math.abs(net)), 9)} SOL
            </b>
          </span>
          {activity?.swapOutput !== undefined && <span>Swap output {units(BigInt(activity.swapOutput), 9)} SOL</span>}
          <span>Closed {row.closed ?? "—"}</span>
          <span>Burned {row.burned ?? "—"}</span>
        </div>
      </div>
    </details>
  );
}

interface Props {
  wallet: string;
  rows?: Claim[];
  busy: boolean;
  price: number | null;
  notice: string;
  retry: () => void;
}
const empty: Claim[] = [];
export function ActivityView({ wallet, rows, busy, price, notice, retry }: Props) {
  const claims = rows ?? empty;
  const [filter, setFilter] = useState<Filter>("all");
  const [range, setRange] = useState<Range>("day");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(false);
  const [version, setVersion] = useState(0);
  const reduce = useReducedMotion();
  const pending = claims.filter((c) => !c.activity).length;
  const totalReceived = total(claims);
  const closed = claims.reduce((sum, c) => sum + (c.closed ?? 0), 0);
  const burned = claims.reduce((sum, c) => sum + (c.burned ?? 0), 0);
  const mints = useMemo(() => new Set(claims.flatMap((r) => r.activity?.assets.map((a) => a.mint) ?? [])), [claims]);
  useEffect(() => {
    const ids = [...mints].filter((m) => !meta.has(m));
    if (!ids.length) return;
    let live = true;
    const timer = setTimeout(() => {
      void fetchTokenMeta(ids, 4500).then((data) => {
        data.forEach((v, k) => meta.set(k, v));
        if (live && data.size) setVersion((n) => n + 1);
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [mints]);
  function pick(key: Filter) {
    setPage(0);
    setQuery("");
    setFilter(key);
    setCount(key === "burn" || key === "reward");
  }
  const selected = useMemo(
    () => (filter === "all" ? claims : claims.filter((r) => r.activity?.kinds.includes(filter))),
    [filter, claims],
  );
  const results = useMemo(() => {
    const q = query.toLowerCase().trim();
    if (!q) return selected;
    return selected.filter(({ activity, signature }) =>
      [
        signature,
        activity?.protocol,
        ...(activity?.kinds.map((k) => types[k].label) ?? []),
        ...(activity?.assets.flatMap((a) => [a.mint, symbol(a.mint)]) ?? []),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [selected, query, version]);
  const chartColor = filter === "all" ? "var(--chart-bar)" : types[filter].color;
  const title = filter === "all" ? "All activity" : types[filter].label;
  const pageCount = Math.ceil(results.length / size);
  const current = Math.min(page, Math.max(0, pageCount - 1));
  const assets = filter === "reward" || filter === "swap" || filter === "burn" ? assetTotals(selected, filter) : [];
  const unknown = !rows || (pending > 0 && !selected.length);
  const first = claims.at(-1);
  const value = (n: number) =>
    !rows || (pending && !n) || (!claims.length && (busy || notice)) ? (busy ? "…" : "—") : int(n) + (pending ? "+" : "");
  const output =
    filter === "swap" && selected.length && selected.every((r) => r.activity?.swapOutput !== undefined)
      ? selected.reduce((sum, row) => sum + row.activity!.swapOutput!, 0)
      : null;
  const summary =
    filter === "reward"
      ? "Net SOL from reward transactions, including any rent returned. Token payouts are listed separately."
      : filter === "swap"
        ? (output !== null ? "Swap output " + units(BigInt(output), 9) + " SOL before account closures. " : "") +
          "Wallet change includes rent returned and costs."
        : filter === "burn"
          ? "Rent returned from transactions that included burns."
          : filter === "stranded"
            ? "Net SOL recovered above the rent minimum."
            : "Positive SOL changes after costs. Each transaction counts once.";
  return (
    <div className={styles.portfolio}>
      <header className={styles.header}>
        <h1 className="heading text-32 font-medium">Portfolio</h1>
        <div className="flex items-center gap-3">
          <span className="font-mono text-12 text-meta" title={wallet}>
            {shortAddress(wallet, 5)}
          </span>
          <ShareCard portfolio limited={busy || !!notice} lamports={totalReceived} count={claims.length} />
        </div>
      </header>
      <div className={styles.overview}>
        <div className={styles.overall}>
          <h2>Reclaimed with SolCleanup</h2>
          <div className={styles.balance}>
            {!rows || (!claims.length && (busy || notice)) ? (
              busy ? (
                "…"
              ) : (
                "—"
              )
            ) : (
              <AnimatedNumber value={totalReceived} format={amount} />
            )}{" "}
            <span>SOL</span>
          </div>
          <p className="text-14 text-meta">
            {price && rows && (claims.length > 0 || (!busy && !notice))
              ? "≈ " + formatUsd((totalReceived / 1e9) * price) + " · "
              : ""}
            {claims.length && (busy || notice) ? "Across " + plural(claims.length, "transaction") : "All time"}
          </p>
          {first ? (
            <ReclaimCurve points={claims} />
          ) : (
            <div className={styles.placeholder}>
              {busy ? "Reading wallet history…" : rows ? "Your first claim will appear here." : "History unavailable"}
            </div>
          )}
        </div>
        <div className={styles.breakdown}>
          <h2>Activity breakdown</h2>
          <Mix rows={claims} selected={filter} pick={pick} />
          <div className={styles.stats}>
            <span>
              Accounts closed<b>{value(closed)}</b>
            </span>
            <span>
              Items burned<b>{value(burned)}</b>
            </span>
          </div>
        </div>
      </div>
      <div className={styles.status} role="status">
        {busy ? (
          <>
            <Loader2 className="motion-safe:animate-spin" size={14} />{" "}
            {pending
              ? int(claims.length - pending) + " of " + int(claims.length) + " transactions checked"
              : "Checking for new activity…"}
          </>
        ) : notice ? (
          <>
            <span className="text-warn">{notice}</span>
            <Button size="sm" onClick={retry}>
              Retry
            </Button>
          </>
        ) : (
          <>
            <span>One transaction can include multiple actions.</span>
            <button type="button" className="text-accent-ink" onClick={retry}>
              Refresh
            </button>
          </>
        )}
      </div>
      <WalletHistory key={wallet} wallet={wallet} claims={claims} />
      {rows && !claims.length && !busy && !notice ? (
        <div className={styles.empty}>
          <LinkButton href="/app" variant="primary">
            Scan wallet
          </LinkButton>
        </div>
      ) : (
        !!rows?.length && (
          <section className={styles.history} aria-label="Activity history">
            <div className={styles.filters} role="group" aria-label="Filter activity">
              {(["all", ...categories] as Filter[]).map((k) => {
                const Icon = k === "all" ? null : types[k].Icon;
                return (
                  <button type="button" key={k} aria-pressed={k === filter} onClick={() => pick(k)}>
                    {Icon && <Icon size={15} />}
                    {k === "all" ? "All activity" : types[k].label}
                  </button>
                );
              })}
            </div>
            <div className={styles.chart}>
              <div className={styles.chartHead}>
                <div>
                  <h2 className="heading text-20 font-medium">
                    {title}{" "}
                    <span className="font-mono text-16 text-accent-ink">
                      {unknown ? "—" : amount(total(selected)) + " SOL"}
                    </span>
                  </h2>
                  <p>{summary}</p>
                </div>
                <LensTabs options={ranges} value={range} onChange={setRange} label="Chart interval" />
              </div>
              {assets.length > 0 && (
                <div className={styles.assets}>
                  <span>{filter === "swap" ? "Sold" : filter === "reward" ? "Received" : "Burned"}</span>
                  {assets.map((asset) => (
                    <Token key={asset.mint} asset={asset} />
                  ))}
                </div>
              )}
              <div className={styles.chartTools}>
                <span>{periods[range]}</span>
                <div role="group" aria-label="Chart metric">
                  <button aria-pressed={!count} onClick={() => setCount(false)}>
                    SOL
                  </button>
                  <button aria-pressed={count} onClick={() => setCount(true)}>
                    Transactions
                  </button>
                </div>
              </div>
              <ClaimsChart points={selected} range={range} count={count} color={chartColor} loading={!!pending && busy} />
            </div>
            <div className={styles.search}>
              <h2 className="heading text-20 font-medium">
                History <span className="font-mono text-14 text-meta">{int(results.length)}</span>
              </h2>
              <label>
                <Search size={16} />
                <input
                  type="text"
                  aria-label="Search activity"
                  value={query}
                  placeholder="Token, protocol or signature"
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(0);
                  }}
                />
                {query && (
                  <button
                    aria-label="Clear search"
                    onClick={() => {
                      setQuery("");
                      setPage(0);
                    }}
                  >
                    <X size={14} />
                  </button>
                )}
              </label>
            </div>
            <motion.div
              key={filter + current}
              initial={reduce ? false : { opacity: 0.45, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24 }}
            >
              {results.slice(current * size, current * size + size).map((r) => (
                <Entry row={r} key={r.signature} />
              ))}
              {!results.length && (
                <p className={styles.empty}>
                  {busy
                    ? "Checking activity…"
                    : notice
                      ? "No matches in the available records."
                      : "No matching transactions."}
                </p>
              )}
            </motion.div>
            {pageCount > 1 && (
              <div className={styles.pages}>
                {current * size + 1}–{Math.min(results.length, (current + 1) * size)} of {results.length}
                <Button size="sm" aria-label="Previous page" disabled={!current} onClick={() => setPage(current - 1)}>
                  <ChevronLeft size={16} />
                </Button>
                <Button
                  size="sm"
                  aria-label="Next page"
                  disabled={current >= pageCount - 1}
                  onClick={() => setPage(current + 1)}
                >
                  <ChevronRight size={16} />
                </Button>
              </div>
            )}
          </section>
        )
      )}
    </div>
  );
}
