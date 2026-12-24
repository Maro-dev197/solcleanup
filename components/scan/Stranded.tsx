"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { ArrowUpRight, ChevronDown, Coins, Search, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button, LinkButton } from "@/components/ui/Button";
import { ConnectButton } from "@/components/ui/ConnectButton";
import { solscanAccount, TOKEN_PROGRAM_ID } from "@/lib/config";
import { directAuthority, inspectAddress, type Inspection } from "@/lib/discover/stranded";
import { ReviewError, sol } from "@/lib/discover/transaction";
import { gaslessQuote } from "@/lib/cleanup";
import { excessTotals, recoveryQuote, type Stranded } from "@/lib/excess";
import { parseAddress } from "@/lib/scan";
import { plural, shortAddress } from "@/lib/format";

function guidance(item: Inspection, wallet?: string) {
  if (item.native) return "This account holds wrapped SOL. Its backing SOL is excluded from recovery.";
  if (!item.excess) return "There’s no SOL above the rent minimum on this account.";
  if (item.multisig) return "Recovery requires " + item.multisig.required + " of " + item.multisig.signers.length +
    " multisig approvals. Use your multisig signing workflow to withdraw the excess.";
  if (!item.authority || item.authority === item.address) return "The account itself must sign. This balance can’t be recovered with a personal wallet.";
  if (!directAuthority(item)) return "This authority is a program address. Recovery must go through the controlling program.";
  if (wallet === item.authority) return "You control this account. Recovery leaves the account open and its tokens untouched.";
  const role = item.kind === "Mint" ? "mint authority" : "token owner";
  return "Only the " + role + " can withdraw the excess." + (wallet ? " Your connected wallet doesn’t match." : "");
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
      <dt className="text-14 text-meta">{label}</dt>
      <dd className="min-w-0 select-all font-mono text-14 text-hi [overflow-wrap:anywhere] sm:ml-auto">{value}</dd>
    </div>
  );
}

type RecoveryStatus = { sponsored?: boolean; blocked?: string };

export function StrandedCard({ item, review, busy, sponsored, blocked }: RecoveryStatus & {
  item: Inspection; review?: (item: Inspection) => void; busy?: boolean;
}) {
  const wallet = useWallet().publicKey?.toBase58();
  const eligible = directAuthority(item);
  const matches = eligible && item.authority === wallet;
  const quote = eligible ? (matches && sponsored ? gaslessQuote(item.excess) : recoveryQuote(item.excess)) : null;
  const badge = item.native ? "Wrapped SOL" : !item.excess ? "No excess" : item.multisig ? "Multisig required" :
    matches ? "Your authority" : "Authority required";
  return (
    <article className="relative isolate overflow-hidden rounded-3xl border border-line bg-raised p-5 shadow-[0_24px_56px_-32px_rgb(var(--shadow-ink)/0.32)] sm:p-7">
      <div aria-hidden className="pointer-events-none absolute -right-20 -top-32 -z-10 size-80 rounded-full bg-[radial-gradient(circle,rgb(100_149_237/0.18),transparent_65%)]" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-16 font-medium text-hi">
          <Coins size={18} className="text-accent-ink" aria-hidden />{item.kind}
          <span className="text-12 font-normal text-meta">{item.program === TOKEN_PROGRAM_ID ? "SPL Token" : "Token-2022"}</span>
        </h2>
        <span className="rounded-full border border-line bg-base px-2.5 py-1 text-12 text-mid">{badge}</span>
      </div>
      <a className="mt-2 flex items-center gap-2 break-all font-mono text-14 text-mid hover:text-accent-ink"
        href={solscanAccount(item.address)} target="_blank" rel="noopener noreferrer">
        <span className="select-all">{item.address}</span><ArrowUpRight size={14} aria-hidden />
        <span className="sr-only">View on Solscan</span>
      </a>
      <p className="mt-6 text-14 text-mid">Stranded SOL</p>
      <p className="mt-1 font-mono text-[23px] leading-tight tracking-tight text-accent-ink [overflow-wrap:anywhere] sm:text-32">{sol(item.excess)}</p>
      <dl className="mt-4 divide-y divide-line border-y border-line">
        <Field label="SOL balance" value={sol(item.balance)} />
        <Field label="Rent-exempt minimum" value={sol(item.reserve)} />
        {quote && !blocked && <Field label={matches && sponsored ? "Gasless return after fees" : "Return after service fee, before network costs"} value={sol(quote.net)} />}
        {item.mint && <Field label="Mint" value={item.mint} />}
        {item.kind !== "Multisig" && <Field label={item.kind === "Mint" ? "Mint authority" : "Token owner"} value={item.authority ?? "Revoked"} />}
        {item.kind === "Mint" && <>
          <Field label="Freeze authority" value={item.freezeAuthority ?? "None"} />
          <Field label="Raw supply" value={item.supply + " · " + item.decimals + " decimals"} />
        </>}
      </dl>
      {item.multisig && <details className="mt-3 text-14 text-mid">
        <summary className="cursor-pointer">Signers · {item.multisig.required} of {item.multisig.signers.length}</summary>
        <ul className="mt-2 space-y-1 break-all font-mono text-12">{item.multisig.signers.map((key, i) => <li key={i}>{key}</li>)}</ul>
      </details>}
      <p className="mt-4 flex gap-2 text-14 text-mid"><ShieldCheck size={16} className="mt-1 shrink-0" aria-hidden />{guidance(item, wallet)}</p>
      {eligible && !review && !wallet && <ConnectButton variant="primary" goToApp={false} className="mt-4" label="Connect authority wallet" />}
      {matches && blocked && <p role="status" className="mt-3 text-14 text-warn">{blocked}</p>}
      {matches && (review ?
        <Button className="mt-4" variant="primary" disabled={busy || !!blocked} onClick={() => review(item)}>{sponsored ? "Review gasless recovery" : "Review recovery"}</Button> :
        <LinkButton className="mt-4" variant="primary" href={"/app?stranded=" + item.address}>Recover in App <ArrowUpRight size={16} aria-hidden /></LinkButton>)}
    </article>
  );
}

