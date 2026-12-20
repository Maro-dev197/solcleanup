import { ChevronDown } from "lucide-react";
import { TokenLogo } from "@/components/ui/TokenLogo";
import { Button } from "@/components/ui/Button";
import { solscanAccount, solscanToken } from "@/lib/config";
import type { Results, Source } from "@/lib/discover";
import { groups, rewardUsd } from "@/lib/discover/selection";
import { balanceAmounts } from "@/lib/discover/totals";
import type { Balance } from "@/lib/discover/balances";
import { formatUsd, shortAddress } from "@/lib/format";

const sources: [Source, string, string, string, string][] = [
  ["pump", "Pump.fun cashback", "SOL, USDC and trading incentives", "/protocols/pump.webp", "Claim each balance separately. SOL goes to your wallet and tokens go to your associated token accounts."],
  ["swap", "PumpSwap rewards", "Wrapped SOL and trading incentives", "/protocols/pumpswap.png", "Cashback arrives as wrapped SOL. Your existing wrapped SOL account stays open."],
  ["raydium", "Raydium CLMM", "Trading fees and liquidity rewards", "/protocols/raydium.png", "Collect fees and incentives together for each position NFT you hold. Your liquidity stays in the pool."],
  ["farm", "Raydium farms", "V3, V5 and V6 farm rewards", "/protocols/raydium.png", "Harvest your farm rewards without withdrawing your staked tokens. New receiving accounts can require a SOL deposit."],
  ["damm", "Meteora DAMM v2", "Trading fees and farming incentives", "/protocols/meteora.png", "Collect fees or individual rewards for positions you own. Your position stays open."],
  ["dlmm", "Meteora DLMM", "Trading fees and liquidity mining", "/protocols/meteora.png", "Collect fees and incentives for your own positions. Wide positions may need several transactions. Fees assigned to another wallet are excluded."],
  ["kamino", "Kamino farms", "Farm and lending incentives", "/protocols/kamino.png", "Harvest available farm tokens for this wallet, including eligible delegated positions. Deposits and loans stay in place."],
  ["fees", "Orca trading fees", "Whirlpools", "/protocols/orca.png", "Collect both fee tokens for a standard Orca position together. Your liquidity stays in the pool."],
  ["lp", "Orca liquidity rewards", "Whirlpool incentives", "/protocols/orca.png", "Harvest one reward per standard Orca position at a time. Bundled positions are excluded."],
  ["pumpCreator", "Pump.fun creator fees", "SOL and USDC", "/protocols/pump.webp", "Collect fees held in your direct creator vault. Shared fees and amounts still held by individual coins are excluded."],
  ["swapCreator", "PumpSwap creator fees", "Wrapped SOL and USDC", "/protocols/pumpswap.png", "Collect trading fees from your direct creator vault. Wrapped SOL stays wrapped."],
  ["launchLab", "Raydium LaunchLab", "Creator fees in wrapped SOL and USDC", "/protocols/raydium.png", "Check current and legacy creator vaults for your launches. Each payout goes to your wallet."],
  ["stake", "Inactive stake", "Unlocked native stake accounts", "/protocols/solana.png", "Full withdrawal includes your principal and closes the inactive account. Active and locked stake are excluded."],
  ["rent", "Refundable rent", "Empty token and Pump accounts", "/icon.svg", "Close verified empty accounts. The review shows the net SOL you receive."],
];

export function sourceInfo(source: Source) {
  const [, title, , logo] = sources.find(([id]) => id === source)!;
  return { title, logo };
}

export function Rewards({ results, canReview, review, pumpRent, prices }: {
  pumpRent: Partial<Record<Source, string>>;
  prices: Map<string, number>;
  results: Results; canReview: boolean; review: (source: Source, items: Balance[]) => void;
}) {
  const rank = (id: Source) => id === "stake" || id === "rent" ? 2 : results[id]?.items.length || pumpRent[id] ? 0 : 1;
  const ordered = [...sources].sort(([a], [b]) => rank(a) - rank(b));
  return <div>
    {ordered.map(([id, title, detail, logo, guide]) => {
      const result = results[id];
      const items = result?.items ?? [];
      const has = items.length > 0;
      const deposit = pumpRent[id];
      const total = id === "stake" || id === "rent" ? items.map((i) => i.amount) : balanceAmounts(items);
      const value = has ? rewardUsd(items, prices) : null;
      return (
        <details key={id} className="group border-t border-line">
          <summary className="flex cursor-pointer list-none items-center gap-3 py-3.5 marker:content-none sm:gap-4 [&::-webkit-details-marker]:hidden">
            <TokenLogo src={logo} label={title} size={28} />
            <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <span><span className="block text-16 font-medium text-hi">{deposit && !has ? (id === "pump" ? "Pump.fun" : "PumpSwap") : title}</span><span className="block text-14 text-mid">{deposit && !has ? "Empty reward account" : detail}</span></span>
              {result && <span className={`text-14 [overflow-wrap:anywhere] sm:max-w-[45%] sm:text-right ${has ? "font-mono font-medium text-accent-ink" : result.warning || result.unavailable ? "text-warn" : "text-meta"}`}>
                {result.unavailable ? "Unavailable" : has ? total.join(" + ") : result.warning ? "Check details" : deposit ? null : "None found"}
                {value !== null && <span className="block font-sans text-12 text-mid">≈ {formatUsd(value)}</span>}
                {deposit && <span className="block font-mono text-accent-ink">{deposit} · rent</span>}
                {has && result.warning && <span className="block font-sans text-12 text-warn">Partial</span>}
              </span>}
            </span>
            <ChevronDown size={16} className="shrink-0 text-meta transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
          </summary>
          <div className="space-y-3 pb-5 text-14 text-mid sm:pl-9">
            {result?.unavailable && <p className="text-warn">Couldn’t read this source. Scan again later.</p>}
            {result?.warning && <p className="text-warn">{result.warning}</p>}
            {deposit && has && <p>Select both cashback and account rent in the table to recover them together.</p>}
            {deposit && !has && <p>This empty reward account holds {deposit} in rent. It’s included in refundable rent below.</p>}
            {(!deposit || has) && <p>{guide} {result?.note}</p>}
            {groups(id, items).map((group, i) => <div key={i} className="space-y-2 border-t border-dashed border-line pt-3">
              {group.map(({ label, amount, account, mint }, j) =>
                <div key={j} className="flex flex-wrap justify-between gap-1">
                  <span>{label} {account && <a className="text-accent-ink hover:underline" href={solscanAccount(account)} target="_blank" rel="noopener noreferrer">{shortAddress(account)} ↗</a>}</span>
                  <span className="min-w-0 font-mono text-hi [overflow-wrap:anywhere]">{mint ? <a href={solscanToken(mint)} target="_blank" rel="noopener noreferrer" title={mint} className="underline decoration-dotted underline-offset-4">{amount}</a> : amount}</span>
                </div>)}
              {group.some((i) => i.feeUnavailable) ? <p className="text-12 text-warn">Claim paused · Receiving account unavailable</p> :
                canReview && <Button onClick={() => review(id, group)} variant="primary">{id === "stake" ? "Review withdrawal" : "Review claim"}</Button>}
            </div>)}
          </div>
        </details>
      );
    })}
  </div>;
}
