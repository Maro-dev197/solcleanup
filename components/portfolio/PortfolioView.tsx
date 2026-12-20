"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useEffect, useState } from "react";
import { WSOL_MINT } from "@/lib/config";
import { recentActivity } from "@/lib/portfolioSession";
import { loadClaimDetails } from "@/lib/portfolio";
import { mergeClaims, type PortfolioClaim } from "@/lib/portfolioActivity";
import { fetchPrices } from "@/lib/market";
import { ConnectButton } from "@/components/ui/ConnectButton";
import { ActivityView } from "./ActivityView";

const snapshots = new Map<string, PortfolioClaim[]>();

export function PortfolioView() {
  const { publicKey } = useWallet();
  const [preview, setPreview] = useState("");
  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;
    const address = new URLSearchParams(window.location.search).get("wallet");
    if (address) {
      try {
        setPreview(new PublicKey(address).toBase58());
      } catch {
        setPreview("");
      }
    }
  }, []);
  const wallet = preview || publicKey?.toBase58();
  return (
    <section className="mx-auto w-full max-w-[1200px] px-4 sm:px-6">
      {preview && (
        <p className="mb-4 break-all text-14 text-meta">
          Read-only preview · {preview} · <a href="/portfolio" className="text-accent-ink">Exit preview</a>
        </p>
      )}
      {wallet ? (
        <Connected key={wallet} wallet={wallet} />
      ) : (
        <div className="rounded-3xl border border-line bg-raised p-8">
          <h1 className="heading text-32 font-medium">Portfolio</h1>
          <p className="my-5 max-w-lg text-mid">
            Connect your wallet to see your claims, burns, rewards, swaps and recovered SOL.
          </p>
          <ConnectButton variant="primary" />
        </div>
      )}
    </section>
  );
}

function Connected({ wallet }: { wallet: string }) {
  const [claims, setClaims] = useState(() => snapshots.get(wallet));
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [price, setPrice] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    void fetchPrices([WSOL_MINT])
      .then((prices) => {
        if (live) setPrice(prices.get(WSOL_MINT) ?? null);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function show(rows: PortfolioClaim[]) {
      if (signal.aborted) return;
      const merged = mergeClaims(snapshots.get(wallet) ?? [], rows);
      if (snapshots.size >= 6 && !snapshots.has(wallet)) snapshots.delete(snapshots.keys().next().value!);
      snapshots.set(wallet, merged);
      setClaims(merged);
    }
    async function read(view: "quick" | "refresh" | "rewards") {
      const url = "/api/portfolio?wallet=" + encodeURIComponent(wallet) + "&view=" + view;
      const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(view === "rewards" ? 26000 : 14500)]) });
      const body = (await response.json()) as { claims?: PortfolioClaim[]; refresh?: boolean; partial?: boolean };
      if (!response.ok || !Array.isArray(body.claims)) throw new Error("Incomplete claim history");
      signal.throwIfAborted();
      if (view !== "rewards" || body.claims.length) show(body.claims);
      return body;
    }
    async function load() {
      setBusy(true);
      setNotice("");
      const issues = new Set<string>();
      const extra = read("rewards").catch(() => issues.add("token rewards"));
      try {
        const first = await read("quick");
        // Start the live delta and metadata independently. Neither gates the first paint.
        const latest = first.refresh ? read("refresh").catch(() => undefined) : Promise.resolve(first);
        const fill = async () => {
          const rows = snapshots.get(wallet) ?? [];
          await loadClaimDetails(wallet, rows, signal, show, recentActivity(wallet));
        };
        await fill().catch(() => issues.add("transaction details"));
        const result = await latest;
        if (!result || result.partial) issues.add("claim history");
        if (!issues.has("transaction details") && first.refresh)
          await fill().catch(() => issues.add("transaction details"));
      } catch {
        issues.add("claim history");
      }
      await extra;
      if (signal.aborted) return;
      if (snapshots.get(wallet)?.some((row) => !row.activity)) issues.add("transaction details");
      if (issues.size) setNotice("Couldn’t verify all " + [...issues].join(" and ") + ". Totals may be incomplete.");
      setBusy(false);
    }
    void load();
    return () => controller.abort();
  }, [wallet, attempt]);

  return (
    <ActivityView
      wallet={wallet}
      rows={claims}
      busy={busy}
      notice={notice}
      price={price}
      retry={() => setAttempt((n) => n + 1)}
    />
  );
}
