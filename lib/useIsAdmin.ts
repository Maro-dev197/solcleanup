"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useState } from "react";

// Only an authenticated session can reveal membership. Sign in at /control-room.
export function useIsAdmin(): boolean {
  const { publicKey } = useWallet();
  const wallet = publicKey?.toBase58();
  const [session, setSession] = useState<string>();
  useEffect(() => {
    if (!wallet) {
      setSession(undefined);
      return;
    }
    const controller = new AbortController();
    let version = 0;
    const refresh = async () => {
      const id = ++version;
      const response = await fetch("/api/control/me", { cache: "no-store", signal: controller.signal }).catch(() => null);
      const body = response?.ok ? await response.json().catch(() => null) : null;
      if (id === version && !controller.signal.aborted) setSession(body?.wallet);
    };
    void refresh();
    window.addEventListener("sc-admin-session", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("sc-admin-session", refresh);
    };
  }, [wallet]);
  return !!wallet && wallet === session;
}
