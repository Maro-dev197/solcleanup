import { useState } from "react";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { solscanToken, SWAP_LIMIT as LIMIT } from "@/lib/config";
import { units } from "@/lib/discover/balances";
import { eligible, needsSwapPartner, swapRule } from "@/lib/cleanup";
import { TokenLogo } from "@/components/ui/TokenLogo";
import { formatBalanceUsd, formatUsd, shortAddress } from "@/lib/format";
import type { ScannedAccount, ScanResult } from "@/lib/scan";

export function Sweep({ scan, canReview, review, status, addToDemo }: {
  scan?: ScanResult; canReview: boolean; addToDemo?: (rows: ScannedAccount[]) => void; review: (accounts: ScannedAccount[]) => void; status: string;
}) {
  const demo = !!addToDemo;
  const [selection, select] = useState<string[]>([]);
  const accounts = scan?.accounts.filter(eligible) ?? [];
  const bulk = accounts.filter((a) => a.status === "dust").slice(0, LIMIT);
  const picked = accounts.filter((a) => selection.includes(a.address));
  const waiting = needsSwapPartner(picked);
  const total = picked.reduce((sum, a) => sum + a.valueUsd!, 0);
  return <div className="py-5">
    <h2 className="heading text-20 font-medium text-hi">Turn token balances into SOL</h2>
    <p className="mt-2 text-14 text-mid">{swapRule} Up to {LIMIT} per selection. {demo ? "Try a sample quote for each balance, including its account rent. No wallet or live trade." : "Each swap sells the full balance for SOL through Jupiter and returns the account rent in the same transaction."}</p>
    {!accounts.length ? <div className="my-5 rounded-2xl border border-line bg-base px-5 py-6 text-center">
      <p className="font-medium text-hi">{!scan ? status : "No eligible balances found"}</p>
      <p className="mt-1 text-14 text-mid">Only priced tokens with a supported route can be swapped. NFTs, LP tokens and staking positions are excluded.</p>
    </div> : <>
      <div className="mt-5 flex flex-wrap justify-between gap-2 text-14">
        <p className="text-mid">{picked.length} of {accounts.length} selected</p>
        {(picked.length > 0 || bulk.length > 0) && <button type="button" className="text-accent-ink hover:underline" onClick={() => select(picked.length ? [] : bulk.map((a) => a.address))}>
          {picked.length ? "Clear selection" : `Select dust (${bulk.length})`}
        </button>}
      </div>
      <div className="my-3 max-h-80 divide-y divide-line overflow-y-auto border-y border-line" data-lenis-prevent>
        {accounts.map((a) => {
          const checked = selection.includes(a.address);
          return <div key={a.address} className="flex items-center gap-3 py-3">
            <input type="checkbox" id={a.address} checked={checked} disabled={!checked && picked.length >= LIMIT}
              className="size-4 shrink-0 accent-[var(--accent-ink)]" onChange={() => select(checked ? selection.filter((id) => id !== a.address) : [...selection, a.address])} />
            <TokenLogo src={a.logo} label={a.symbol || shortAddress(a.mint)} />
            <div className="min-w-0 flex-1">
              <label htmlFor={a.address} className="block cursor-pointer truncate font-medium text-hi">{a.symbol || shortAddress(a.mint)}</label>
              {demo ? <span className="font-mono text-12 text-meta">Sample balance</span> : <a className="font-mono text-12 text-accent-ink hover:underline" href={solscanToken(a.mint)} target="_blank" rel="noopener noreferrer">{shortAddress(a.mint)} ↗</a>}
            </div>
            <label htmlFor={a.address} className="min-w-0 max-w-[50%] cursor-pointer text-right font-mono text-14 text-hi">
              {formatBalanceUsd(a.valueUsd)}<span className="block text-12 text-mid [overflow-wrap:anywhere]">{units(BigInt(a.amountRaw), a.decimals)}</span>
            </label>
          </div>;
        })}
      </div>
      <div className="mb-4 flex flex-wrap justify-between text-14 text-mid"><span>Estimated token value</span><strong className="font-mono text-hi">{formatUsd(total)}</strong></div>
      {waiting && <p className="mb-3 text-14 text-warn" role="status">Select one more eligible balance to swap this token. It stays in your wallet until then.</p>}
      {canReview && <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        {addToDemo && <Button disabled={!picked.length} onClick={() => addToDemo(picked)}>Add to claim</Button>}
        <Button className="flex-1" variant="primary" disabled={!picked.length || waiting} onClick={() => review(picked)}>Review {picked.length || ""} {picked.length === 1 ? "swap" : "swaps"} <ArrowRight size={16} /></Button>
      </div>}
    </>}
    <p className="mt-5 flex gap-2 text-14 text-mid"><ShieldCheck size={17} className="mt-0.5 shrink-0" />{demo ? "Review swaps on their own, or choose Add to claim to include them with your selected rewards and rent." : "Review each quote with a 0.5% slippage limit before signing. If a swap fails, the token stays in your wallet."}</p>
  </div>;
}
