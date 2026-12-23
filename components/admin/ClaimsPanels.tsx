"use client";

/**
 * Claim and referral cards of the control room:
 *   - Claims: a live feed of every claim, and the top claimers.
 *   - SOL claimed per day (or per hour for 24h), with fees and claim counts.
 *   - Referrals: the leaderboard, and a Manage tab to change a referrer's
 *     rate, code or note, or add a partner.
 * All numbers come from /api/control/claims (saved from the fee wallet's
 * public history); edits go to /api/control/referrers.
 */
import { AnimatePresence, motion } from "framer-motion";
import { BarChart3, Check, ExternalLink, Link2, Loader2, Pencil, Plus, Radio, Search, Trophy, X } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { FEE_BPS, GASLESS_FEE_BPS, REFERRAL_SHARE_BPS, REFERRAL_SHARE_MAX_BPS, solscanAccount } from "@/lib/config";
import { Bars, Card, Empty, Segmented, ago, int, short, sol } from "./parts";

export type Range = "24h" | "7d" | "30d";

export interface ClaimTotals {
  claims: number;
  wallets: number;
  accounts: number;
  net: number;
  fee: number;
  referral: number;
  first?: string | null;
}

export interface Referrer {
  code: string;
  wallet: string;
  share_bps: number;
  note: string | null;
  created_at: string;
  claims: number;
  earned_lamports: number;
  fee_lamports: number;
  last_claim: string | null;
}

export interface Claims {
  all: ClaimTotals;
  period: ClaimTotals;
  today: { claims: number; net: number; fee: number };
  series: { t: string; claims: number; net: number; fee: number; wallets: number }[];
  top: { wallet: string; claims: number; net: number; fee: number; accounts: number; last: string }[];
  recent: { signature: string; wallet: string; block_time: string; net: number; fee: number; referral: number; accounts: number | null; ref_code: string | null }[];
  referrers: Referrer[];
  sync: { added: number; pending: number; error: string | null };
  range: Range;
}

const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}`;
const pct = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${int(n)} ${n === 1 ? one : many}`;

/** What the sync is doing, in one short line. */
export function SyncNote({ claims }: { claims: Claims | null }) {
  if (!claims) return <span className="text-12 text-meta">Reading the fee wallet…</span>;
  if (claims.sync.pending > 0)
    return (
      <span className="flex items-center gap-1.5 text-12 text-accent-ink">
        <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden />
        Reading {int(claims.sync.pending)} more from the chain
      </span>
    );
  return (
    <span className="flex items-center gap-1.5 text-12 text-meta">
      <span className="relative flex size-1.5">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-60 motion-reduce:animate-none" />
        <span className="relative inline-flex size-1.5 rounded-full bg-accent" />
      </span>
      Live · {plural(claims.all.claims, "claim")}
    </span>
  );
}

/* ───────────────────────── Claims: live + top ───────────────────────── */

export function ClaimsCard({ claims, index }: { claims: Claims | null; index: number }) {
  const [tab, setTab] = useState<"live" | "top">("live");
  return (
    <Card
      index={index}
      title={tab === "live" ? "Live claims" : "Top claimers"}
      icon={tab === "live" ? <Radio size={18} strokeWidth={1.5} /> : <Trophy size={18} strokeWidth={1.5} />}
      action={
        <Segmented
          id="claims-tab"
          size="sm"
          label="Claims view"
          value={tab}
          onChange={setTab}
          options={[
            { value: "live", label: "Live" },
            { value: "top", label: "Top claimers" },
          ]}
        />
      }
    >
      <div className="mb-3 flex items-center justify-between gap-3">
        <SyncNote claims={claims} />
        {claims && <span className="text-12 text-meta">{plural(claims.all.wallets, "wallet")} · {plural(claims.all.accounts, "account")} closed</span>}
      </div>
      {claims?.sync.error && <p className="mb-3 rounded-lg border border-line bg-overlay px-3 py-2 text-12 text-warn">{claims.sync.error}</p>}
      {tab === "live" ? <LiveClaims claims={claims} /> : <TopClaimers claims={claims} />}
    </Card>
  );
}

