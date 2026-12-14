"use client";

/**
 * Portfolio: everything this wallet has reclaimed with SolCleanup, read from
 * the chain on request (nothing about the wallet is stored).
 *
 * One hero total with the running curve of every claim drawing itself under
 * it, a ruled strip of supporting counts, the per-period bars, then the claim
 * ledger with a Solscan link per transaction.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowUpRight, Loader2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { WSOL_MINT, solscanTx } from "@/lib/config";
import { fetchPrices } from "@/lib/market";
import { formatSol, formatUsd, shortAddress } from "@/lib/format";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { ConnectButton } from "@/components/ui/ConnectButton";
import { buttonClass } from "@/components/ui/Button";
import { ShareCard } from "@/components/ui/ShareCard";
import { LensTabs } from "@/components/ui/LensTabs";
import { ClaimsChart, type ClaimPoint, type Range } from "./ClaimsChart";
import { ReclaimCurve } from "./ReclaimCurve";

interface Claim extends ClaimPoint {
  signature: string;
}

type Load = { s: "idle" } | { s: "loading" } | { s: "error"; message: string } | { s: "ready"; claims: Claim[] };

const card = "rounded-3xl border border-line bg-raised shadow-[0_24px_56px_-32px_rgb(var(--shadow-ink)/0.5)]";
const ease = [0.16, 1, 0.3, 1] as const;
const RANGES: { key: Range; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "month", label: "Month" },
  { key: "year", label: "Year" },
];
const int = (n: number) => Math.round(n).toLocaleString("en-US");

function Rise({ i, children, className = "" }: { i: number; children: React.ReactNode; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease, delay: i * 0.08 }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function PortfolioView() {
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58() ?? null;
  const [load, setLoad] = useState<Load>({ s: "idle" });
  const [range, setRange] = useState<Range>("day");
  const [solUsd, setSolUsd] = useState<number | null>(null);

  useEffect(() => {
    if (!wallet) return setLoad({ s: "idle" });
    let live = true;
    setLoad({ s: "loading" });
    fetch(`/api/portfolio?wallet=${encodeURIComponent(wallet)}`)
      .then(async (r) => {
        const body = (await r.json().catch(() => ({}))) as { claims?: Claim[]; error?: string };
        if (!live) return;
        if (!r.ok || !body.claims) setLoad({ s: "error", message: body.error ?? "Couldn't load your history" });
        else setLoad({ s: "ready", claims: body.claims });
      })
      .catch(() => live && setLoad({ s: "error", message: "Couldn't load your history" }));
    fetchPrices([WSOL_MINT])
      .then((m) => live && setSolUsd(m.get(WSOL_MINT) ?? null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [wallet]);

  const claims = useMemo(() => (load.s === "ready" ? load.claims : []), [load]);
  const totals = useMemo(
    () => ({
      count: claims.length,
      received: claims.reduce((s, c) => s + Math.max(0, c.receivedLamports), 0),
      closed: claims.reduce((s, c) => s + c.closed, 0),
      burned: claims.reduce((s, c) => s + c.burned, 0),
      first: claims.length ? Math.min(...claims.map((c) => c.time)) : null,
    }),
    [claims],
  );
  const loading = load.s === "loading";
  const since = totals.first ? new Date(totals.first * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null;

  return (
    <section aria-labelledby="portfolio-title" className="mx-auto w-full max-w-[1200px] px-6">
      {/* Hero: the total, and the curve of how it got there */}
      <Rise i={0} className={`${card} overflow-hidden`}>
        <div className="flex flex-col gap-6 p-6 sm:flex-row sm:items-start sm:justify-between sm:p-8">
          <div className="min-w-0">
            <h1 id="portfolio-title" className="text-14 text-mid">
              Reclaimed with SolCleanup
            </h1>
            {wallet ? (
              <>
                <p className="mt-3 flex flex-wrap items-baseline gap-x-3 font-mono text-48 leading-none text-accent-ink tnum sm:text-72">
                  {loading || load.s === "error" ? <span className="text-meta">{loading ? "…" : "—"}</span> : <AnimatedNumber value={totals.received} format={(n) => formatSol(n)} />}
                  <span className="font-sans text-20 text-accent-dim sm:text-32">SOL</span>
                </p>
                <p className="mt-3 text-14 text-mid tnum">
                  {solUsd && load.s === "ready" ? `≈ ${formatUsd((totals.received / 1e9) * solUsd)}` : " "}
                  {since && <span className="text-meta"> · since {since}</span>}
                </p>
              </>
            ) : (
              <p className="mt-3 max-w-[460px] text-16 text-mid">
                Connect your wallet to see everything it has reclaimed: rent recovered, accounts closed and items burned, with a link to every transaction.
              </p>
            )}
          </div>
          {wallet ? (
            <div className="flex flex-wrap items-center gap-3 sm:flex-col sm:items-end">
              <div className="flex items-center gap-2 rounded-full border border-line bg-base px-3.5 py-1.5 font-mono text-12 text-mid">
                <span className="size-2 rounded-full bg-accent" aria-hidden />
                {shortAddress(wallet, 6)}
              </div>
              {load.s === "ready" && <ShareCard portfolio lamports={totals.received} count={totals.count} />}
            </div>
          ) : (
            <ConnectButton variant="primary" size="lg" />
          )}
        </div>

        {wallet && (
          <div className="px-6 pb-6 sm:px-8 sm:pb-8">
            {loading ? (
              <p className="flex h-[150px] items-center justify-center gap-2 text-14 text-mid">
                <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden /> Reading your history from the chain…
              </p>
            ) : claims.length > 0 ? (
              <ReclaimCurve points={claims} />
            ) : (
              <div className="flex h-[150px] items-end">
                <div className="h-px w-full bg-line" />
              </div>
            )}
          </div>
        )}

        {/* Supporting counts on one ruled strip */}
        {wallet && (
          <dl className="grid grid-cols-3 border-t border-line">
            {[
              { k: "Claims", v: totals.count },
              { k: "Accounts closed", v: totals.closed },
              { k: "Items burned", v: totals.burned },
            ].map((s, i) => (
              <div key={s.k} className={`flex flex-col justify-between px-4 py-5 sm:px-8 ${i > 0 ? "border-l border-line" : ""}`}>
                <dt className="text-12 text-meta sm:text-14">{s.k}</dt>
                <dd className="mt-1.5 font-mono text-20 leading-none text-hi tnum sm:text-32">{loading ? "…" : load.s === "error" ? "—" : <AnimatedNumber value={s.v} format={int} />}</dd>
              </div>
            ))}
          </dl>
        )}
      </Rise>

      {wallet && (
        <>
          {load.s === "error" && <p className="mt-6 rounded-2xl border border-line bg-raised p-5 text-14 text-danger">{load.message}. Try again in a moment.</p>}

          {/* Per-period bars */}
          <Rise i={1} className={`${card} mt-6 p-6 sm:p-8`}>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="heading text-20 font-medium text-hi">SOL reclaimed over time</h2>
                <p className="mt-1 text-14 text-mid">Net SOL your wallet received from each claim, after fees.</p>
              </div>
              <LensTabs label="Time range" options={RANGES} value={range} onChange={setRange} />
            </div>
            <div className="mt-6">
              {loading ? (
                <p className="flex h-[260px] items-center justify-center gap-2 text-14 text-mid">
                  <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden /> Reading your history from the chain…
                </p>
              ) : (
                <ClaimsChart points={claims} range={range} />
              )}
            </div>
          </Rise>

          {/* Claim ledger (also the table view of the chart) */}
          <Rise i={2} className={`${card} mt-6 overflow-hidden`}>
            <div className="flex items-center justify-between p-6 sm:px-8">
              <h2 className="heading text-20 font-medium text-hi">Recent claims</h2>
              {claims.length === 0 && load.s === "ready" && (
                <Link href="/app" className={buttonClass("primary", "sm")}>
                  Start cleaning
                </Link>
              )}
            </div>
            {claims.length === 0 ? (
              <p className="border-t border-line px-6 py-10 text-center text-14 text-meta sm:px-8">{loading ? "Loading…" : "No SolCleanup claims from this wallet yet."}</p>
            ) : (
              <table className="w-full border-t border-line text-14">
                <thead>
                  <tr className="text-left text-12 text-meta">
                    <th className="px-4 py-3 font-normal sm:px-8">Date</th>
                    <th className="px-2 py-3 sm:px-3 text-right font-normal">Closed</th>
                    <th className="hidden px-2 py-3 sm:px-3 text-right font-normal sm:table-cell">Burned</th>
                    <th className="px-2 py-3 sm:px-3 text-right font-normal">Received</th>
                    <th className="px-4 py-3 text-right font-normal sm:px-8">Tx</th>
                  </tr>
                </thead>
                <tbody>
                  {claims.slice(0, 20).map((c, i) => (
                    <motion.tr
                      key={c.signature}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ duration: 0.4, delay: 0.3 + i * 0.03 }}
                      className="group border-t border-line transition-colors hover:bg-base"
                    >
                      <td className="whitespace-nowrap px-4 py-3 text-hi sm:px-8">
                        <span className="sm:hidden">{new Date(c.time * 1000).toLocaleString("en-US", { month: "short", day: "numeric" })}</span>
                        <span className="hidden sm:inline">
                          {new Date(c.time * 1000).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </td>
                      <td className="px-2 py-3 sm:px-3 text-right font-mono text-mid tnum">{c.closed}</td>
                      <td className="hidden px-2 py-3 sm:px-3 text-right font-mono text-mid tnum sm:table-cell">{c.burned}</td>
                      <td className={`px-2 py-3 sm:px-3 text-right font-mono tnum ${c.receivedLamports >= 0 ? "text-accent-ink" : "text-mid"}`}>
                        {c.receivedLamports >= 0 ? "+" : "−"}
                        {formatSol(Math.abs(c.receivedLamports))}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right sm:px-8">
                        <a
                          href={solscanTx(c.signature)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-12 text-meta hover:text-hi"
                          aria-label={`View transaction ${shortAddress(c.signature, 4)} on Solscan`}
                        >
                          <span className="sm:hidden">{c.signature.slice(0, 4)}…</span>
                          <span className="hidden sm:inline">{shortAddress(c.signature, 4)}</span>
                          <ArrowUpRight size={12} strokeWidth={1.75} className="transition-transform group-hover:-translate-y-px group-hover:translate-x-px" aria-hidden />
                        </a>
                      </td>
                    </motion.tr>
                  ))}
                </tbody>
              </table>
            )}
          </Rise>
        </>
      )}
    </section>
  );
}
