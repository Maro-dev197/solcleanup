"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { networkFeeLimit, reviewedNetworkFees, type ConfirmNetworkFee, type NetworkFeeChange } from "@/lib/walletBatch";
import { sol } from "@/lib/discover/transaction";

export function NetworkFeeLimit({ estimate }: { estimate: number }) {
  return <p className="mt-1 text-12 text-meta">Confirm to allow up to {sol(networkFeeLimit(estimate))} in network fees.</p>;
}

// Only display numbers here. Never keep signed transactions in React state.
export function useNetworkFeeReview(owner?: string) {
  const [changes, setChanges] = useState<NetworkFeeChange[]>([]);
  const [extraFee, setExtraFee] = useState(0);
  const pending = useRef<((yes: boolean) => void) | null>(null);
  const finish = useCallback((yes: boolean) => {
    pending.current?.(yes);
    pending.current = null;
    setChanges([]);
  }, []);
  useEffect(() => () => finish(false), [owner, finish]);
  const ask = useCallback<ConfirmNetworkFee>((items) => new Promise(resolve => {
    if (!owner || pending.current) return resolve(false);
    pending.current = resolve;
    setChanges(items);
  }), [owner]);
  const beginFeeReview = useCallback((estimate?: number) => {
    setExtraFee(0);
    return reviewedNetworkFees(estimate, ask, delta => setExtraFee(total => total + delta));
  }, [ask]);
  const feeReview = changes.length ? (
    <div className="mt-4 text-12 text-mid">
      <ul className="max-h-[20dvh] divide-y divide-line overflow-y-auto">
        {changes.map(({index, before, after, net}) => (
          <li key={index} className="space-y-1 py-2 text-14 text-mid">
            {changes.length > 1 && <p>Transaction {index + 1}</p>}
            <p>Network fee <span className="font-mono">{sol(before)} → {sol(after)}</span></p>
            <p>Estimated SOL change <span className="font-mono text-hi">{net < 0 ? "−" : ""}{sol(Math.abs(net))}</span></p>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex justify-center gap-2">
        <Button variant="ghost" onClick={() => finish(false)}>Cancel</Button>
        <Button variant="primary" onClick={() => finish(true)}>Approve and send</Button>
      </div>
    </div>
  ) : null;
  return { beginFeeReview, feeReview, extraFee };
}
