"use client";

/**
 * The post-connect dashboard: scan, summary, filterable table, sticky action
 * bar, and the close flow. Defaults to verified rewards and empty accounts.
 */
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, ChevronLeft, ChevronRight, Layers, ListChecks, RotateCw, Wallet, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useScan, type ScanState } from "@/hooks/useScan";
import { eligible, estimatedSwapProceeds, gaslessQuote, splitCleanup, swapRule } from "@/lib/cleanup";
import { swapJobs } from "@/lib/discover/sweep";
import { rewardJobs, selectedJobs, type Job } from "@/lib/discover/review";
import { refundable, rentResult, type Source } from "@/lib/discover";
import { type Balance } from "@/lib/discover/balances";
import { balanceAmounts, netRewards, rewardTotals } from "@/lib/discover/totals";
import { recoveryRows, toggleSelection, defaultSelection, hasTableActions, protectDestinations, rewardRows, rewardUsd, rowKey, type TableRow, type RewardRow } from "@/lib/discover/selection";
import { fetchPrices } from "@/lib/market";
import { PUMP_AMM_PROGRAM_ID } from "@/lib/pump";
import { sol } from "@/lib/discover/transaction";
import { Rewards, sourceInfo } from "@/components/scan/Rewards";
import { Review } from "@/components/scan/Review";
import { recoveryQuote, type Stranded } from "@/lib/excess";
import { buildRecovery, type Recovery } from "@/lib/discover/stranded";
import { setupRewardAccounts } from "@/lib/discover/rewardFees";
import { ExtraAssets } from "./ExtraAssets";
import { buildAssetAction } from "@/lib/discover/extraAssets";
import { RecoveryPanel } from "@/components/scan/Stranded";
import { Sweep } from "@/components/scan/Sweep";
import { TokenLogo } from "@/components/ui/TokenLogo";
import { ArrowRightLeft, ChevronDown } from "lucide-react";
import { useClose } from "@/hooks/useClose";
import { computeTotals, parseAddress, type ScannedAccount } from "@/lib/scan";
import { makeBatches } from "@/lib/close";
import { FEE_WALLET, GROUP_SWAP_MIN_USD, LAMPORTS_PER_SIGNATURE, PAGE_SIZE, SWAP_LIMIT, SWAP_MIN_USD, WSOL_MINT } from "@/lib/config";
import { formatSol, formatUsd, plural, shortAddress } from "@/lib/format";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { Button } from "@/components/ui/Button";
import { SlideToConfirm } from "@/components/ui/SlideToConfirm";

/** Summary card: icon tile, label, big number, footnote. `hero` gets the cornflower treatment. */
function StatCard({ icon: Icon, label, children, foot, hero = false }: { icon: LucideIcon; label: string; children: ReactNode; foot: ReactNode; hero?: boolean }) {
  return (
    <div
      className={`relative h-full overflow-hidden rounded-2xl border p-4 sm:p-6 shadow-[0_1px_0_rgb(255_255_255/0.04)_inset,0_18px_40px_-24px_rgb(var(--shadow-ink)/0.45)] ${
        hero ? "border-[rgb(100_149_237/0.35)] bg-raised" : "border-line bg-raised"
      }`}
    >
      {hero && <div aria-hidden className="pointer-events-none absolute -right-16 -top-20 size-56 rounded-full bg-accent opacity-[0.14] blur-3xl" />}
      <div className="relative flex items-center gap-3">
        <span
          className={`flex size-9 items-center justify-center rounded-xl border ${
            hero ? "border-[rgb(100_149_237/0.4)] bg-[rgb(100_149_237/0.16)] text-accent-ink" : "border-line bg-overlay text-hi"
          }`}
        >
          <Icon size={18} strokeWidth={1.75} aria-hidden />
        </span>
        <p className="text-14 leading-5 text-mid">{label}</p>
      </div>
      <div className="relative mt-4 sm:mt-5">{children}</div>
      <p className="relative mt-2 text-12 text-meta tnum">{foot}</p>
    </div>
  );
}
import { ScanProgress } from "./ScanProgress";
import { AccountTable, type Sort, type SortKey } from "./AccountTable";
import { type GaslessSelection, GaslessReview } from "./GaslessReview";
import { batchGross, gaslessBatch, pumpRent as sponsoredPumpRent, rewardHint, rewardShortfall, LOW_BALANCE, MAX_SPONSORED, sponsorable, sponsorableSelection } from "@/lib/gasless";
import { claimMethods } from "@/lib/walletBatch";
import { CloseFlow } from "./CloseFlow";
import { ClaimResultView, ResultView } from "./ResultView";
import type { ClaimReceipt } from "@/lib/discover/receipts";

type Filter = "stranded" | "ready" | "rewards" | "all" | "empty" | "burn" | "dust" | "protected" | "nfts" | "cnfts";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "ready", label: "Ready" },
  { key: "rewards", label: "Rewards" },
  { key: "stranded", label: "Stranded SOL" },
  { key: "empty", label: "Empty" },
  { key: "burn", label: "Burn" },
  { key: "nfts", label: "NFTs" },
  { key: "cnfts", label: "cNFTs" },
];

/** NFTs and cNFTs get their own tabs; Protected lists the remaining protected tokens. */
const matches = (a: ScannedAccount, f: Filter) =>
  f === "all"
    ? true
    : f === "ready" ? a.status === "empty"
    : f === "nfts"
      ? a.kind === "nft"
      : f === "cnfts"
        ? a.kind === "cnft"
        : f === "burn"
          ? // Keep the existing Burn entry point. Each row identifies its actual action.
            a.kind === "token" && a.closable && (a.burn || eligible(a))
          : f === "protected"
          ? a.status === "protected" && a.kind === "token"
          : a.status === f;

const statusRank = { empty: 0, dust: 1, protected: 2 } as const;

