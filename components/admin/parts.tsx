"use client";

/** Small building blocks and formatters for the admin dashboard. */
import { motion } from "framer-motion";
import type { ReactNode } from "react";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";

export const LAMPORTS = 1_000_000_000;
export const sol = (lamports: number, digits = 4) => (lamports / LAMPORTS).toFixed(digits);
export const short = (s: string, n = 4) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
export const int = (n: number) => Math.round(n).toLocaleString("en-US");

/** Logged URLs are encoded; show them the way they were typed. */
export function readable(path: string): string {
  try {
    return decodeURIComponent(path.replace(/\+/g, " "));
  } catch {
    return path;
  }
}

export function flag(code: string | null | undefined): string {
  if (!code || !/^[A-Z]{2}$/i.test(code)) return "🌐";
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)));
}

export function ago(iso: string | number): string {
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const rise = {
  hidden: { opacity: 0, y: 14 },
  show: (i = 0) => ({ opacity: 1, y: 0, transition: { duration: 0.5, delay: i * 0.05, ease: [0.16, 1, 0.3, 1] as const } }),
};

export function Card({
  title,
  icon,
  action,
  children,
  className = "",
  index = 0,
}: {
  title?: string;
  icon?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  index?: number;
}) {
  return (
    <motion.section
      variants={rise}
      initial="hidden"
      animate="show"
      custom={index}
      className={`relative min-w-0 rounded-2xl border border-line bg-raised p-4 shadow-[0_18px_40px_-28px_rgb(var(--shadow-ink)/0.45)] sm:p-6 ${className}`}
    >
      {title && (
        <header className="mb-4 flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-16 font-medium text-hi">
            {icon && <span className="text-accent-ink">{icon}</span>}
            {title}
          </h2>
          {action}
        </header>
      )}
      {children}
    </motion.section>
  );
}

export function Kpi({
  label,
  value,
  format = int,
  foot,
  icon,
  tone = "default",
  index = 0,
}: {
  label: string;
  value: number;
  format?: (n: number) => string;
  foot?: string;
  icon: ReactNode;
  tone?: "default" | "accent" | "danger";
  index?: number;
}) {
  const color = tone === "accent" ? "text-accent-ink" : tone === "danger" ? "text-danger" : "text-hi";
  return (
    <motion.div
      variants={rise}
      initial="hidden"
      animate="show"
      custom={index}
      whileHover={{ y: -3 }}
      className="relative overflow-hidden rounded-2xl border border-line bg-raised p-4 sm:p-5"
    >
      {tone === "accent" && <div aria-hidden className="pointer-events-none absolute -right-10 -top-12 size-32 rounded-full bg-accent opacity-[0.14] blur-2xl" />}
      {tone === "danger" && <div aria-hidden className="pointer-events-none absolute -right-10 -top-12 size-32 rounded-full bg-danger opacity-[0.12] blur-2xl" />}
      <div className="relative flex items-center gap-2 text-14 text-mid">
        <span className={tone === "default" ? "text-meta" : color}>{icon}</span>
        {label}
      </div>
      <AnimatedNumber value={value} format={format} className={`relative mt-3 block font-mono text-32 leading-none tnum ${color}`} />
      {foot && <p className="relative mt-2 text-12 text-meta">{foot}</p>}
    </motion.div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  id = "seg",
  size = "md",
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  /** Unique per control on the page, so each one's pill animates on its own. */
  id?: string;
  size?: "sm" | "md";
  label?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="relative inline-flex rounded-xl border border-line bg-raised p-1">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`relative rounded-lg transition-colors ${size === "sm" ? "h-7 px-2.5 text-12" : "h-8 px-3 text-14"} ${value === o.value ? "text-hi" : "text-meta hover:text-hi"}`}
        >
          {value === o.value && (
            <motion.span layoutId={`${id}-pill`} className="absolute inset-0 rounded-lg bg-overlay" transition={{ type: "spring", stiffness: 500, damping: 40 }} />
          )}
          <span className="relative">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

export type Level = "attacking" | "suspicious" | "harmless";

export function LevelBadge({ level, banned }: { level: Level; banned?: boolean }) {
  if (banned) return <span className="rounded-md border border-line bg-overlay px-2 py-0.5 text-12 text-meta">Banned</span>;
  const styles: Record<Level, string> = {
    attacking: "border-[rgb(185_58_38/0.35)] bg-[rgb(185_58_38/0.08)] text-danger",
    suspicious: "border-[rgb(154_91_0/0.35)] bg-[rgb(154_91_0/0.08)] text-warn",
    harmless: "border-line bg-overlay text-meta",
  };
  const label: Record<Level, string> = { attacking: "Attacking", suspicious: "Suspicious", harmless: "Harmless" };
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-12 font-medium ${styles[level]}`}>
      {level === "attacking" && (
        <span className="relative flex size-1.5">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-danger opacity-75 motion-reduce:animate-none" />
          <span className="relative inline-flex size-1.5 rounded-full bg-danger" />
        </span>
      )}
      {label[level]}
    </span>
  );
}

export function ScoreBar({ score }: { score: number }) {
  const color = score >= 60 ? "bg-danger" : score >= 25 ? "bg-warn" : "bg-accent";
  return (
    <div className="flex items-center gap-2" aria-label={`Risk score ${score} out of 100`}>
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-overlay">
        <motion.div className={`h-full rounded-full ${color}`} initial={{ width: 0 }} animate={{ width: `${score}%` }} transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }} />
      </div>
      <span className="w-7 font-mono text-12 tnum text-mid">{score}</span>
    </div>
  );
}

/** Animated bar chart for a daily series. */
export function Bars({
  data,
  label,
  format = int,
}: {
  /** `tick` is the short label under the chart and in the tooltip (defaults to MM-DD of `day`). */
  data: { day: string; value: number; tick?: string }[];
  label: string;
  format?: (n: number) => string;
}) {
  const tick = (d: { day: string; tick?: string } | undefined) => d?.tick ?? d?.day.slice(5);
  const max = Math.max(1, ...data.map((d) => d.value));
  if (data.length === 0 || data.every((d) => d.value === 0)) return <p className="py-10 text-center text-14 text-meta">No data yet for this period.</p>;
  return (
    <div>
      <div className="flex h-32 items-end justify-center gap-1" role="img" aria-label={label}>
        {data.map((d, i) => (
          <div key={d.day} className="group relative flex h-full max-w-7 flex-1 items-end">
            <motion.div
              className="w-full rounded-t-[3px] bg-[var(--chart-bar)] opacity-80 group-hover:opacity-100"
              initial={{ height: 0 }}
              animate={{ height: `${Math.max(3, (d.value / max) * 100)}%` }}
              transition={{ duration: 0.6, delay: i * 0.02, ease: [0.16, 1, 0.3, 1] }}
            />
            <span className="pointer-events-none absolute -top-7 left-1/2 z-10 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-line bg-raised px-2 py-0.5 text-12 text-hi group-hover:block">
              {tick(d)} · {format(d.value)}
            </span>
          </div>
        ))}
      </div>
      <div className={`mt-2 flex font-mono text-12 text-meta ${data.length > 1 ? "justify-between" : "justify-center"}`}>
        <span>{tick(data[0])}</span>
        {data.length > 1 && <span>{tick(data.at(-1))}</span>}
      </div>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-8 text-center text-14 text-meta">{children}</p>;
}
