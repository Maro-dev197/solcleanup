"use client";

import { useConnection } from "@solana/wallet-adapter-react";
import { Connection, PublicKey } from "@solana/web3.js";
import { ArrowUpRight, ChevronDown, GalleryHorizontalEnd, Layers, LockKeyhole, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { sources, type AssetSource } from "@/lib/assetPrograms";
import { solscanAccount } from "@/lib/config";
import { scanDomains, type ProtectedDomain } from "@/lib/discover/domains";
import { scanSource, type ExtraAsset } from "@/lib/discover/extraAssets";
import { sol } from "@/lib/discover/transaction";
import { plural, shortAddress } from "@/lib/format";

function explorer(address: string) {
  return <a className="inline-flex items-center gap-1 font-mono text-12 text-mid hover:text-hi"
    href={solscanAccount(address)} target="_blank" rel="noopener noreferrer" title={address}>
    {shortAddress(address, 5)} <ArrowUpRight size={12} aria-hidden />
  </a>;
}

// Isolate slow or unavailable program scans from the main dashboard. Each
// source can finish independently, even when another hits an RPC limit.
function reader(endpoint: string, signal: AbortSignal) {
  return new Connection(endpoint, { commitment: "confirmed",
    fetch: (url, init) => fetch(url, { ...init, signal }) });
}

type AssetPanelProps = {
  owner: string; open: boolean; toggle: () => void;
} & (
  | { readOnly: true; busy?: never; canSign?: never; review?: never }
  | { readOnly?: false; busy: boolean; canSign: boolean; review: (asset: ExtraAsset) => void }
);

export function ExtraAssets({ owner, open, toggle, busy, canSign, review, readOnly }: AssetPanelProps) {
  const endpoint = useConnection().connection.rpcEndpoint;
  const [results, setResults] = useState<Partial<Record<AssetSource, ExtraAsset[] | null>>>({});
  const [requested, setRequested] = useState<AssetSource[]>(sources);
  const [showDomains, setShowDomains] = useState(false);
  const [domains, setDomains] = useState<ProtectedDomain[] | null>();
  const [domainRetry, setDomainRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const rpc = reader(endpoint, AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]));
    const start = setTimeout(() => {
      for (const source of requested) {
        void scanSource(rpc, new PublicKey(owner), source).catch(() => null).then(rows => {
          if (!controller.signal.aborted) setResults(prev => ({ ...prev, [source]: rows }));
        });
      }
    }, 0);
    return () => { clearTimeout(start); controller.abort(); };
  }, [endpoint, owner, requested]);

  useEffect(() => {
    if (!showDomains) return;
    const controller = new AbortController();
    const rpc = reader(endpoint, AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]));
    void scanDomains(rpc, new PublicKey(owner)).catch(() => null).then(rows => {
      if (!controller.signal.aborted) setDomains(rows);
    });
    return () => controller.abort();
  }, [endpoint, owner, showDomains, domainRetry]);

  const failed = sources.filter(s => results[s] === null);
  const orders = sources.filter(s => s !== "Metaplex Core").flatMap(s => results[s] ?? []);
  const core = results["Metaplex Core"];
  const pending = sources.some(s => results[s] === undefined);
  const ready = orders.filter(a => !a.protectedReason).length;
  const summary = [
    sources.some(s => s !== "Metaplex Core" && results[s]) && plural(ready, "close candidate"),
    core && plural(core.length, "Core NFT"),
    failed.length === sources.length ? "Scan unavailable" : failed.length > 0 && "Partial scan",
  ].filter(Boolean).join(" · ");

  function retryFailed() {
    const next = { ...results };
    for (const source of failed) delete next[source];
    setResults(next);
    setRequested(failed);
  }

  function list(rows: ExtraAsset[]) {
    return <ul className="mt-2 max-h-72 divide-y divide-line overflow-y-auto">
      {rows.map(asset => {
        const address = asset.address.toBase58();
        return <li key={address} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0 flex-1 basis-44">
            <p className="break-words font-medium text-hi" dir="auto">{asset.name}</p>
            <div className="flex flex-wrap items-center gap-x-3 text-12 text-mid">
              {explorer(address)}
              {asset.market && <span>Market {explorer(asset.market.toBase58())}</span>}
              {asset.collection && <span>Collection {explorer(asset.collection.toBase58())}</span>}
            </div>
            {asset.protectedReason && <p className="mt-1 text-12 text-warn">{asset.protectedReason}</p>}
          </div>
          {asset.market && <span className="font-mono text-12 text-mid">{sol(asset.lamports)} held</span>}
          {asset.protectedReason ? <LockKeyhole aria-label="Protected" size={16} /> :
            canSign && <Button size="sm" disabled={busy} variant={asset.market ? "secondary" : "danger"}
              onClick={() => review(asset)}>{asset.market ? "Review close" : "Review burn"}</Button>}
        </li>;
      })}
    </ul>;
  }

  return <section className="mt-3 rounded-2xl border border-line bg-raised text-14">
    <button type="button" aria-expanded={open} aria-controls="additional-assets" disabled={busy}
      onClick={toggle} className="flex w-full items-center gap-3 px-5 py-4 text-left sm:px-6">
      <Layers className="shrink-0 text-accent-ink" size={19} aria-hidden />
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="font-medium text-hi">Open orders, Core NFTs &amp; domains</span>
        <span className="text-12 text-mid" aria-live="polite">{pending ? "Checking…" : summary}</span>
      </span>
      <ChevronDown size={17} className={open ? "shrink-0 rotate-180" : "shrink-0"} aria-hidden />
    </button>
    <div hidden={!open} id="additional-assets" className="divide-y divide-line border-t border-line px-5 sm:px-6">
      {!!failed.length && <div className="flex items-center justify-between gap-3 py-3 text-12 text-warn">
        Couldn’t check {failed.join(", ")}.
        <Button size="sm" disabled={pending || busy} onClick={retryFailed}>Retry</Button>
      </div>}
      <div className="py-4">
        <h3 className="flex items-center gap-2 font-medium text-hi"><Layers size={16} />OpenOrders</h3>
        <p className="mt-1 text-12 text-mid">{readOnly
          ? "OpenBook and Serum v3 deposits are separate from the estimate above. Review eligible accounts in the App."
          : "Recover rent from empty OpenBook and Serum v3 accounts. Review one account at a time."}</p>
        {list(orders)}
        {!pending && !failed.some(s => s !== "Metaplex Core") && !orders.length &&
          <p className="text-12 text-mid">No OpenOrders accounts found.</p>}
      </div>
      <div className="py-4">
        <h3 className="flex items-center gap-2 font-medium text-hi"><GalleryHorizontalEnd size={16} />Metaplex Core NFTs</h3>
        <p className="mt-1 text-12 text-mid">Burning permanently destroys the NFT. Check its address and value first. Only part of its deposit may be returned.</p>
        {core && (core.length ? list(core) : <p className="mt-2 text-12 text-mid">No Core NFTs found.</p>)}
      </div>
      <div className="py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 font-medium text-hi"><ShieldCheck size={16} />Protected .sol domains</h3>
            <p className="mt-1 text-12 text-mid">Direct SNS registrations only. View only, always excluded from cleanup.</p>
          </div>
          <Button size="sm" onClick={() => { setDomains(undefined); setShowDomains(!showDomains); }}>
            {showDomains ? "Hide domains" : "Show domains"}
          </Button>
        </div>
        {showDomains && <div className="mt-3 text-12 text-mid" aria-live="polite">
          {domains === null ? <>Couldn’t check SNS. <Button size="sm" onClick={() => { setDomains(undefined); setDomainRetry(n => n + 1); }}>Retry</Button></>
            : !domains ? "Checking registrations…" : !domains.length ? "No directly owned .sol domains found." :
            <ul className="max-h-60 divide-y divide-line overflow-y-auto">{domains.map(d =>
              <li className="flex flex-wrap items-center gap-2 py-2" key={d.address}>
                <LockKeyhole size={14} aria-label="Protected" /><bdi className="break-all text-hi">{d.name ?? "SNS registration"}</bdi>{explorer(d.address)}
              </li>)}</ul>}
        </div>}
      </div>
    </div>
  </section>;
}
