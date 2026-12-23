"use client";

/**
 * Read-only check for any wallet — no connection needed. Submitting scans in
 * the browser straight away (live progress) and puts /check/<address> in the
 * address bar as the shareable link. Opening that link fresh renders it on the
 * server; if the server couldn't finish (very large wallet, rate limit), the
 * page hands the address back here and the browser scans instead.
 */
import { useWallet } from "@solana/wallet-adapter-react";
import type { PublicKey } from "@solana/web3.js";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Link2, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import dynamic from "next/dynamic";
import { loadScanner, useScan } from "@/hooks/useScan";
import { parseAddress } from "@/lib/address";
import type { CheckSummary } from "@/lib/checkSummary";
import { Button, buttonClass } from "@/components/ui/Button";
import { XIcon } from "@/components/ui/SocialIcons";
import { ScanProgress } from "@/components/app/ScanProgress";
const StrandedCard = dynamic(() => import("@/components/scan/Stranded").then((m) => m.StrandedCard));
const CheckResult = dynamic(() => import("./CheckResult").then((m) => m.CheckResult));

interface Props {
  /** Address of a /check/[address] page. */
  address?: string;
  /** Result the server already computed; when absent the browser scans `address`. */
  initial?: CheckSummary | null;
}

export function AddressCheck({ address, initial = null }: Props) {
  const router = useRouter();
  const [value, setValue] = useState(address ?? "");
  // Shared links hydrate the cached rent summary, then check live rewards in the browser.
  const [target, setTarget] = useState<PublicKey | null>(() => (address ? parseAddress(address) : null));
  const [invalid, setInvalid] = useState(false);
  const [copied, setCopied] = useState(false);
  const { state, scan } = useScan(target, { scope: "scan" });
  const { publicKey } = useWallet();
  const inputRef = useRef<HTMLInputElement>(null);

  // Old ?check= links move to the shareable page.
  useEffect(() => {
    if (address) return;
    const key = parseAddress(new URLSearchParams(window.location.search).get("check") ?? "");
    if (key) router.replace(`/check/${key.toBase58()}`);
  }, [address, router]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const key = parseAddress(value);
    if (!key) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    setInvalid(false);
    setCopied(false);
    // Scan right here in the browser, with live progress, and put the shareable
    // link in the address bar without a server round trip. The server-rendered
    // /check/<address> page is for links opened or unfurled elsewhere.
    const path = `/check/${key.toBase58()}`;
    if (window.location.pathname !== path) window.history.pushState(null, "", path);
    if (target?.equals(key)) void scan(key);
    else setTarget(key);
  };

  const shareUrl = (owner: string) => `${window.location.origin}/check/${owner}`;

  const copyLink = async (owner: string) => {
    try {
      await navigator.clipboard.writeText(shareUrl(owner));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable — the URL bar already has the link */
    }
  };

  const estimate = state.status === "done" && target?.toBase58() === state.result.owner ? state.estimate : undefined;
  const result = estimate?.summary ?? (state.status === "idle" && target && address === target.toBase58() ? initial : null);
  const isOwnWallet = !!(publicKey && result && publicKey.toBase58() === result.owner);
  const scanningAddress = target?.toBase58() ?? address;

  return (
    <section id="check" className="mx-auto w-full max-w-[1200px] scroll-mt-24 px-6" aria-labelledby="check-title">
      <div className="grid gap-12 lg:grid-cols-[5fr_7fr] lg:gap-16 [&>*]:min-w-0">
        <div className="rise">
          <h1 id="check-title" className="heading text-32 font-medium text-hi md:text-48">
            Check any address
          </h1>
          <p className="mt-6 max-w-[440px] text-16 text-mid">
            Scan a wallet for rent, rewards and stranded SOL. Check OpenOrders, Core NFTs and .sol domains, or paste a mint, token account or multisig to see who can withdraw excess SOL.
          </p>
          <p className="mt-3 text-14 text-meta">Read-only. No connection or signature needed.</p>
        </div>

        <div className="rise">
          <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row" noValidate>
            <label htmlFor="address" className="sr-only">
              Solana wallet, mint, token account or multisig address
            </label>
            <input
              ref={inputRef}
              onFocus={() => void loadScanner().catch(() => {})}
              id="address"
              name="address"
              inputMode="text"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Wallet, mint or token account"
              value={value}
              onChange={(e) => {
                if (target) {
                  setTarget(null);
                  window.history.replaceState(null, "", "/check");
                }
                setValue(e.target.value);
                setInvalid(false);
              }}
              aria-invalid={invalid}
              aria-describedby={invalid ? "address-error" : undefined}
              className={`h-12 w-full min-w-0 shrink-0 rounded-[10px] sm:w-auto sm:flex-1 border bg-raised px-4 font-mono text-14 text-hi placeholder:text-meta transition-colors focus:outline-none focus-visible:border-accent ${invalid ? "border-danger" : "border-line hover:border-line-hover"}`}
            />
            <Button type="submit" size="lg" disabled={state.status === "scanning"}>
              <Search size={16} strokeWidth={1.5} aria-hidden />
              Check
            </Button>
          </form>
          {invalid && (
            <p id="address-error" role="alert" className="mt-2 text-14 text-danger">
              That doesn't look like a Solana address
            </p>
          )}

          <div className="mt-6" aria-live="polite">
            <AnimatePresence mode="wait">
              {state.status === "scanning" && (
                <motion.div key="scan" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                  <ScanProgress progress={state.progress} address={scanningAddress} />
                </motion.div>
              )}
              {state.status === "error" && (
                <motion.p key="err" role="alert" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="rounded-2xl border border-line bg-raised p-6 text-14 text-mid">
                  {state.message}
                </motion.p>
              )}
              {state.status === "account" && target?.toBase58() === state.account.address && (
                <div key={state.account.address}>
                  <StrandedCard item={state.account} />
                  {state.account.kind === "Mint" && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <Button variant="ghost" size="sm" onClick={() => void copyLink(state.account.address)}>
                        {copied ? <Check size={16} /> : <Link2 size={16} />}
                        {copied ? "Link copied" : "Copy share link"}
                      </Button>
                      <a
                        className={buttonClass("secondary", "sm")}
                        href={`https://twitter.com/intent/tweet?${new URLSearchParams({
                          text: "I checked this Solana mint for stranded SOL on @solcleanupxyz.",
                          url: shareUrl(state.account.address),
                        })}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <XIcon /> Post on X
                      </a>
                    </div>
                  )}
                </div>
              )}
              {result && (
                <CheckResult
                  key={`r-${result.scannedAt}`}
                  result={result}
                  estimate={estimate}
                  rewards={state.status === "done" ? state.rewards : undefined}
                  isOwnWallet={isOwnWallet}
                  copied={copied}
                  onCopy={() => void copyLink(result.owner)}
                  onRetry={() => { if (target) void scan(target); }}
                />
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </section>
  );
}
