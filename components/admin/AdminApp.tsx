"use client";

/** Connected wallets can request a challenge. Only authenticated admins see the dashboard. */
import { useWallet } from "@solana/wallet-adapter-react";
import { motion } from "framer-motion";
import { KeyRound, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { NotFoundView } from "@/components/site/NotFoundView";
import { AdminDashboard } from "./AdminDashboard";
import { short } from "./parts";

type Session = { status: "loading" } | { status: "none" } | { status: "signedIn"; wallet: string };

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function AdminApp() {
  const [session, setSession] = useState<Session>({ status: "loading" });
  const { publicKey, signMessage, connecting } = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Give wallet auto-connect a moment before deciding this visitor is a stranger.
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    fetch("/api/control/me", { cache: "no-store" })
      .then(async (res) => (res.ok ? ((await res.json()) as { wallet?: string }) : null))
      .then((b) => setSession(b?.wallet ? { status: "signedIn", wallet: b.wallet } : { status: "none" }))
      .catch(() => setSession({ status: "none" }));
    const id = setTimeout(() => setSettled(true), 1500);
    return () => clearTimeout(id);
  }, []);

  const signIn = async () => {
    if (!publicKey || !signMessage) return;
    setBusy(true);
    setError(null);
    try {
      const challenge = await fetch("/api/control/challenge", { cache: "no-store" });
      const { message, token } = (await challenge.json().catch(() => ({}))) as { message?: string; token?: string };
      if (!message || !token) throw new Error("Couldn't start sign-in");
      const signature = await signMessage(new TextEncoder().encode(message));
      const res = await fetch("/api/control/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: publicKey.toBase58(), message, token, signature: toBase64(signature) }),
      });
      const body = (await res.json().catch(() => ({}))) as { wallet?: string; error?: string };
      if (!res.ok || !body.wallet) throw new Error(body.error ?? "Sign-in failed");
      setSession({ status: "signedIn", wallet: body.wallet });
      window.dispatchEvent(new Event("sc-admin-session"));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/reject|denied|cancel/i.test(msg) ? "You cancelled the signature." : msg);
    }
    setBusy(false);
  };

  if (session.status === "signedIn") {
    return (
      <main id="main" className="min-h-dvh pb-32 pt-28">
        <AdminDashboard wallet={session.wallet} onSignedOut={() => { setSession({ status: "none" }); window.dispatchEvent(new Event("sc-admin-session")); }} />
      </main>
    );
  }

  const waiting = session.status === "loading" || connecting || (!settled && !publicKey);
  if (waiting) return <main id="main" className="min-h-dvh" />;
  if (!publicKey) return <NotFoundView />;

  return (
    <main id="main" className="flex min-h-dvh items-center px-4 pb-32 pt-28">
      <motion.div
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
        className="relative mx-auto w-full max-w-[440px] overflow-hidden rounded-2xl border border-line bg-raised p-6 shadow-[0_24px_60px_-30px_rgb(var(--shadow-ink)/0.5)] sm:p-8"
      >
        <div aria-hidden className="pointer-events-none absolute -right-16 -top-20 size-56 rounded-full bg-accent opacity-[0.14] blur-3xl" />
        <motion.div
          initial={{ rotate: -12, scale: 0.8 }}
          animate={{ rotate: 0, scale: 1 }}
          transition={{ type: "spring", stiffness: 260, damping: 18, delay: 0.1 }}
          className="relative flex size-12 items-center justify-center rounded-xl border border-line bg-overlay text-accent-ink"
        >
          <KeyRound size={22} strokeWidth={1.5} aria-hidden />
        </motion.div>
        <h1 className="heading relative mt-5 text-32 font-medium text-hi">Admin</h1>
        <p className="relative mt-2 text-14 text-mid">Sign a message with this wallet to open the control room. Signing is free and approves no transaction.</p>
        <div className="relative mt-6 flex flex-col gap-3">
          <Button variant="primary" size="lg" className="w-full" disabled={busy || !signMessage} onClick={() => void signIn()}>
            <ShieldCheck size={18} strokeWidth={1.5} aria-hidden />
            {busy ? "Waiting for your wallet…" : `Sign in as ${short(publicKey.toBase58())}`}
          </Button>
          {!signMessage && <p className="text-12 text-danger">This wallet can&apos;t sign messages. Try Phantom or Solflare.</p>}
          {error && (
            <motion.p initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} role="alert" className="text-14 text-danger">
              {error}
            </motion.p>
          )}
        </div>
      </motion.div>
    </main>
  );
}