function Sources({ data, select }: { data: Stranded; select?: (address: string) => void }) {
  const [limit, setLimit] = useState(6);
  const { total, included } = excessTotals(data);
  return (
    <>
      {total > 0n && <p className="mt-2 text-12 text-meta">Amounts show the full excess before service and network fees.</p>}
      {data.partial && <p className="mt-2 text-12 text-warn">Some rent minimums couldn’t be verified. The total may be incomplete.</p>}
      {select && included > 0n && <p className="mt-2 text-14 text-mid">{sol(included)} is already included in empty account refunds. Recover it separately only to keep those accounts open.</p>}
      <ul className="mt-2 divide-y divide-line">
        {data.items.slice(0, limit).map((item) => {
          const content = <>
            <span className="text-left">{item.kind} <span className="font-mono text-meta">{shortAddress(item.address, 5)}</span>
              {item.inRent && <span className="ml-2 text-12 text-meta">In refund</span>}</span>
            <span className="inline-flex items-center gap-1 font-mono text-accent-ink">{sol(item.excess)}<ArrowUpRight size={15} aria-hidden /></span>
          </>;
          const style = "flex w-full flex-wrap items-center justify-between gap-2 py-3 text-14 text-hi hover:bg-overlay";
          return <li key={item.address}>{select ?
            <button className={style} type="button" onClick={() => select(item.address)}>{content}</button> :
            <Link className={style} prefetch={false} href={"/check/" + item.address}>{content}</Link>}</li>;
        })}
      </ul>
      {limit < data.items.length && <Button size="sm" className="mt-2" onClick={() => setLimit(limit + 12)}>Show more</Button>}
    </>
  );
}

export function StrandedSummary({ data }: { data: Stranded }) {
  const { total, included } = excessTotals(data);
  return (
    <details className="mt-4 border-t border-line pt-4 text-14 text-mid">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
        <span>Stranded SOL{data.partial && total > 0n && <span className="ml-2 text-12 text-warn">Partial</span>}</span>
        <span className="inline-flex items-center gap-2">
          {total > 0n ? <span className="font-mono text-16 text-accent-ink">{sol(total)}</span> : data.partial ? "Incomplete" : "None found"}
          <ChevronDown size={15} aria-hidden />
        </span>
        {included > 0n && <span className="basis-full text-12 text-meta">Includes {sol(included)} in empty account refunds</span>}
      </summary>
      <p className="mt-2 text-12">Checks owned token accounts and their mints where this wallet has mint authority. Paste any other mint or multisig directly above.</p>
      <Sources data={data} />
    </details>
  );
}

