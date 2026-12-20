"use client";

import { Wallet } from "lucide-react";
import { sol } from "@/lib/discover/transaction";
import styles from "./RecoveryPreview.module.css";

// Keep the exact amount still while the individual streams converge on the wallet.
export function ReturnAmount({ change, label }: { change: bigint; label: string }) {
  return (
    <div className={`${styles.total} relative isolate flex shrink-0 items-center justify-between gap-2 overflow-hidden rounded-2xl border border-accent/25 bg-accent/[0.07] px-4 py-3 text-left`}>
      <div className="min-w-0">
        <p className="text-12 text-mid">{label}</p>
        <p className="mt-0.5 font-mono text-20 font-medium leading-tight tracking-tight text-accent-ink tnum [overflow-wrap:anywhere]">
          {change > 0n ? "+" : change < 0n ? "−" : ""}{sol(change < 0n ? -change : change).replace(" ", "\u00a0")}
        </p>
      </div>
      <div aria-hidden className={`${styles.flow} flex min-w-0 flex-1 items-center justify-end text-accent-ink`}>
        <svg className="h-12 min-w-0 max-w-32" viewBox="0 0 128 52" preserveAspectRatio="none" fill="none" stroke="currentColor">
          {Array.from({ length: 13 }, (_, i) => {
            const offset = (i - 6) * 3.6;
            const d = `M4 ${26 + offset} C56 ${26 + offset} 66 ${26 - offset * 0.9} 128 26`;
            return (
              <g key={i}>
                <path d={d} strokeOpacity={0.19} strokeWidth={0.8} />
                {i % 3 === 0 && <>
                  <circle cx={4} cy={26 + offset} r={1.6} fill="currentColor" stroke="none" opacity={0.6} />
                  <path d={d} pathLength={100} strokeWidth={2.5} strokeLinecap="round"
                    className={styles.dot} style={{ animationDelay: 220 + i * 45 + "ms" }} />
                </>}
              </g>
            );
          })}
        </svg>
        <span className={`${styles.wallet} relative grid size-9 shrink-0 place-items-center rounded-full border border-accent/30 bg-raised`}>
          <Wallet size={17} strokeWidth={1.75} />
        </span>
      </div>
    </div>
  );
}
