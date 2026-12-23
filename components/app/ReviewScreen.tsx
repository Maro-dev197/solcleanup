"use client";

import { createContext, useContext, useLayoutEffect, useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";

type FeeRow = [string, string];
const ShowFees = createContext<((rows: FeeRow[]) => void) | null>(null);

export function ServiceFeeNotice({ rows }: { rows: FeeRow[] }) {
  const show = useContext(ShowFees);
  if (!rows.length) return null;
  const link = "font-medium text-accent-ink underline underline-offset-2";
  return (
    <p className="my-2 text-14 text-mid">
      SolCleanup deducts a service fee.{" "}
      {show ? <button type="button" className={link} onClick={() => show(rows)}>View fee breakdown in Docs</button>
        : <a className={link} href="/docs#fees" target="_blank" rel="noopener noreferrer">View fees in Docs</a>}
    </p>
  );
}

/** Keep the prepared transaction in memory and the wallet adapter mounted.
 * Replace the URL so Back/Forward can't reopen a stale approval. */
export function ReviewScreen(props: ComponentProps<typeof Modal>) {
  const [fees, setFees] = useState<FeeRow[] | null>(null);
  useLayoutEffect(() => {
    if (!props.open) {
      setFees(null);
      return;
    }
    if (window.location.pathname !== "/app") return;
    const dashboard = window.location.href;
    const path = fees ? "/docs/fees" : "/review";
    window.history.replaceState(null, "", path);
    return () => {
      if (window.location.pathname === path) {
        window.history.replaceState(null, "", dashboard);
      }
    };
  }, [props.open, fees]);

  // The quote stays in this tab. No amounts, addresses or signatures in URLs or storage.
  if (props.open && fees) {
    const back = () => setFees(null);
    return <Modal key="fees" open standalone title="Docs · Service fees" onClose={back}
      description="These charges are included in the estimated return for your selection."
      actions={<Button onClick={back}>Back to review</Button>}>
      <dl className="divide-y divide-line text-14">
        {fees.map(([label, amount], i) => (
          <div key={i} className="flex flex-wrap justify-between gap-2 py-3">
            <dt className="text-mid">{label}</dt>
            <dd className="font-mono text-hi [overflow-wrap:anywhere]">{amount}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-14 text-mid">
        <a className="text-accent-ink underline" href="/docs#fees" target="_blank" rel="noopener noreferrer">How fees are calculated</a>
        {" · "}
        <a className="text-accent-ink underline" href="/safety#fees" target="_blank" rel="noopener noreferrer">Safety</a>
      </p>
    </Modal>;
  }
  return <ShowFees.Provider value={setFees}><Modal {...props} standalone /></ShowFees.Provider>;
}