function Lookup({ address, review, busy, ...status }: RecoveryStatus & { address: string; review: (item: Inspection) => void; busy: boolean }) {
  const { connection } = useConnection();
  const [item, setItem] = useState<Inspection>();
  const detail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (detail.current && detail.current.getBoundingClientRect().top < 72) {
      detail.current.scrollIntoView({ block: "start" });
    }
  }, []);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    const key = parseAddress(address);
    if (!key) {
      setError("Enter a valid Solana address.");
      return;
    }
    inspectAddress(connection, key).then((value) => {
      if (cancelled) return;
      if (value) setItem(value);
      else setError("Enter an SPL mint, token account or multisig address.");
    }).catch((e) => {
      if (!cancelled) setError(e instanceof ReviewError ? e.message : "Couldn’t check this address. Try again.");
    });
    return () => { cancelled = true; };
  }, [address, connection]);
  return <div ref={detail} aria-live="polite" className="mt-5 scroll-mt-24">
    {item ? <StrandedCard {...status} item={item} review={review} busy={busy} /> :
      <p className={error ? "text-14 text-warn" : "text-14 text-mid"}>{error || "Checking the balance and rent minimum…"}</p>}
  </div>;
}

export function RecoveryPanel({ data, initial, open, toggle, busy, review, demo, ...status }: RecoveryStatus & {
  demo?: (item: Stranded["items"][number]) => void;
  data: Stranded; initial: string; open: boolean; toggle: () => void; busy: boolean; review: (item: Inspection) => void;
}) {
  const [value, setValue] = useState(initial);
  const [query, setQuery] = useState(initial);
  const [attempt, setAttempt] = useState(0);
  const { total, included } = excessTotals(data);
  const check = (address: string) => {
    if (demo) {
      const item = data.items.find((a) => a.address === address);
      if (item && !busy) demo(item);
      return;
    }
    setValue(address);
    setQuery(address.trim());
    setAttempt((n) => n + 1);
  };
  return (
    <section aria-label="Stranded SOL" className="mt-3 overflow-hidden rounded-2xl border border-line bg-raised">
      <button type="button" aria-expanded={open} aria-controls="wallet-excess" disabled={busy} onClick={toggle}
        className="flex w-full items-center gap-3 px-5 py-4 text-left transition-colors hover:bg-overlay sm:px-6">
        <Coins size={20} className="shrink-0 text-accent-ink" aria-hidden />
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <span className="text-16 font-medium text-hi">Stranded SOL</span>
          {total > 0n ? <span className="font-mono text-14 text-accent-ink">{sol(total)} · {plural(data.items.length, "account")}{included > 0n && " · Includes empty accounts"}{data.partial && " · Partial"}</span> :
            <span className="text-14 text-mid">{data.partial ? "Incomplete scan" : "Check a mint or token account"}</span>}
        </span>
        <ChevronDown size={17} className={open ? "rotate-180" : ""} aria-hidden />
      </button>
      {open && <div id="wallet-excess" className="grid items-start gap-6 border-t border-line p-5 sm:p-6 lg:grid-cols-[2fr_3fr]">
        <div className="min-w-0">
          <h3 className="text-16 font-medium text-hi">Keep your accounts open</h3>
          {demo ? <p className="mt-1 text-14 text-mid">Choose a sample account to preview recovering the excess SOL while leaving the rent in place.</p> : <>
          <p className="mt-1 text-14 text-mid">Recover only the SOL above the rent minimum. We checked your token accounts and associated mints you control. Check other addresses individually.</p>
          <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); check(value); }}>
            <input className="h-10 min-w-0 flex-1 rounded-[10px] border border-line bg-base px-3 font-mono text-14 text-hi placeholder:text-meta focus-visible:border-accent"
              placeholder="Mint, token account or multisig" aria-label="Mint, token account or multisig" value={value}
              autoComplete="off" spellCheck={false} autoCapitalize="off" onChange={(e) => { setQuery(""); setValue(e.target.value); }} />
            <Button type="submit" disabled={!value.trim() || busy}><Search size={15} aria-hidden />Check</Button>
          </form>
          {query && <Lookup {...status} key={attempt} address={query} review={review} busy={busy} />}
          </>}
        </div>
        <div className="min-w-0">
          <h3 className="text-16 font-medium text-hi">{total ? "Choose an account to inspect" : data.partial ? "Some accounts couldn’t be checked" : "No stranded SOL found"}</h3>
          <Sources data={data} select={check} />
        </div>
      </div>}
    </section>
  );
}
