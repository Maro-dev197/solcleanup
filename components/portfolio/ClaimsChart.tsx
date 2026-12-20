"use client";

/**
 * SOL reclaimed per day / month / year. Single series, so no legend (the card
 * title names it). Bars rise from the baseline with a spring on load; on a
 * range change the bars that exist in both ranges morph to their new size and
 * place, extra ones sink away and new ones rise. Hover or focus a column for
 * its exact numbers: the highlight and the tooltip glide between columns.
 */
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatSol } from "@/lib/format";

export type Range = "day" | "month" | "year";

export interface ClaimPoint {
  time: number; // unix seconds
  receivedLamports: number;
  closed: number | null;
  burned: number | null;
}

interface Bucket {
  key: string;
  label: string;
  long: string;
  lamports: number;
  claims: number;
  closed: number | null;
}

const H = 185;
const PAD = { top: 16, right: 8, bottom: 30, left: 52 };
const R = 5; // rounded data end; the baseline stays flat (clipped)

function buckets(points: ClaimPoint[], range: Range): Bucket[] {
  const now = new Date();
  const out: Bucket[] = [];
  const blank = { lamports: 0, claims: 0, closed: 0 };
  if (range === "day") {
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      out.push({
        key: d.toDateString(),
        label: d.toLocaleDateString("en-US", { day: "numeric" }),
        long: d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
        ...blank,
      });
    }
  } else if (range === "month") {
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      out.push({
        key: `${d.getFullYear()}-${d.getMonth()}`,
        label: d.toLocaleDateString("en-US", { month: "short" }),
        long: d.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
        ...blank,
      });
    }
  } else {
    const first = points.length ? Math.min(...points.map((p) => new Date(p.time * 1000).getFullYear())) : now.getFullYear();
    const start = Math.min(first, now.getFullYear() - 4);
    for (let y = start; y <= now.getFullYear(); y++) out.push({ key: String(y), label: String(y), long: String(y), ...blank });
  }
  const index = new Map(out.map((b, i) => [b.key, i]));
  for (const p of points) {
    const d = new Date(p.time * 1000);
    const k = range === "day" ? new Date(d.getFullYear(), d.getMonth(), d.getDate()).toDateString() : range === "month" ? `${d.getFullYear()}-${d.getMonth()}` : String(d.getFullYear());
    const i = index.get(k);
    const b = i === undefined ? undefined : out[i];
    if (!b) continue;
    b.lamports += Math.max(0, p.receivedLamports);
    b.claims += 1;
    b.closed = b.closed == null || p.closed == null ? null : b.closed + p.closed;
  }
  return out;
}

/** A "nice" axis max. */
function scaleMax(v: number): number {
  if (v <= 0) return 0.01e9;
  const exp = 10 ** Math.floor(Math.log10(v));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * exp >= v) ?? 10;
  return step * exp;
}