function LiveClaims({ claims }: { claims: Claims | null }) {
  if (!claims) return <Empty>Reading the fee wallet&apos;s history…</Empty>;
  if (claims.recent.length === 0) return <Empty>No claims yet.</Empty>;
  return (
    <ul className="-mx-1 flex max-h-[440px] flex-col overflow-y-auto px-1" data-lenis-prevent>
      <AnimatePresence initial={false}>
        {claims.recent.map((c) => (
          <motion.li
            key={c.signature}
            layout
            initial={{ opacity: 0, backgroundColor: "rgba(100,149,237,0.2)" }}
            animate={{ opacity: 1, backgroundColor: "rgba(100,149,237,0)" }}
            transition={{ duration: 1.4 }}
            className="flex items-center gap-3 rounded-md border-b border-line px-1 py-2.5 last:border-0"
          >
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <a href={solscanAccount(c.wallet)} target="_blank" rel="noreferrer" className="font-mono text-14 text-hi hover:text-accent-ink">
                  {short(c.wallet, 5)}
                </a>
                {c.ref_code && <span className="rounded-md border border-line bg-overlay px-1.5 py-px font-mono text-12 text-mid">ref {c.ref_code}</span>}
              </span>
              <span className="mt-0.5 block text-12 text-meta">
                {ago(c.block_time)}
                {c.accounts ? ` · ${plural(c.accounts, "account")}` : ""} · fee {sol(Number(c.fee) + Number(c.referral))}
              </span>
            </span>
            <span className="font-mono text-14 tnum text-accent-ink">+{sol(Number(c.net))}</span>
            <a href={solscanTx(c.signature)} target="_blank" rel="noreferrer" aria-label="Open the transaction on Solscan" className="text-meta hover:text-accent-ink">
              <ExternalLink size={14} strokeWidth={1.5} aria-hidden />
            </a>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}

function TopClaimers({ claims }: { claims: Claims | null }) {
  if (!claims) return <Empty>Reading the fee wallet&apos;s history…</Empty>;
  if (claims.top.length === 0) return <Empty>No claims yet.</Empty>;
  return (
    <ol className="-mx-1 flex max-h-[440px] flex-col overflow-y-auto px-1" data-lenis-prevent>
      {claims.top.map((w, i) => (
        <motion.li
          key={w.wallet}
          initial={{ opacity: 0, x: -8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ delay: Math.min(i, 12) * 0.03 }}
          className="flex items-center gap-3 border-b border-line py-2.5 last:border-0"
        >
          <span className={`w-6 text-center font-mono text-14 ${i < 3 ? "text-accent-ink" : "text-meta"}`}>{i + 1}</span>
          <span className="min-w-0 flex-1">
            <a href={solscanAccount(w.wallet)} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 font-mono text-14 text-hi hover:text-accent-ink">
              {short(w.wallet, 5)}
              <ExternalLink size={12} strokeWidth={1.5} className="text-meta" aria-hidden />
            </a>
            <span className="block text-12 text-meta">
              {plural(Number(w.claims), "claim")} · {plural(Number(w.accounts), "account")} · last {ago(w.last)}
            </span>
          </span>
          <span className="font-mono text-14 tnum text-accent-ink">+{sol(Number(w.net))}</span>
        </motion.li>
      ))}
    </ol>
  );
}

/* ───────────────────────── SOL claimed per day ───────────────────────── */

type Metric = "net" | "fee" | "claims";

/** One bar per hour (24h) or day, including empty ones, oldest first. */
function buckets(claims: Claims) {
  const hourly = claims.range === "24h";
  const count = hourly ? 24 : claims.range === "30d" ? 30 : 7;
  const step = hourly ? 3600e3 : 864e5;
  const keyOf = (t: number) => new Date(t).toISOString().slice(0, hourly ? 13 : 10);
  const byKey = new Map(claims.series.map((s) => [keyOf(Date.parse(s.t)), s]));
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => {
    const t = now - (count - 1 - i) * step;
    const key = keyOf(t);
    const s = byKey.get(key);
    return {
      key,
      tick: hourly ? `${key.slice(11, 13)}:00` : key.slice(5),
      net: Number(s?.net ?? 0),
      fee: Number(s?.fee ?? 0),
      claims: Number(s?.claims ?? 0),
    };
  });
}

export function ClaimsChartCard({ claims, index }: { claims: Claims | null; index: number }) {
  const [metric, setMetric] = useState<Metric>("net");
  const data = useMemo(() => (claims ? buckets(claims) : []), [claims]);
  const hourly = claims?.range === "24h";
  const format = metric === "claims" ? int : (n: number) => `${sol(n, 4)} SOL`;
  const p = claims?.period;
  return (
    <Card
      index={index}
      title={hourly ? "SOL claimed per hour" : "SOL claimed per day"}
      icon={<BarChart3 size={18} strokeWidth={1.5} />}
      action={
        <Segmented
          id="claims-metric"
          size="sm"
          label="Chart shows"
          value={metric}
          onChange={setMetric}
          options={[
            { value: "net", label: "SOL" },
            { value: "fee", label: "Fees" },
            { value: "claims", label: "Claims" },
          ]}
        />
      }
    >
      <Bars data={data.map((d) => ({ day: d.key, tick: d.tick, value: d[metric] }))} label={hourly ? "Claims per hour" : "Claims per day"} format={format} />
      {p && (
        <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-line pt-4 sm:grid-cols-4">
          {[
            ["SOL to users", sol(p.net, 3)],
            ["Fees kept", sol(p.fee, 4)],
            ["To referrers", sol(p.referral, 4)],
            ["Claims", `${int(p.claims)} · ${plural(p.wallets, "wallet")}`],
          ].map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-12 text-meta">{k}</dt>
              <dd className="mt-1 truncate font-mono text-14 tnum text-hi">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}

/* ───────────────────────── Referrals: top + manage ───────────────────────── */

export function ReferralsCard({
  claims,
  index,
  onSave,
}: {
  claims: Claims | null;
  index: number;
  /** Sends an edit to the server; resolves to an error message or null. */
  onSave: (body: Record<string, unknown>) => Promise<string | null>;
}) {
  const [tab, setTab] = useState<"top" | "manage">("top");
  const referrers = claims?.referrers ?? [];
  return (
    <Card
      index={index}
      title={tab === "top" ? "Top referrers" : "Manage referrals"}
      icon={<Link2 size={18} strokeWidth={1.5} />}
      action={
        <Segmented
          id="ref-tab"
          size="sm"
          label="Referrals view"
          value={tab}
          onChange={setTab}
          options={[
            { value: "top", label: "Top" },
            { value: "manage", label: "Manage" },
          ]}
        />
      }
    >
      {tab === "top" ? <TopReferrers referrers={referrers} loaded={!!claims} /> : <ManageReferrers referrers={referrers} onSave={onSave} />}
    </Card>
  );
}

function RateBadge({ bps }: { bps: number }) {
  const custom = bps !== REFERRAL_SHARE_BPS;
  return (
    <span
      className={`rounded-md border px-1.5 py-px font-mono text-12 ${
        bps === 0 ? "border-line bg-overlay text-meta" : custom ? "border-[rgb(100_149_237/0.35)] bg-[rgb(100_149_237/0.08)] text-accent-ink" : "border-line bg-overlay text-mid"
      }`}
    >
      {bps === 0 ? "paused" : pct(bps)}
    </span>
  );
}

function TopReferrers({ referrers, loaded }: { referrers: Referrer[]; loaded: boolean }) {
  const active = referrers.filter((r) => Number(r.claims) > 0);
  const list = active.length > 0 ? active : referrers.slice(0, 8);
  if (!loaded) return <Empty>Loading…</Empty>;
  if (list.length === 0) return <Empty>No referrers yet.</Empty>;
  return (
    <>
      {active.length === 0 && <p className="mb-2 text-12 text-meta">No referred claims yet. Newest codes:</p>}
      <ol className="flex flex-col">
        {list.map((r, i) => (
          <li key={r.code} className="flex items-center gap-3 border-b border-line py-2.5 last:border-0">
            <span className={`w-6 text-center font-mono text-14 ${i < 3 && active.length > 0 ? "text-accent-ink" : "text-meta"}`}>{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span className="truncate text-14 text-hi">{r.code}</span>
                <RateBadge bps={r.share_bps} />
              </span>
              <span className="block truncate text-12 text-meta">
                <a href={solscanAccount(r.wallet)} target="_blank" rel="noreferrer" className="font-mono hover:text-accent-ink">
                  {short(r.wallet)}
                </a>
                {r.note ? ` · ${r.note}` : ""}
                {r.last_claim ? ` · last ${ago(r.last_claim)}` : ""}
              </span>
            </span>
            <span className="text-right">
              <span className="block font-mono text-14 tnum text-hi">{sol(Number(r.earned_lamports))}</span>
              <span className="block text-12 text-meta">{plural(Number(r.claims), "claim")}</span>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}

const inputCls =
  "h-10 w-full min-w-0 rounded-[10px] border border-line bg-base px-3 text-14 text-hi placeholder:text-meta focus:border-accent focus:outline-none";

/** "40" or "40.5" → basis points; null if outside 0–max. */
function toBps(text: string): number | null {
  const n = Number(text.replace(",", ".").replace("%", "").trim());
  if (!Number.isFinite(n) || text.trim() === "") return null;
  const bps = Math.round(n * 100);
  return bps >= 0 && bps <= REFERRAL_SHARE_MAX_BPS ? bps : null;
}

/** Plain words for what a rate means: who gets what of the user's fee. */
function Split({ bps }: { bps: number | null }) {
  if (bps === null) return <p className="text-12 text-danger">Pick a rate from 0% to {pct(REFERRAL_SHARE_MAX_BPS)}.</p>;
  const ofRent = (fee: number) => ((fee * bps) / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 4 });
  return (
    <p className="text-12 text-meta">
      The referrer gets {pct(bps)} of the fee. That’s {ofRent(FEE_BPS)}% of standard rent or {ofRent(GASLESS_FEE_BPS)}% of gasless rent. You keep{" "}
      {pct(10_000 - bps)}.{bps === 0 ? " 0% pauses the code: claims through it pay the whole fee to you." : ""}
    </p>
  );
}

function RateField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const bps = toBps(value);
  return (
    <div className="flex items-center gap-3">
      <input
        type="range"
        min={0}
        max={REFERRAL_SHARE_MAX_BPS / 100}
        step={0.5}
        value={bps === null ? 0 : bps / 100}
        onChange={(e) => onChange(e.target.value)}
        aria-label="Rate slider"
        className="h-1.5 min-w-0 flex-1 accent-[var(--chart-bar)]"
      />
      <label htmlFor={id} className="sr-only">
        Rate in percent
      </label>
      <div className="flex h-10 w-24 items-center rounded-[10px] border border-line bg-base pr-3 focus-within:border-accent">
        <input id={id} value={value} onChange={(e) => onChange(e.target.value)} inputMode="decimal" className="h-full w-full min-w-0 bg-transparent px-3 font-mono text-14 text-hi outline-none" />
        <span className="text-14 text-meta">%</span>
      </div>
    </div>
  );
}

function ManageReferrers({ referrers, onSave }: { referrers: Referrer[]; onSave: (body: Record<string, unknown>) => Promise<string | null> }) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const q = query.trim().toLowerCase();
  const list = useMemo(
    () => referrers.filter((r) => !q || r.code.includes(q) || r.wallet.toLowerCase().includes(q) || (r.note ?? "").toLowerCase().includes(q)),
    [referrers, q],
  );
  return (
    <div>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={16} strokeWidth={1.5} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-meta" aria-hidden />
          <label htmlFor="ref-search" className="sr-only">
            Search referrers
          </label>
          <input id="ref-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search code, wallet or note" className={`${inputCls} pl-9`} />
        </div>
        <Button variant={adding ? "ghost" : "secondary"} onClick={() => setAdding((a) => !a)}>
          {adding ? <X size={16} strokeWidth={1.5} aria-hidden /> : <Plus size={16} strokeWidth={1.5} aria-hidden />}
          {adding ? "Close" : "Add partner"}
        </Button>
      </div>
      <AnimatePresence initial={false}>{adding && <AddPartner key="add" onSave={onSave} onDone={() => setAdding(false)} />}</AnimatePresence>
      <p className="mt-3 text-12 text-meta">
        {plural(referrers.length, "referrer")} · default rate {pct(REFERRAL_SHARE_BPS)} · max {pct(REFERRAL_SHARE_MAX_BPS)}
      </p>
      <ul className="-mx-1 mt-2 flex max-h-[520px] flex-col overflow-y-auto px-1" data-lenis-prevent>
        {list.map((r) => (
          <li key={r.code} className="border-b border-line py-2.5 last:border-0">
            {editing === r.code ? (
              <EditReferrer r={r} onSave={onSave} onDone={() => setEditing(null)} />
            ) : (
              <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-mono text-14 text-hi">{r.code}</span>
                    <RateBadge bps={r.share_bps} />
                  </span>
                  <span className="block truncate text-12 text-meta">
                    <span className="font-mono">{short(r.wallet)}</span>
                    {r.note ? ` · ${r.note}` : ""} · {plural(Number(r.claims), "claim")} · since {ago(r.created_at)}
                  </span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => setEditing(r.code)} aria-label={`Edit ${r.code}`}>
                  <Pencil size={14} strokeWidth={1.5} aria-hidden />
                  Edit
                </Button>
              </div>
            )}
          </li>
        ))}
        {list.length === 0 && <Empty>No referrer matches “{query}”.</Empty>}
      </ul>
    </div>
  );
}

function EditReferrer({ r, onSave, onDone }: { r: Referrer; onSave: (body: Record<string, unknown>) => Promise<string | null>; onDone: () => void }) {
  const [code, setCode] = useState(r.code);
  const [rate, setRate] = useState(String(r.share_bps / 100));
  const [note, setNote] = useState(r.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bps = toBps(rate);
  const renamed = code.trim().toLowerCase() !== r.code;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (bps === null) return;
    setBusy(true);
    setError(null);
    const err = await onSave({ action: "update", code: r.code, newCode: code.trim().toLowerCase(), shareBps: bps, note: note.trim() });
    setBusy(false);
    if (err) setError(err);
    else onDone();
  };

  return (
    <motion.form initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-xl border border-line bg-base p-3">
      <p className="font-mono text-12 text-meta">{r.wallet}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-12 text-meta">
          Code
          <input value={code} onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 16))} className={`${inputCls} font-mono`} />
        </label>
        <label className="flex flex-col gap-1 text-12 text-meta">
          Note (only you see it)
          <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 80))} placeholder="e.g. YouTube partner" className={inputCls} />
        </label>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-12 text-meta">Reward rate</span>
        <RateField id={`rate-${r.code}`} value={rate} onChange={setRate} />
        <Split bps={bps} />
      </div>
      {renamed && <p className="text-12 text-warn">Links with ?ref={r.code} stop working after the rename. Their claim history moves to the new code.</p>}
      {error && (
        <p role="alert" className="text-12 text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={busy || bps === null || code.trim().length < 3}>
          {busy ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Check size={14} strokeWidth={2} aria-hidden />}
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
      </div>
    </motion.form>
  );
}

function AddPartner({ onSave, onDone }: { onSave: (body: Record<string, unknown>) => Promise<string | null>; onDone: () => void }) {
  const [wallet, setWallet] = useState("");
  const [code, setCode] = useState("");
  const [rate, setRate] = useState(String(REFERRAL_SHARE_BPS / 100));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bps = toBps(rate);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (bps === null) return;
    setBusy(true);
    setError(null);
    const err = await onSave({ action: "create", wallet: wallet.trim(), code, shareBps: bps, note: note.trim() });
    setBusy(false);
    if (err) setError(err);
    else onDone();
  };

  return (
    <motion.form
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      onSubmit={(e) => void submit(e)}
      className="overflow-hidden"
    >
      <div className="mt-3 flex flex-col gap-3 rounded-xl border border-line bg-base p-3">
        <p className="text-14 text-hi">Add a partner</p>
        <label className="flex flex-col gap-1 text-12 text-meta">
          Their wallet
          <input value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder="Solana address" spellCheck={false} autoComplete="off" className={`${inputCls} font-mono`} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-12 text-meta">
            Code (their link is ?ref=code)
            <input value={code} onChange={(e) => setCode(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 16))} placeholder="partner" className={`${inputCls} font-mono`} />
          </label>
          <label className="flex flex-col gap-1 text-12 text-meta">
            Note (only you see it)
            <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 80))} placeholder="e.g. Telegram group" className={inputCls} />
          </label>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-12 text-meta">Reward rate</span>
          <RateField id="rate-new" value={rate} onChange={setRate} />
          <Split bps={bps} />
        </div>
        {error && (
          <p role="alert" className="text-12 text-danger">
            {error}
          </p>
        )}
        <div>
          <Button type="submit" size="sm" variant="primary" disabled={busy || bps === null || code.length < 3 || wallet.trim().length < 32}>
            {busy ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Plus size={14} strokeWidth={2} aria-hidden />}
            Add partner
          </Button>
        </div>
      </div>
    </motion.form>
  );
}