function sortRows(rows: TableRow[], sort: Sort, prices: Map<string, number>) {
  const dir = sort.dir === "asc" ? 1 : -1;
  const name = (a: TableRow) => a.kind === "stranded" ? "Stranded SOL" : a.kind === "reward" ? sourceInfo(a.source).title : a.symbol || a.mint;
  const rank = (a: TableRow) => a.kind === "stranded" ? -2 : a.kind === "reward" ? -1 : statusRank[a.status];
  const rent = (a: TableRow) => "id" in a ? 0 : a.lamports;
  const value = (a: TableRow) => a.kind === "stranded" ? a.item.excess / 1e9 * (prices.get(WSOL_MINT) ?? 0) : (a.kind === "reward" ? rewardUsd(a.items, prices) : a.valueUsd) ?? -1;
  const by: Record<SortKey, (a: TableRow, b: TableRow) => number> = {
    token: (a, b) => name(a).localeCompare(name(b)),
    balance: (a, b) => "id" in a || "id" in b ? rank(a) - rank(b) : a.uiAmount - b.uiAmount,
    value: (a, b) => value(a) - value(b),
    rent: (a, b) => rent(a) - rent(b),
    status: (a, b) => rank(a) - rank(b),
  };
  return rows.sort((a, b) => by[sort.key](a, b) * dir || rent(b) - rent(a));
}

const fmtSol = (n: number) => formatSol(n);
const fmtRecovery = (n: number) => formatSol(n, 9);

type ClaimDemo = {
  scan: Extract<ScanState, { status: "done" }> & { selected: Set<string> };
  busy: boolean;
  reset: () => void;
  estimate: (closes: ScannedAccount[], swaps: ScannedAccount[], chosen: RewardRow[]) => number;
  onSlide: (closes: ScannedAccount[], swaps: ScannedAccount[], chosen: RewardRow[]) => void;
  onReward: (source: Exclude<Source, "rent">) => void;
  onRecovery: (item: Stranded["items"][number]) => void;
};

