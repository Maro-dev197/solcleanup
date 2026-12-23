"use client";

import { ChevronDown } from "lucide-react";
import { FEE_PERCENT_LABEL } from "@/lib/config";
import { ServiceFeeNotice } from "@/components/app/ReviewScreen";
import { reviewChange, type ReviewStep } from "@/lib/discover/prepareReview";
import { units } from "@/lib/discover/balances";
import { balanceAmounts } from "@/lib/discover/totals";
import { sol } from "@/lib/discover/transaction";
import { plural, shortAddress } from "@/lib/format";
import { ReturnAmount } from "./RecoveryPreview";
import styles from "./RecoveryPreview.module.css";

function ApprovalList({ steps, demo }: { steps: ReviewStep[]; demo: boolean }) {
  return (
    <ol aria-label="Selected transactions" tabIndex={0}
      className={`${styles.list} divide-y divide-line overflow-y-auto overscroll-contain text-left text-12 text-mid`}>
      {steps.map(({ preview, jobs }, index) => {
        const { action } = preview;
        const accounts = jobs.flatMap((j) => j.accounts ?? []);
        return (
          <li key={index} className="py-2">
            {steps.length > 1 && <h4 className="mb-1 flex gap-2 font-medium text-hi">
              <span className="font-mono text-meta">{index + 1}</span>{action.title}
            </h4>}
            <dl className="space-y-1">
              {action.details.map(([label, value], i) => (
                <div key={i} className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <dt>{label}</dt>
                  <dd className="min-w-0 select-all font-mono text-hi [overflow-wrap:anywhere]">{value}</dd>
                </div>
              ))}
            </dl>
            {!demo && accounts.map((a) => (
              <div key={a.address} className="mt-1 flex flex-wrap justify-between gap-2">
                <span className="break-all">{a.symbol} <span className="font-mono">{shortAddress(a.address, 6)}</span></span>
                <span className="font-mono">{sol(a.lamports)}</span>
                {a.burn && <span className="w-full break-all font-mono">Burn {units(BigInt(a.amountRaw), a.decimals)} · {a.mint}</span>}
              </div>
            ))}
          </li>
        );
      })}
    </ol>
  );
}

export function SelectionPreview({ steps, compact = false, demo = false, grouped = false }: { steps: ReviewStep[]; compact?: boolean; demo?: boolean; grouped?: boolean }) {
  const swaps = steps.filter((s) => s.preview.action.expires);
  const proceeds = swaps.reduce((sum, { preview: { action } }) =>
    sum + (action.minimumGain ?? 0n) - BigInt(action.swapRentLamports ?? 0), 0n);
  const accounts = steps.flatMap((s) => s.jobs.flatMap((j) => j.accounts ?? []));
  const tokenPayout = steps.some((s) => s.preview.action.credits?.length);
  const fees: [string, string][] = [];
  for (const [i, { preview: { action } }] of steps.entries()) {
    const prefix = steps.length > 1 ? `#${i + 1} · ` : "";
    for (const [label, value] of action.feeDetails ?? []) fees.push([prefix + label, value]);
    if (action.rentFee) fees.push([prefix + "Rent · " + FEE_PERCENT_LABEL, sol(action.rentFee)]);
    const rewards = action.rewardFees?.filter(item => (item.lamports ?? item.raw ?? 0n) > 0n);
    if (rewards?.length) fees.push([prefix + "Rewards · " + FEE_PERCENT_LABEL, balanceAmounts(rewards).join(" + ")]);
  }
  const change = reviewChange(steps);
  const summary = [
    accounts.length && plural(accounts.length + swaps.length, "account"),
    swaps.length && plural(swaps.length, "swap"),
  ].filter(Boolean).join(" · ");
  const list = <ApprovalList steps={steps} demo={demo} />;
  const label = swaps.length ? "Total at minimum swap output" : tokenPayout || change < 0n ? "Simulated SOL change" : "Estimated return";
  return (
    <div className="flex min-h-0 flex-col text-left text-12 text-mid">
      {swaps.length > 0 && (steps.length > 1 || compact) && (
        <p className="max-h-12 overflow-y-auto break-words text-hi">
          Sell {swaps.map(({ preview }) => preview.action.details[0]?.[1] ?? preview.action.title).join(" · ")}
        </p>
      )}
      {steps.length === 1 && !compact ? list : (
        <details className={`${styles.disclosure} group min-h-0`}>
          <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-2 gap-y-1 py-2 [&::-webkit-details-marker]:hidden">
            <span>{summary || "Selected rewards"}</span>
            <span className="inline-flex items-center gap-1 font-medium text-accent-ink">
              <span className="group-open:hidden">View</span><span className="hidden group-open:inline">Hide</span>
              {plural(steps.length, "transaction")}
              <ChevronDown size={14} className="motion-safe:transition-transform group-open:rotate-180" aria-hidden />
            </span>
          </summary>
          {list}
        </details>
      )}
      {swaps.length > 0 && <p className="mb-2 text-12 text-mid">
        Swap minimum <span className="font-mono text-hi">{sol(proceeds)}</span> after swap fees, before rent and network costs.
      </p>}
      <ServiceFeeNotice rows={fees} />
      <ReturnAmount label={label} change={change} />
      {tokenPayout && <p className="mt-2">Token payouts are separate. The SOL estimate includes deposits for new receiving accounts.</p>}
      {steps.length > 1 && <p className="mt-2">{demo ? "One demo approval for all transactions." :
        grouped ? "One wallet request. Transactions confirm separately." :
        `${steps.length} wallet approvals, one per transaction. Confirmed transactions are final.`}</p>}
    </div>
  );
}
