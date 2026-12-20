"use client";

/** React glue around lib/scan. Cancels stale scans when the owner changes. */
import { useConnection } from "@solana/wallet-adapter-react";
import type { PublicKey } from "@solana/web3.js";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ScanProgress, ScanResult } from "@/lib/scan";
import type { Results } from "@/lib/discover";
import type { ScanEstimate } from "@/lib/discover/scanEstimate";
import type { Inspection } from "@/lib/discover/stranded";
import { decodeError } from "@/lib/errors";

// Keep the protocol clients out of the initial address form. Importing runs no RPC calls.
export const loadScanner = () => import("@/lib/scanRuntime");

export type ScanState =
  | { status: "idle" }
  | { status: "account"; account: Inspection }
  | { status: "scanning"; progress: ScanProgress }
  | { status: "done"; result: ScanResult; rewards: Results; estimate?: ScanEstimate }
  | { status: "error"; message: string };

export function useScan(owner: PublicKey | null, { auto = true, scope = "dashboard" }: { auto?: boolean; scope?: "scan" | "dashboard" } = {}) {
  const { connection } = useConnection();
  const [state, setState] = useState<ScanState>({ status: "idle" });
  const run = useRef(0);

  const scan = useCallback(
    async (target: PublicKey | null = owner) => {
      if (!target) return;
      const id = ++run.current;
      setState({ status: "scanning", progress: { phase: "token", label: "Connecting to Solana", fraction: 0.02 } });
      let scanner: Awaited<ReturnType<typeof loadScanner>> | undefined;
      try {
        scanner = await loadScanner();
        if (run.current !== id) return;
        const { inspectAddress, scanWallet, scanRewards, scanEstimate } = scanner;
        if (scope === "scan") {
          const account = await inspectAddress(connection, target);
          if (run.current !== id) return;
          if (account) {
            setState({ status: "account", account });
            return;
          }
        }
        const result = await scanWallet(connection, target, (progress) => {
          if (run.current === id && progress.phase !== "done") setState({ status: "scanning", progress });
        }, scope, true);
        if (run.current !== id) return;
        setState({ status: "scanning", progress: { phase: "rewards", label: "Checking unclaimed rewards", fraction: 0.92 } });
        const rewards: Results = {};
        await scanRewards(connection, target, (source, amounts) => { rewards[source] = amounts; }, Promise.resolve(result));
        if (run.current !== id) return;
        const estimate = scope === "scan" ? await scanEstimate(result, rewards) : undefined;
        if (run.current === id) setState({ status: "done", result, rewards, estimate });
      } catch (e) {
        if (run.current === id) setState({ status: "error", message: scanner && e instanceof scanner.ReviewError ? e.message : decodeError(e) });
      }
    },
    [connection, owner, scope],
  );

  useEffect(() => {
    const timer = auto && owner ? setTimeout(() => void scan(owner), 0) : undefined;
    if (!owner) {
      run.current++;
      setState({ status: "idle" });
    }
    return () => { clearTimeout(timer); run.current++; };
  }, [owner, auto, scan]);

  return { state, scan };
}