/** Both the read-only address preview and the local claim demo disable signing. */
export function Dashboard({ owner: ownerKey, readOnly = false, demo }: {
  owner: PublicKey; readOnly?: boolean; demo?: ClaimDemo;
}) {
  const owner = ownerKey.toBase58();
  const publicKey = useMemo(() => new PublicKey(owner), [owner]);
  const { connection } = useConnection();
  const sample = demo?.scan;
  const { state, scan } = useScan(sample ? null : publicKey);
  const scanState = sample ?? state;
  const close = useClose();
  const wallet = useWallet();
  const canSign = !demo && !readOnly && !!wallet.publicKey?.equals(publicKey);
  const [initialSource] = useState(() => sample || typeof window === "undefined" ? "" :
    parseAddress(new URLSearchParams(window.location.search).get("stranded") ?? "")?.toBase58() ?? "");
  const [panel, setPanel] = useState<"rewards" | "sweep" | "stranded" | "assets" | null>(initialSource ? "stranded" : null);
  useEffect(() => {
    if (sample && new URLSearchParams(window.location.search).get("panel") === "sweep") setPanel("sweep");
  }, [sample]);
  const [receipts, setReceipts] = useState<ClaimReceipt[] | null>(null);
  const [review, setReview] = useState<{ jobs: Job[]; setup?: boolean } | null>(null);
  const [setupDone, setSetupDone] = useState(false);
  const rewards = useMemo(() => scanState.status === "done" ? scanState.rewards : {}, [scanState]);
  const { amounts, partial } = rewardTotals(rewards);
  const hasEarnings = amounts.length > 0;

  const [manual, setSelected] = useState<Set<string> | null>(() => sample ? new Set(sample.selected) : null);
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>({ key: "status", dir: "asc" });
  const [page, setPage] = useState(0);
  const [sponsor, setSponsor] = useState<PublicKey | null>(null);
  const [checkingSponsor, setCheckingSponsor] = useState(false);
  const [gasless, setGasless] = useState<GaslessSelection | null>(null);
  const [balance, setBalance] = useState<number | null>(null);

  const result = scanState.status === "done" ? scanState.result : null;
  // Frozen token accounts can't be burned or closed by anyone but the issuer: not listed.
  const scanned = useMemo(() => (result?.accounts ?? []).filter((a) => !(a.kind === "token" && a.frozen)), [result]);
  const claims = useMemo(() => rewardRows(rewards), [rewards]);
  const recoveries = useMemo(() => recoveryRows(result?.stranded), [result]);
  const signing = claimMethods(wallet.wallet?.adapter, wallet);
  const offerGasless = !!sponsor && canSign && balance !== null && balance < LOW_BALANCE &&
    !!(signing.signTransaction || signing.signAllTransactions);
  const ready = useMemo(() => {
    const rows = offerGasless ? claims.filter(row => gaslessBatch([row], [])) : claims;
    const safe = protectDestinations(publicKey, scanned, rows, rewards);
    const candidates = offerGasless ? safe.filter(a => sponsorable(a) || sponsoredPumpRent(a)) : safe;
    const ids = defaultSelection(candidates, rows, demo ? [] : recoveries);
    // Select a paired claim before its dependent rent when limiting a batch.
    return new Set([...rows.map(row => row.id), ...ids]);
  }, [offerGasless, claims, publicKey, scanned, rewards, recoveries, demo]);
  const readyBatch = useMemo(() => offerGasless ? new Set([...ready].slice(0, MAX_SPONSORED)) : ready,
    [ready, offerGasless]);
  // Late sponsor detection can narrow the default, but never replace the user's own selection.
  const selected = manual ?? readyBatch;
  const withdrawals = recoveries.filter(row => selected.has(row.id)).map(row => row.item);
  const chosen = useMemo(() => claims.filter((r) => selected.has(r.id)), [claims, selected]);
  const chosenItems = netRewards(chosen.flatMap((r) => r.items));
  const chosenAmounts = balanceAmounts(chosenItems);
  const accounts = useMemo(() => protectDestinations(publicKey, scanned, chosen, rewards), [publicKey, scanned, chosen, rewards]);
  const pumpRent: Partial<Record<Source, string>> = {};
  for (const a of refundable(accounts)) {
    if (a.kind === "pump") pumpRent[a.programId === PUMP_AMM_PROGRAM_ID ? "swap" : "pump"] = sol(a.lamports);
  }
  const [prices, setPrices] = useState(new Map<string, number>());
  useEffect(() => {
    if (!result) return;
    let current = true;
    const known = new Map<string, number>();
    if (result.solPriceUsd) known.set(WSOL_MINT, result.solPriceUsd);
    for (const a of scanned) if (a.priceUsd) known.set(a.mint, a.priceUsd);
    setPrices(known);
    const missing = claims.flatMap((r) => r.items.map((i) => i.mint ?? WSOL_MINT)).filter((m) => !known.has(m));
    if (!sample && missing.length) void fetchPrices(missing).then((extra) => {
      if (current) setPrices(new Map([...known, ...extra]));
    });
    return () => { current = false; };
  }, [scanned, claims, result, sample]);

  useEffect(() => {
    if (sample || !result) return;
    setSelected(null);
    setFilter(result.stranded?.items.length ? "all" : claims.length ? "ready" : result.totals.closable > 0 ? "empty" : "all");
    setPage(0);
  }, [result, scanned, claims, sample, recoveries]);

  // A reserved destination must not silently become selected again after a claim is unticked.
  useEffect(() => {
    if (!manual) return;
    const reserved = accounts.filter((a) => !a.closable && selected.has(a.address));
    if (reserved.length) setSelected((prev) => {
      const next = new Set(prev);
      for (const a of reserved) next.delete(a.address);
      return next;
    });
  }, [accounts, selected, manual]);

  // Wallet SOL balance, for the "insufficient SOL for network fees" state.
  useEffect(() => {
    setBalance(null);
    setSponsor(null);
    setCheckingSponsor(false);
    if (sample || !publicKey || !result) return;
    setCheckingSponsor(canSign);
    let live = true;
    connection
      .getBalance(publicKey, "confirmed")
      .then(async (b) => {
        if (!live) return;
        setBalance(b);
        const address = process.env.NEXT_PUBLIC_SPONSOR_ADDRESS;
        if (!canSign || b >= LOW_BALANCE || !address) return;
        const res = await fetch("/api/gasless", { cache: "no-store", signal: AbortSignal.timeout(5000) }).catch(() => null);
        const data = res?.ok ? await res.json().catch(() => null) : null;
        if (live && data?.sponsor === address) setSponsor(parseAddress(address));
      })
      .catch(() => live && setBalance(null))
      .finally(() => { if (live) setCheckingSponsor(false); });
    return () => {
      live = false;
    };
  }, [connection, publicKey, result, sample, canSign]);

  const filtered = useMemo(() => {
    if (filter === "ready") return sortRows([...accounts, ...claims, ...recoveries].filter(r => ready.has(rowKey(r))), sort, prices);
    const rows: TableRow[] = accounts.filter((a) => matches(a, filter));
    if (filter === "all" || filter === "rewards") rows.push(...claims);
    if (filter === "all" || filter === "stranded") rows.push(...recoveries);
    return sortRows(rows, sort, prices);
  }, [accounts, claims, recoveries, ready, filter, sort, prices]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  useEffect(() => setPage((current) => Math.min(current, pageCount - 1)), [pageCount]);
  const pageRows = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: accounts.length + claims.length + recoveries.length, stranded: recoveries.length, rewards: claims.length, ready: claims.length, empty: 0, burn: 0, dust: 0, protected: 0, nfts: 0, cnfts: 0 };
    for (const a of accounts) {
      if (a.kind === "token" && a.closable && (a.burn || eligible(a))) c.burn++;
      if (a.kind === "nft") c.nfts++;
      else if (a.kind === "cnft") c.cnfts++;
      else if (a.status === "empty") c.empty++;
      else if (a.status === "dust") c.dust++;
      else c.protected++;
    }
    c.ready = ready.size;
    return c;
  }, [accounts, claims, recoveries, ready]);

  const selectedAccounts = useMemo(() => accounts.filter((a) => a.closable && selected.has(a.address)), [accounts, selected]);
  const { swaps, closes, skipped } = useMemo(() => splitCleanup(selectedAccounts), [selectedAccounts]);
  const waiting = skipped.find(eligible);
  const selection = useMemo(() => computeTotals([...closes, ...swaps], selected), [closes, swaps, selected]);
  const available = useMemo(() => accounts.filter(eligible), [accounts]);
  const batchCount = useMemo(() => makeBatches(closes).length + swaps.length * 2, [closes, swaps]);
  const swapCount = swaps.length;
  const overLimit = swapCount > SWAP_LIMIT;
  const swapEstimate = estimatedSwapProceeds(swaps, result?.solPriceUsd);
  // Rough lower bound before simulation: one signature per batch.
  const nativeRewards = chosenItems.reduce((sum, item) => sum + (item.mint ? 0 : Number(item.lamports ?? 0n)), 0);
  const tokenRewards = balanceAmounts(chosenItems.filter((item) => item.mint));
  const sharedClaim = closes.some((a) => a.pump?.cashbackLamports);
  const minNetworkFee = (batchCount + chosen.length - Number(sharedClaim)) * LAMPORTS_PER_SIGNATURE;
  const eligibleEmpty = offerGasless ? accounts.filter(a => sponsorable(a) || (sponsoredPumpRent(a) && !a.pump?.cashbackLamports)).sort((a, b) => b.lamports - a.lamports).slice(0, MAX_SPONSORED) : [];
  // Keep the standalone Refundable rent amount in sync with its actual batch.
  const rent = rentResult(offerGasless ? eligibleEmpty : accounts.filter(a => !a.pump?.cashbackLamports));
  const itemCount = selection.closable + chosen.length + withdrawals.length;
  const recovery = itemCount === 1 && !selectedAccounts.length && !chosen.length ? withdrawals[0] : undefined;
  const sponsoredBatch = offerGasless && !recovery && !swaps.length && !skipped.length
    ? gaslessBatch(chosen, selectedAccounts, withdrawals) : null;
  const gaslessReady = !!sponsoredBatch || (offerGasless && !chosen.length && !swaps.length && !skipped.length &&
    (!!recovery || (!withdrawals.length && sponsorableSelection(selectedAccounts))));
  const sponsoredGross = sponsoredBatch ? batchGross(sponsoredBatch) : recovery?.excess ?? selection.reclaimableLamports;
  const gap = sponsoredBatch?.rewards.length ? rewardShortfall(sponsoredGross) : 0;
  const recoveredNet = withdrawals.reduce((sum, item) => sum + Number(recoveryQuote(item.excess).net) - LAMPORTS_PER_SIGNATURE, 0);
  const summary = [
    chosen.length && plural(chosen.length, "claim"),
    selection.closable && plural(selection.closable, "account"),
    withdrawals.length && plural(withdrawals.length, "SOL recovery", "SOL recoveries"),
  ].filter(Boolean).join(" · ");
  const hasUsdcDust = offerGasless && accounts.some(a => a.burn && sponsorableSelection([a]));
  const estimatedSol = gaslessReady ? gaslessQuote(sponsoredGross).net
    : recovery ? Math.max(0, Number(recoveryQuote(recovery.excess).net) - LAMPORTS_PER_SIGNATURE)
    : demo ? demo.estimate(closes, swaps, chosen) : Math.max(0, selection.netLamports + recoveredNet + nativeRewards + (swapEstimate ?? 0) - minNetworkFee);
  const hasActions = recoveries.length > 0 || hasTableActions(accounts, claims);
  const hasSelection = itemCount > 0;
  const slideLabel = !hasSelection ? "Select accounts to claim"
    : sponsoredBatch ? "Slide to review gasless claim"
    : gaslessReady ? "Slide to review gasless cleanup"
    : recovery ? "Slide to review recovery"
    : demo ? `Slide to claim ${formatSol(estimatedSol)} SOL`
    : selection.burns || chosen.length || withdrawals.length || (swapCount && closes.length) ? "Slide to review selection"
    : swapCount ? `Slide to review ${plural(swapCount, "swap")}`
    : `Slide to claim ${formatSol(estimatedSol)} SOL`;
  const rewardsOnly = !demo && !withdrawals.length && !sponsoredBatch && chosen.length > 0 && selection.closable === 0;
  const separateAmounts = rewardsOnly ? chosenAmounts : tokenRewards;
  const chosenValue = rewardUsd(chosenItems, prices);
  const recoveryBlocked = canSign && (balance === null || (balance < LOW_BALANCE && !offerGasless));
  const insufficientSol = recovery ? recoveryBlocked : hasSelection && canSign &&
    (checkingSponsor || (balance !== null && balance < LOW_BALANCE && !gaslessReady));
  const gaslessHint = checkingSponsor ? "Checking gasless availability…"
    : balance === null ? "Couldn’t check your SOL balance. Rescan to try again."
    : !sponsor ? "Gasless cleanup unavailable. Rescan or add SOL for network fees."
    : !offerGasless ? "Gasless cleanup requires a wallet that supports signing before submission."
    : selectedAccounts.length + chosen.length + withdrawals.length > MAX_SPONSORED ? `Select up to ${MAX_SPONSORED} accounts for gasless cleanup.`
    : selection.burns ? "This selection includes burns that can’t join a gasless claim."
    : "Some selected actions need a funded wallet.";

  const toggle = useCallback((address: string) => {
    setSelected(current => {
      const prev = current ?? readyBatch;
      if (!demo) return toggleSelection(prev, address);
      if (address.startsWith("stranded:")) return new Set(prev.has(address) ? [] : [address]);
      return toggleSelection(new Set([...prev].filter(id => !id.startsWith("stranded:"))), address);
    });
  }, [demo, readyBatch]);

  const visible = new Set(pageRows.map(rowKey));
  const pageIds = [...ready].filter(id => visible.has(id)).slice(0, offerGasless ? MAX_SPONSORED : undefined);
  function togglePage(select: boolean) {
    setSelected(current => {
      const next = new Set(current ?? readyBatch);
      for (const id of pageIds) {
        if (!select) next.delete(id);
        else {
          const other = id.startsWith("stranded:") ? id.slice("stranded:".length) : "stranded:" + id;
          if (offerGasless && next.size >= MAX_SPONSORED && !next.has(other)) continue;
          next.delete(other);
          next.add(id);
        }
      }
      return next;
    });
  }

  const onSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "token" ? "asc" : "desc" }));

  const busy = !!gasless || !!demo?.busy || !!review || (close.state.status !== "idle" && close.state.status !== "done" && close.state.status !== "error");
  const sliderKey = useMemo(() => ({ owner, selected, gaslessReady, status: close.state.status, swapCount }),
    [owner, selected, gaslessReady, close.state.status, swapCount]);
  const reviewDisabled = (!demo && !canSign) || !hasSelection || busy || insufficientSol || overLimit;
  function reviewRecovery(item: Recovery) {
    if (recoveryBlocked || !canSign || busy || result?.owner !== owner) return;
    if (offerGasless) return setGasless(item);
    setReview({ jobs: [{ label: "Recover stranded SOL", build: ref => buildRecovery(connection, publicKey, item, ref) }] });
  }

  function reviewSelected() {
    if (!result || busy || !hasSelection || insufficientSol || overLimit) return;
    if (recovery) return demo ? demo.onRecovery(recovery) : reviewRecovery(recovery);
    if (demo) return demo.onSlide(closes, swaps, chosen);
    if (!canSign) return;
    if (gaslessReady) return setGasless(sponsoredBatch ?? selectedAccounts);
    if (!chosen.length && !swaps.length && !withdrawals.length) return void close.prepare(closes);
    const jobs = [...selectedJobs(connection, publicKey, result, chosen, closes, true),
      ...withdrawals.map<Job>(item => ({ label: "Recover stranded SOL", build: ref => buildRecovery(connection, publicKey, item, ref) })),
      ...swapJobs(connection, publicKey, swaps, result.solPriceUsd)];
    setReview({ jobs });
  }
  function reviewRewards(source: Source, items: Balance[]) {
    if (demo) {
      if (busy) return;
      if (source === "rent") return demo.onSlide(refundable(accounts.filter((a) => !a.pump?.cashbackLamports)), [], []);
      return demo.onReward(source);
    }
    if (!canSign || !result || busy) return;
    if (source === "rent" && offerGasless) {
      if (eligibleEmpty.length) setGasless(gaslessBatch([], eligibleEmpty) ?? eligibleEmpty);
      return;
    }
    if (offerGasless) {
      const reward = gaslessBatch([{ source, items }], []);
      if (reward) return setGasless(reward);
    }
    const jobs = rewardJobs(connection, publicKey, source, items, { ...result, accounts });
    if (jobs.length) setReview({ jobs });
  }
  const rescan = () => {
    setReceipts(null);
    setPanel(null);
    close.reset();
    void scan();
  };

  // --- Result screen replaces the table after execution -------------------
  if (receipts) {
    return (
      <div className="pt-8">
        <ClaimResultView owner={owner} receipts={receipts} solPriceUsd={result?.solPriceUsd ?? null} onRescan={rescan} />
      </div>
    );
  }
  if (close.state.status === "done") {
    return (
      <div className="pt-8">
        <ResultView outcomes={close.state.outcomes} plan={close.state.plan} solPriceUsd={result?.solPriceUsd ?? null} onRescan={rescan} />
      </div>
    );
  }

  return (
    <div className="pt-8">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="heading text-32 font-medium text-hi">Token accounts</h1>
          <p className="mt-2 font-mono text-14 text-mid">
            {demo ? "Claim demo · Sample data only · No wallet needed" : shortAddress(owner, 6)}
            {!demo && result && <span className="text-meta"> · scanned {new Date(result.scannedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
          </p>
        </div>
        <Button onClick={demo ? demo.reset : () => void scan()} disabled={scanState.status === "scanning" || busy}>
          <RotateCw size={16} strokeWidth={1.5} className={scanState.status === "scanning" ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden />
          {demo ? "Reset demo" : "Rescan"}
        </Button>
      </div>

      {canSign && owner === FEE_WALLET && (
        <details className="mt-5 rounded-2xl border border-line bg-raised p-5 text-14 text-mid">
          <summary className="cursor-pointer font-medium text-hi">Set up reward fee accounts</summary>
          <p className="mt-3">Open missing USDC, RAY and wSOL accounts together, or enter one other mint. This wallet pays the account deposits and network fee.</p>
          <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            const mint = String(new FormData(event.currentTarget).get("mint") ?? "");
            setSetupDone(false);
            setReview({ setup: true, jobs: [{ label: "Open reward fee accounts", build: () => setupRewardAccounts(connection, publicKey, mint) }] });
          }}>
            <input name="mint" aria-label="Optional token mint" placeholder="Optional token mint" autoComplete="off"
              className="min-w-0 flex-1 rounded-xl border border-line bg-base px-3 py-2 font-mono" />
            <Button type="submit" disabled={busy}>Review setup</Button>
          </form>
          {setupDone && <p role="status" className="mt-2">Receiving accounts confirmed.</p>}
        </details>
      )}

      {/* Scan / error states */}
      <div className="mt-8" aria-live="polite">
        {scanState.status === "scanning" && <ScanProgress progress={scanState.progress} address={owner} />}
        {scanState.status === "error" && (
          <div role="alert" className="flex flex-col gap-4 rounded-2xl border border-line bg-raised p-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex gap-3">
              <AlertTriangle size={16} strokeWidth={1.5} className="mt-1 shrink-0 text-danger" aria-hidden />
              <div>
                <p className="text-16 text-hi">The scan didn't finish</p>
                <p className="text-14 text-mid">{scanState.message}.</p>
              </div>
            </div>
            <Button onClick={() => void scan()}>Try again</Button>
          </div>
        )}
      </div>

      {result && (
        <>
          {/* Summary */}
          <section aria-label="Summary" className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-[1.35fr_1fr_1fr]">
            {/* Include native rewards once. Other assets keep their payout units. */}
            <div className="col-span-2 lg:col-span-1">
              <StatCard
                hero
                icon={Wallet}
                label={gap ? "Below gasless minimum" : rewardsOnly ? "Net rewards" : swapCount || chosen.length || (recovery && !gaslessReady) ? "Estimated SOL return" : "You'll receive"}
                foot={demo && chosen.length && !selection.closable ? "Simulated rewards" : rewardsOnly ? (chosenValue !== null ? `≈ ${formatUsd(chosenValue)} before network fees` : "Before network fees and account deposits") :
                  <>
                    {result.solPriceUsd ? `≈ ${formatUsd((estimatedSol / 1e9) * result.solPriceUsd)}` : ""}
                    {chosen.length > 0 && !sponsoredBatch && <span className="mt-1 block text-14 text-accent-ink [overflow-wrap:anywhere]">{nativeRewards > 0 && "Includes " + sol(nativeRewards) + " in rewards"}{tokenRewards.length > 0 && " + " + tokenRewards.join(" + ")}</span>}
                  </>
                }
              >
                {rewardsOnly ? (
                  <p className="font-mono text-20 leading-snug text-accent-ink [overflow-wrap:anywhere]">{chosenAmounts.join(" + ")}</p>
                ) : <p className={`font-mono leading-none text-accent-ink ${sponsoredBatch ? "text-[24px]" : "text-48"}`}>
                  <AnimatedNumber value={estimatedSol} format={sponsoredBatch ? fmtRecovery : fmtSol} />
                  <span className="ml-2 text-16 text-accent-dim">SOL</span>
                </p>}
              </StatCard>
            </div>
            <StatCard
              icon={ListChecks}
              label={recovery ? "Selected to recover" : chosen.length ? "Selected to claim" : "Selected to close"}
              foot={
                <>
                  {recovery ? "Stranded SOL · Account stays open" : withdrawals.length ? summary : chosen.length && !selection.closable ? "Reward claims" : `${chosen.length ? plural(chosen.length, "claim") + " · " + plural(selection.closable, "account") + " · " : ""}${formatSol(selection.reclaimableLamports)} SOL rent`}
                  {swapCount > 0 ? ` · ${plural(swapCount, "swap")}` : ""}
                  {selection.burns > 0 ? ` · ${plural(selection.burns, "burn")}` : ""}
                </>
              }
            >
              <p className="font-mono text-32 leading-none text-hi">
                <AnimatedNumber value={itemCount} format={(n) => Math.round(n).toLocaleString("en-US")} />
              </p>
            </StatCard>
            <StatCard
              icon={Layers}
              label="Accounts found"
              foot={
                <>
                  {counts.empty.toLocaleString("en-US")} empty · {(counts.burn - available.length).toLocaleString("en-US")} to burn{available.length ? ` · ${available.length} to swap` : ""}{counts.nfts + counts.cnfts > 0 ? ` · ${(counts.nfts + counts.cnfts).toLocaleString("en-US")} NFTs` : ""}
                </>
              }
            >
              <p className="font-mono text-32 leading-none text-hi">
                <AnimatedNumber value={accounts.length} format={(n) => Math.round(n).toLocaleString("en-US")} />
              </p>
            </StatCard>
          </section>

          {offerGasless && (ready.size > 0 || hasUsdcDust) && (
            <section aria-label="Gasless cleanup" className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-accent/30 bg-raised p-5">
              <div className="min-w-0 flex-1 basis-64">
                <h2 className="text-16 font-medium text-hi">Gasless cleanup</h2>
                <p className="mt-1 text-14 text-mid">Combine eligible rent, Pump.fun SOL rewards and stranded SOL in one transaction.
                  SolCleanup covers the network fee and deducts a service fee from recovered SOL. Select up to {MAX_SPONSORED} items.
                  {hasUsdcDust && " Review small USDC burns separately."}</p>
              </div>
              {readyBatch.size > 0 && !gaslessReady && <Button disabled={busy} onClick={() => {
                setSelected(readyBatch);
                setFilter("ready");
                setPage(0);
                setPanel(null);
              }}>Select gasless items</Button>}
            </section>
          )}

          <section aria-label="Wallet actions" className="mt-5 overflow-hidden rounded-2xl border border-line bg-raised">
            <div className="grid divide-y divide-line md:grid-cols-2 md:divide-x md:divide-y-0">
              <button type="button" aria-expanded={panel === "rewards"} aria-controls="wallet-rewards" disabled={busy}
                onClick={() => setPanel(panel === "rewards" ? null : "rewards")}
                className="flex min-w-0 items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-overlay aria-expanded:bg-overlay sm:px-6">
                <span className="flex shrink-0 -space-x-2" aria-hidden>
                  {["pump.webp", "raydium.png", "meteora.png", "orca.png"].map((icon) => (
                    <span className="rounded-full ring-2 ring-raised" key={icon}><TokenLogo src={"/protocols/" + icon} label="" size={26} /></span>
                  ))}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-16 font-medium text-hi">Rewards</span>
                  <span className={`block text-14 [overflow-wrap:anywhere] ${hasEarnings ? "font-mono text-accent-ink" : "text-mid"}`}>
                    {hasEarnings ? amounts.join(" + ") : rent.items.length ? `${rent.items[0]!.amount} refundable rent` : partial ? "Some checks unavailable" : "No unclaimed rewards"}
                    {!!rewards.stake?.items.length && " · Inactive stake available"}
                  </span>
                </span>
                <ChevronDown size={17} className={panel === "rewards" ? "rotate-180" : ""} aria-hidden />
              </button>
              <button type="button" aria-expanded={panel === "sweep"} aria-controls="wallet-sweep" disabled={busy}
                onClick={() => setPanel(panel === "sweep" ? null : "sweep")}
                className="flex min-w-0 items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-overlay aria-expanded:bg-overlay sm:px-6">
                <ArrowRightLeft size={22} strokeWidth={1.6} className="shrink-0 text-accent-ink" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-16 font-medium text-hi">Sweep &amp; Swap</span>
                  <span className="block text-14 text-mid">{available.length ? `${plural(available.length, "eligible balance")} · ${formatUsd(available.reduce((total, a) => total + a.valueUsd!, 0))}` : `From $${SWAP_MIN_USD} each or $${GROUP_SWAP_MIN_USD} each in a group`}</span>
                </span>
                <ChevronDown size={17} className={panel === "sweep" ? "rotate-180" : ""} aria-hidden />
              </button>
            </div>
            <div id="wallet-rewards" hidden={panel !== "rewards"} className="border-t border-line px-5 sm:px-6">
              <div className="flex flex-wrap items-center justify-between gap-3 py-4">
                <p className="text-14 text-mid">{demo ? "Sample payouts are shown in SOL. " : partial ? "Some checks were incomplete. " : ""}Rewards below are before fees. Your selection shows the estimated net payout.</p>
                {chosen.length > 0 && (canSign || demo) && <Button variant="primary" disabled={busy || insufficientSol || overLimit}
                  onClick={reviewSelected}>Review selection</Button>}
              </div>
              <Rewards results={{ ...rewards, rent }} pumpRent={pumpRent} prices={prices} canReview={!checkingSponsor && (canSign || !!demo)} review={reviewRewards} />
            </div>
            <div id="wallet-sweep" hidden={panel !== "sweep"} className="border-t border-line px-5 sm:px-6">
              <Sweep scan={{ ...result, accounts }} canReview={canSign || !!demo} status=""
                addToDemo={demo ? (rows) => {
                  setSelected((prev) => new Set([...(prev ?? readyBatch), ...rows.map((a) => a.address)]));
                  setFilter("all");
                  setPage(0);
                  setPanel(null);
                } : undefined}
                review={(rows) => {
                  if (busy || !rows.length) return;
                  if (demo) return demo.onSlide([], rows, []);
                  if (canSign) setReview({ jobs: swapJobs(connection, publicKey, rows, result.solPriceUsd) });
                }} />
            </div>
          </section>

          {result.stranded && (
            <RecoveryPanel key={result.scannedAt} data={result.stranded} initial={initialSource} demo={demo?.onRecovery}
              open={panel === "stranded"} toggle={() => setPanel(panel === "stranded" ? null : "stranded")}
              busy={busy} sponsored={offerGasless} blocked={recoveryBlocked ? gaslessHint : undefined}
              review={reviewRecovery} />
          )}

          {!demo && result.owner === owner && <ExtraAssets key={owner + result.scannedAt} owner={owner}
            open={panel === "assets"} toggle={() => setPanel(panel === "assets" ? null : "assets")}
            busy={busy} canSign={canSign} review={asset => {
              if (!canSign || busy || result.owner !== owner) return;
              setReview({ jobs: [{ label: asset.market ? "Close OpenOrders" : "Burn one Core NFT",
                build: ref => buildAssetAction(connection, publicKey, asset, ref) }] });
            }} />}

          {/* Empty-state messaging */}
          {!panel && !result.stranded?.items.length && !claims.length && accounts.length === 0 && (
            <div className="mt-8 rounded-2xl border border-line bg-raised p-8 text-center">
              <p className="text-16 text-hi">This wallet has no token accounts</p>
              <p className="mt-2 text-14 text-mid">The SPL and Token-2022 scan found no accounts. Other assets are listed separately.</p>
            </div>
          )}
          {!panel && !result.stranded?.items.length && accounts.length > 0 && !hasActions && (
            <div className="mt-8 rounded-2xl border border-line bg-raised p-6">
              <p className="text-16 text-hi">No empty token accounts to close</p>
              <p className="mt-2 max-w-[640px] text-14 text-mid">
                None of this wallet's {plural(accounts.length, "token account")} are both empty and safe to close. Accounts with a balance, NFTs, LP and staking tokens, and frozen accounts are left alone.
              </p>
            </div>
          )}

          {!panel && counts.all > 0 && (
            <>
              {/* Toolbar */}
              <div className="mt-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div role="group" aria-label="Filter accounts" className="flex flex-wrap gap-2">
                  {FILTERS.filter((f) => f.key === "stranded" ? counts.stranded > 0 : (claims.length || recoveries.length) || (f.key !== "ready" && f.key !== "rewards")).map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      aria-pressed={filter === f.key}
                      onClick={() => {
                        setFilter(f.key);
                        setPage(0);
                      }}
                      className={`lift inline-flex h-8 items-center gap-2 rounded-lg border px-3 text-14 ${filter === f.key ? "border-line-hover bg-overlay text-hi" : "border-line bg-transparent text-mid hover:text-hi"}`}
                    >
                      {f.label}
                      <span className="font-mono text-12 text-meta tnum">{counts[f.key].toLocaleString("en-US")}</span>
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2 text-14">
                  <Button size="sm" variant="ghost" disabled={busy || counts.ready === 0} onClick={() => setSelected(readyBatch)}>
                    {readyBatch.size < ready.size ? `Select ${readyBatch.size} ready` : claims.length || recoveries.length ? "Select all ready" : "Select all empty"}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy || selected.size === 0} onClick={() => setSelected(new Set())}>
                    Clear
                  </Button>
                </div>
              </div>

              {pageRows.some(r => r.kind === "stranded") && (
                <p className="mt-3 text-14 text-mid">Stranded SOL keeps your tokens. Closing the same account already returns its excess, so you can choose only one of those two actions.</p>
              )}
              {!demo && accounts.some(a => a.reasons.includes("Needed for selected rewards")) && (
                <p className="mt-3 text-14 text-mid">Accounts needed to receive selected rewards will stay open. Their rent is excluded.</p>
              )}
              {(filter === "burn" || swapCount > 0 || waiting) && (
                <p className="mt-3 text-14 text-mid">{swapRule} If no route is available, the tokens stay in your wallet.</p>
              )}
              <div className="mt-4">
                {pageRows.length > 0 ? (
                  <AccountTable
                    rows={pageRows}
                    prices={prices}
                    selected={selected}
                    onToggle={toggle}
                    pageIds={pageIds}
                    onTogglePage={togglePage}
                    sort={sort}
                    onSort={onSort}
                    animationKey={`${result.scannedAt}-${filter}-${page}`}
                    disabled={busy}
                  />
                ) : (
                  <p className="rounded-2xl border border-line bg-raised p-8 text-center text-14 text-mid">No accounts in this filter</p>
                )}
              </div>

              {pageCount > 1 && (
                <nav aria-label="Pagination" className="mt-4 flex items-center justify-between text-14 text-mid">
                  <span className="font-mono text-12 tnum">
                    {(page * PAGE_SIZE + 1).toLocaleString("en-US")}–{Math.min(filtered.length, (page + 1) * PAGE_SIZE).toLocaleString("en-US")} of {filtered.length.toLocaleString("en-US")}
                  </span>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} aria-label="Previous page">
                      <ChevronLeft size={16} strokeWidth={1.5} aria-hidden />
                    </Button>
                    <span className="inline-flex items-center font-mono text-12 tnum">
                      {page + 1} / {pageCount}
                    </span>
                    <Button size="sm" onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))} disabled={page >= pageCount - 1} aria-label="Next page">
                      <ChevronRight size={16} strokeWidth={1.5} aria-hidden />
                    </Button>
                  </div>
                </nav>
              )}
            </>
          )}
        </>
      )}

      {/* Sticky action bar */}
      <AnimatePresence>
        {!gasless && !review && !panel && result && hasActions && (
          <motion.div
            initial={{ y: 120, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 120, opacity: 0 }}
            transition={{ type: "spring", stiffness: 260, damping: 30 }}
            className="fixed inset-x-0 bottom-[var(--tabbar-space)] z-40 px-4 pb-[max(16px,env(safe-area-inset-bottom))] max-md:pb-2"
          >
            <div className="mx-auto flex max-w-[960px] flex-col gap-3 rounded-3xl border border-line bg-[var(--frame)] p-3 shadow-[inset_0_1px_0_var(--frame-highlight),0_24px_48px_-20px_rgb(var(--shadow-ink)/0.45)] backdrop-blur-xl sm:flex-row sm:items-center sm:gap-6 sm:pl-6">
              <div className="min-w-0 flex-1" aria-live="polite">
                {waiting && <p className="text-12 text-warn">{waiting.symbol || shortAddress(waiting.mint)} stays in your wallet. Select another balance worth at least ${GROUP_SWAP_MIN_USD} to swap both.</p>}
                {overLimit && <p className="text-12 text-warn">Select up to {SWAP_LIMIT} swaps at a time.</p>}
                {swapCount > 0 && swapEstimate === null && !demo && <p className="text-12 text-warn">Swap proceeds will appear at review.</p>}
                {separateAmounts.length > 0 && <p className="truncate font-mono text-14 text-accent-ink" title={separateAmounts.join(" + ")}>{separateAmounts.join(" + ")}</p>}
                {!rewardsOnly && <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-14 text-mid">{gap ? "Below gasless minimum" : swapCount || chosen.length || (recovery && !gaslessReady) ? "Estimated return" : "You get"}</span>
                  <span className="font-mono text-20 text-accent-ink tnum">
                    <AnimatedNumber value={estimatedSol} format={recovery || sponsoredBatch ? fmtRecovery : fmtSol} />
                  </span>
                  <span className="text-14 text-accent-dim">SOL</span>
                </p>}
                <p className="mt-0.5 text-12 text-meta tnum">
                  {recovery ? "Stranded SOL · No burn" : summary || "0 selected"}
                  {swapCount > 0 && <span className="text-accent-ink"> · {plural(swapCount, "swap")} to review</span>}
                  {selection.burns > 0 && <span className="text-warn"> · burns {selection.burns} {selection.burns === 1 ? "token" : "tokens"}</span>}
                  {gaslessReady && !gap && <span className="text-accent-ink"> · network fee covered</span>}
                  {demo ? " · Demo" : readOnly && " · read-only preview"}
                </p>
                {gap > 0 && <p className="mt-1 text-12 text-warn">{rewardHint(gap)}</p>}
                {insufficientSol && canSign && <p className="mt-1 text-12 text-warn">{gaslessHint}
                  {offerGasless && readyBatch.size > 0 && !gaslessReady && <>{" "}
                    <button type="button" disabled={busy} className="font-medium text-accent-ink underline underline-offset-2"
                      onClick={() => setSelected(readyBatch)}>Select {readyBatch.size} gasless {readyBatch.size === 1 ? "item" : "items"}</button>
                  </>}
                </p>}
                {!demo && !readOnly && selection.feeLamports > 0 && !selection.burns && !swapCount && !chosen.length && !gaslessReady && (
                  <p className="mt-1 text-12 text-mid">
                    Service fee included.{" "}
                    <a href="/docs#fees" target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-2">View fees in Docs</a>
                  </p>
                )}
              </div>
              {gap > 0 ? (
                <Button size="lg" className="w-full sm:w-[340px]" disabled={reviewDisabled} onClick={reviewSelected}>
                  Check eligibility
                </Button>
              ) : (
                <SlideToConfirm
                  className="w-full sm:w-[340px]"
                  label={slideLabel}
                  disabled={reviewDisabled}
                  resetKey={sliderKey}
                  onConfirm={reviewSelected}
                />
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {gasless && sponsor && canSign && <GaslessReview owner={publicKey} sponsor={sponsor} selection={gasless}
        onClose={(refresh) => {
          setGasless(null);
          if (refresh) rescan();
        }}
        onComplete={(receipt) => {
          setGasless(null);
          setReceipts([receipt]);
          window.scrollTo({ top: 0, behavior: "instant" });
        }}
      />}
      {review && <Review target={owner} jobs={review.jobs}
        onComplete={(completed) => {
          setReview(null);
          if (review.setup) {
            setSetupDone(true);
            rescan();
            return;
          }
          setReceipts(completed);
          window.scrollTo({ top: 0, behavior: "instant" });
        }}
        finish={(refresh) => {
          setReview(null);
          if (refresh) rescan();
        }}
      />}
      <CloseFlow
        feeReview={close.feeReview}
        state={close.state}
        owner={owner}
        solPriceUsd={result?.solPriceUsd ?? null}
        onConfirm={(plan) => void close.execute(plan)}
        onCancel={close.reset}
        onDeselect={(addresses) =>
          setSelected((prev) => {
            const next = new Set(prev ?? readyBatch);
            for (const a of addresses) next.delete(a);
            return next;
          })
        }
      />
    </div>
  );
}
