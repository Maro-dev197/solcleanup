import { notFound } from "next/navigation";
import { ShareCard } from "@/components/ui/ShareCard";
import { formatSol, plural } from "@/lib/format";

export default function ShareDemo() {
  if (process.env.NODE_ENV !== "development") notFound();

  return (
    <main id="main" className="mx-auto max-w-[720px] px-6 pb-40 pt-32 sm:pt-40">
      <h1 className="heading text-32 font-medium text-hi sm:text-48">Share card demo</h1>
      <p className="mt-3 text-16 text-mid">Try both cards with example amounts. No wallet needed.</p>
      <div className="mt-8 divide-y divide-line rounded-3xl border border-line bg-raised px-6 sm:px-8">
        {[
          { title: "Latest claim", lamports: 69_450_000, count: 3, portfolio: false },
          { title: "Portfolio total", lamports: 480_000_000, count: 24, portfolio: true },
        ].map(({ title, lamports, count, portfolio }) => (
          <section key={title} className="flex flex-wrap items-center justify-between gap-5 py-6 sm:py-8">
            <div>
              <h2 className="text-14 text-mid">{title} · {plural(count, portfolio ? "claim" : "transaction")}</h2>
              <p className="mt-2 font-mono text-32 font-medium text-accent-ink tnum">{formatSol(lamports)} SOL</p>
            </div>
            <ShareCard lamports={lamports} count={count} portfolio={portfolio} />
          </section>
        ))}
      </div>
    </main>
  );
}
