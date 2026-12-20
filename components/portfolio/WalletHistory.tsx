"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { solscanTx } from "@/lib/config";
import { shortAddress } from "@/lib/format";
import type { PortfolioClaim } from "@/lib/portfolioActivity";
import styles from "./ActivityView.module.css";

type Transaction = { signature: string; time: number | null; failed: boolean; slot: number };
type WalletPage = { transactions: Transaction[]; next: string | null };
const size = 10;

export function WalletHistory({ wallet, claims }: { wallet: string; claims: PortfolioClaim[] }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Transaction[]>([]);
  const [cursor, setCursor] = useState<string | null>("");
  const [request, setRequest] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const [oldest, setOldest] = useState(false);
  const [page, setPage] = useState(0);
  const matched = new Set(claims.map(r => r.signature));

  useEffect(() => {
    if (request === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams({ wallet, view: "wallet" });
    if (request) params.set("before", request);
    async function load() {
      const response = await fetch("/api/portfolio?" + params, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(12500)]),
      });
      if (!response.ok) throw new Error("Wallet history unavailable");
      const data: WalletPage = await response.json();
      signal.throwIfAborted();
      if (data.next === request) throw new Error("Stalled cursor");
      setRows(previous => {
        const bySig = new Map((request ? previous : []).map(row => [row.signature, row]));
        for (const row of data.transactions) bySig.set(row.signature, row);
        return [...bySig.values()];
      });
      setCursor(data.next);
      setError(false);
      setPage(0);
      if (request) setOldest(true);
    }
    void load().catch(() => {
      if (!signal.aborted) setError(true);
    }).finally(() => {
      if (!signal.aborted) setRequest(null);
    });
    return () => controller.abort();
  }, [wallet, request]);

  const filtered = rows.filter(row => row.signature.toLowerCase().includes(query.trim().toLowerCase()));
  if (oldest) filtered.reverse();
  const start = page * size;
  const end = Math.min(start + size, filtered.length);
  const busy = request !== null;
  return (
    <section className={styles.history + " mb-5"} aria-label="Full wallet history">
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-[var(--pad)] py-4 text-left font-medium"
        onClick={() => {
          if (!open && cursor === "" && !busy) setRequest("");
          setOpen(!open);
        }}
      >
        <span>Wallet history {rows.length > 0 && <span className="ml-2 font-mono text-meta">{rows.length}{cursor && "+"}</span>}</span>
        <ChevronDown size={17} className={open ? "rotate-180" : ""} />
      </button>
      {open && (
        <>
          <p className="px-[var(--pad)] pb-4 text-14 text-meta">
            All transactions involving this address, including failed attempts. Only identified SolCleanup activity counts toward the totals above.
          </p>
          <div className={styles.search}>
            <label>
              <Search size={15} />
              <input value={query} placeholder="Search by signature" aria-label="Search wallet history"
                onChange={e => { setQuery(e.target.value); setPage(0); }} />
            </label>
            <Button size="sm" onClick={() => { setOldest(!oldest); setPage(0); }}>
              {oldest ? "Newest first" : "Oldest first"}
            </Button>
          </div>
          {filtered.slice(start, end).map(row => (
            <a key={row.signature} target="_blank" rel="noopener noreferrer" href={solscanTx(row.signature)}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-[var(--pad)] py-3 hover:bg-accent/5">
              <span className="font-mono text-accent-ink" title={row.signature}>{shortAddress(row.signature, 7)}</span>
              <span className="text-12 text-meta">{row.time ? new Date(row.time * 1000).toLocaleString() : "Slot " + row.slot}</span>
              <span className={"ml-auto text-12 " + (row.failed ? "text-warn" : "text-mid")}>
                {row.failed ? "Failed" : matched.has(row.signature) ? "SolCleanup" : "Confirmed"}
              </span>
              <ArrowUpRight size={14} />
            </a>
          ))}
          <div className={styles.pages + " flex-wrap"} role="status">
            {busy ? "Reading transactions…" : error ? "Couldn’t load this page." : filtered.length ? (start + 1) + "–" + end + " of " + filtered.length : "No matches"}
            {cursor !== null && !busy && (
              <Button size="sm" onClick={() => setRequest(cursor)}>{error ? "Retry" : "Load older transactions"}</Button>
            )}
            {filtered.length > size && <>
              <Button size="sm" aria-label="Previous wallet page" disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft size={15} /></Button>
              <Button size="sm" aria-label="Next wallet page" disabled={end >= filtered.length} onClick={() => setPage(page + 1)}><ChevronRight size={15} /></Button>
            </>}
          </div>
        </>
      )}
    </section>
  );
}
