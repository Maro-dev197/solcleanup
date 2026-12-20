"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import type { ConfirmNetworkFee, NetworkFeeChange } from "@/lib/walletBatch";
import { sol } from "@/lib/discover/transaction";

// Only display numbers here. Never keep signed transactions in React state.
export function useNetworkFeeReview(owner?: string) {
  const [changes, setChanges] = useState<NetworkFeeChange[]>([]);
  const [extraFee, setExtraFee] = useState(0);
  const resetFee = useCallback(() => setExtraFee(0), []);
  const pending = useRef<((yes: boolean) => void) | null>(null);
  const finish = useCallback((yes: boolean) => {
    pending.current?.(yes);
    pending.current = null;
    setChanges([]);
  }, []);
  useEffect(() => () => finish(false), [owner, finish]);
  const confirmNetworkFee = useCallback<ConfirmNetworkFee>((items) => new Promise(resolve => {
    if (!owner || pending.current) return resolve(false);
    pending.current = yes => {
      if (yes) setExtraFee(total => total + items.reduce((sum, item) => sum + item.after - item.before, 0));
      resolve(yes);
    };
    setChanges(items);
  }), [owner]);
  const feeDialog = changes.length ? (
    <Modal open title="Network fee changed" onClose={() => finish(false)}
      description="Your wallet increased the network fee. Check the updated amounts before sending."
      actions={<>
        <Button variant="ghost" onClick={() => finish(false)}>Cancel</Button>
        <Button variant="primary" onClick={() => finish(true)}>Send with updated fee</Button>
      </>}>
      <ul className="max-h-[40dvh] divide-y divide-line overflow-y-auto">
        {changes.map(({index, before, after, net}) => (
          <li key={index} className="space-y-1 py-2 text-14 text-mid">
            {changes.length > 1 && <p>Transaction {index + 1}</p>}
            <p className="font-mono">{sol(before)} → {sol(after)}</p>
            <p>Estimated SOL change <span className="font-mono text-hi">{net < 0 ? "−" : ""}{sol(Math.abs(net))}</span></p>
          </li>
        ))}
      </ul>
    </Modal>
  ) : null;
  return { confirmNetworkFee, feeDialog, extraFee, resetFee };
}