export function ClaimsChart({ points, range, count = false, color = "var(--chart-bar)", loading = false }: {
  points: ClaimPoint[]; range: Range; count?: boolean; color?: string; loading?: boolean;
}) {
  const reduce = useReducedMotion();
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const data = useMemo(() => buckets(points, range), [points, range]);
  const value = (b: Bucket) => count ? b.claims : b.lamports;
  const peak = Math.max(0, ...data.map(value));
  const max = count ? Math.max(2, Math.ceil(peak / 2) * 2) : scaleMax(peak);
  const innerW = Math.max(0, width - PAD.left - PAD.right);
  const innerH = H - PAD.top - PAD.bottom;
  const base = PAD.top + innerH;
  const slot = innerW / Math.max(1, data.length);
  const barW = Math.max(4, Math.min(44, slot * 0.72));
  const y = (v: number) => base - (v / max) * innerH;
  const half = max / 2e9; // the middle gridline, in SOL: show it exactly
  const axisDigits = max < 0.1e9 || Math.abs(half * 100 - Math.round(half * 100)) > 1e-9 ? 3 : 2;
  const labelEvery = data.length > 15 ? 5 : width < 500 ? 2 : 1;
  const empty = peak === 0;
  const h = hover === null ? null : data[hover];
  const spring = reduce ? { duration: 0 } : { type: "spring" as const, stiffness: 170, damping: 22, mass: 0.9 };

  return (
    <div ref={wrap} className="relative" onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={H} role="img" aria-label={`${count ? "Transactions" : "SOL received"} per ${range}`} className="block overflow-visible">
          <defs>
            <linearGradient id="bar-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} />
              <stop offset="100%" stopColor={color} stopOpacity="0.55" />
            </linearGradient>
            <clipPath id="plot">
              <rect x={PAD.left} y={0} width={innerW} height={base} />
            </clipPath>
          </defs>

          {/* Grid + y labels: labels cross-fade when the scale changes */}
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(max * f)} y2={y(max * f)} stroke="var(--border)" strokeDasharray={f === 0 ? undefined : "2 5"} />
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.text
                  key={`${f}-${max}`}
                  x={PAD.left - 10}
                  y={y(max * f)}
                  dy="0.32em"
                  textAnchor="end"
                  fontSize="11"
                  fill="var(--text-meta)"
                  fontFamily="var(--font-geist-mono)"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.3 }}
                >
                  {count ? max * f : formatSol(max * f, axisDigits)}
                </motion.text>
              </AnimatePresence>
            </g>
          ))}

          {/* Hover column */}
          <motion.rect
            y={PAD.top}
            height={innerH}
            rx={8}
            fill="var(--bg-overlay)"
            initial={false}
            animate={{ x: PAD.left + (hover ?? 0) * slot + 2, width: Math.max(0, slot - 4), opacity: hover === null ? 0 : 1 }}
            transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 40 }}
          />

          {/* Bars: keyed by position, so a range change morphs them */}
          <g clipPath="url(#plot)">
            <AnimatePresence initial={!reduce}>
              {data.map((b, i) => {
                const top = value(b) > 0 ? Math.min(y(value(b)), base - 2) : base;
                return (
                  <motion.rect
                    key={i}
                    rx={R}
                    fill="url(#bar-fill)"
                    initial={{ x: PAD.left + i * slot + (slot - barW) / 2, width: barW, y: base, height: R }}
                    animate={{
                      x: PAD.left + i * slot + (slot - barW) / 2,
                      width: barW,
                      y: top,
                      height: base - top + R,
                      opacity: hover === null || hover === i ? 1 : 0.4,
                    }}
                    exit={{ y: base, height: R, opacity: 0 }}
                    transition={{ ...spring, delay: reduce ? 0 : i * 0.018, opacity: { duration: 0.2 } }}
                    style={{ pointerEvents: "none" }}
                  />
                );
              })}
            </AnimatePresence>
          </g>

          {/* X labels and hit targets */}
          {data.map((b, i) => (
            <g key={`${range}-${b.key}`}>
              <rect
                x={PAD.left + i * slot}
                y={PAD.top}
                width={slot}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                tabIndex={b.claims > 0 ? 0 : -1}
                aria-label={`${b.long}: ${formatSol(b.lamports)} SOL from ${b.claims} transactions`}
              />
              {i % labelEvery === 0 && (
                <motion.text
                  x={PAD.left + i * slot + slot / 2}
                  y={H - 8}
                  textAnchor="middle"
                  fontSize="11"
                  fill={hover === i ? "var(--text-hi)" : "var(--text-meta)"}
                  initial={reduce ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.4, delay: reduce ? 0 : 0.15 + i * 0.01 }}
                >
                  {b.label}
                </motion.text>
              )}
            </g>
          ))}
        </svg>
      )}

      {empty && <p className="pointer-events-none absolute inset-x-0 top-[38%] text-center text-14 text-meta">{loading ? "Checking activity…" : count ? "No transactions in this period" : "No SOL received in this period"}</p>}

      {/* Tooltip: glides between columns */}
      <AnimatePresence>
        {h && h.claims > 0 && hover !== null && (
          <motion.div
            key="tip"
            className="pointer-events-none absolute top-0 z-10 w-max rounded-xl border border-line bg-raised px-3 py-2 text-12 shadow-[0_12px_28px_-12px_rgb(var(--shadow-ink)/0.35)]"
            initial={{ opacity: 0, y: 6, left: Math.min(width - 80, Math.max(80, PAD.left + hover * slot + slot / 2)), x: "-50%" }}
            animate={{ opacity: 1, y: 0, left: Math.min(width - 80, Math.max(80, PAD.left + hover * slot + slot / 2)), x: "-50%" }}
            exit={{ opacity: 0, y: 6 }}
            transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 40 }}
          >
            <p className="text-meta">{h.long}</p>
            <p className="mt-1 font-mono text-14 text-accent-ink tnum">+{formatSol(h.lamports)} SOL</p>
            <p className="text-mid tnum">
              {h.claims} {h.claims === 1 ? "transaction" : "transactions"}{h.closed != null && ` · ${h.closed} accounts`}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
