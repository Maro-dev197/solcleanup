"use client";

/**
 * Everything this wallet has reclaimed, as one running total from its first
 * claim to today. A staircase, because SOL arrives in steps: each riser is one
 * claim. The line draws itself left to right while the area fills in behind
 * it; the last step carries a pulsing dot. Hover for the date and the total
 * reached by then.
 */
import { motion, useReducedMotion } from "framer-motion";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatSol } from "@/lib/format";
import type { ClaimPoint } from "./ClaimsChart";

const H = 150;
const TOP = 18;
const DRAW = 1.6;

export function ReclaimCurve({ points }: { points: ClaimPoint[] }) {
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

  const steps = useMemo(() => {
    const sorted = [...points].sort((a, b) => a.time - b.time);
    let sum = 0;
    return sorted.map((p) => ({
      time: p.time,
      total: (sum += Math.max(0, p.receivedLamports)),
    }));
  }, [points]);

  if (steps.length === 0) return <div ref={wrap} style={{ height: H }} />;

  const t0 = steps[0]!.time;
  const t1 = Math.max(Date.now() / 1000, steps[steps.length - 1]!.time + 1);
  const total = steps[steps.length - 1]!.total || 1;
  const x = (t: number) => ((t - t0) / (t1 - t0)) * width;
  const y = (v: number) => H - 2 - (v / total) * (H - TOP - 2);

  let line = `M 0 ${y(0).toFixed(1)}`;
  for (const s of steps)
    line += ` H ${x(s.time).toFixed(1)} V ${y(s.total).toFixed(1)}`;
  line += ` H ${width}`;
  const area = `${line} V ${H} H 0 Z`;
  const end = { x: width, y: y(steps[steps.length - 1]!.total) };
  const hs = hover === null ? null : steps[hover];

  const onMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0);
    let i = -1;
    for (let k = 0; k < steps.length && steps[k]!.time <= t; k++) i = k;
    setHover(i < 0 ? null : i);
  };

  return (
    <div>
      <div
        ref={wrap}
        className="relative"
        style={{ height: H }}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        {width > 0 && (
          <svg
            width={width}
            height={H}
            aria-hidden
            className="block overflow-visible"
          >
            <defs>
              <linearGradient id="curve-fill" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="0%"
                  stopColor="var(--accent)"
                  stopOpacity="0.28"
                />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
              </linearGradient>
              <clipPath id="curve-reveal">
                <motion.rect
                  x={0}
                  y={0}
                  height={H + 20}
                  initial={{ width: reduce ? width : 0 }}
                  animate={{ width }}
                  transition={{
                    duration: reduce ? 0 : DRAW,
                    ease: [0.65, 0, 0.35, 1],
                  }}
                />
              </clipPath>
            </defs>
            <path
              d={area}
              fill="url(#curve-fill)"
              clipPath="url(#curve-reveal)"
            />
            <motion.path
              d={line}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2}
              strokeLinejoin="round"
              initial={{ pathLength: reduce ? 1 : 0 }}
              animate={{ pathLength: 1 }}
              transition={{
                duration: reduce ? 0 : DRAW,
                ease: [0.65, 0, 0.35, 1],
              }}
            />
            {hs && (
              <g>
                <line
                  x1={x(hs.time)}
                  x2={x(hs.time)}
                  y1={TOP - 6}
                  y2={H}
                  stroke="var(--border-hover)"
                  strokeDasharray="2 4"
                />
                <circle
                  cx={x(hs.time)}
                  cy={y(hs.total)}
                  r={4}
                  fill="var(--bg-raised)"
                  stroke="var(--accent)"
                  strokeWidth={2}
                />
              </g>
            )}
            <motion.g
              initial={{ opacity: reduce ? 1 : 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: reduce ? 0 : DRAW - 0.1, duration: 0.3 }}
            >
              {!reduce && (
                <motion.circle
                  cx={end.x}
                  cy={end.y}
                  r={5}
                  fill="var(--accent)"
                  initial={{ opacity: 0.5, scale: 1 }}
                  animate={{ opacity: 0, scale: 3.2 }}
                  transition={{
                    duration: 1.8,
                    repeat: Infinity,
                    ease: "easeOut",
                    delay: DRAW,
                  }}
                  style={{ transformOrigin: `${end.x}px ${end.y}px` }}
                />
              )}
              <circle
                cx={end.x}
                cy={end.y}
                r={4.5}
                fill="var(--accent)"
                stroke="var(--bg-raised)"
                strokeWidth={2}
              />
            </motion.g>
          </svg>
        )}
        {hs && (
          <div
            className="pointer-events-none absolute -top-2 z-10 w-max -translate-x-1/2 -translate-y-full rounded-xl border border-line bg-raised px-3 py-2 text-12 shadow-[0_12px_28px_-12px_rgb(var(--shadow-ink)/0.35)]"
            style={{ left: Math.min(width - 70, Math.max(70, x(hs.time))) }}
          >
            <p className="text-meta">
              {new Date(hs.time * 1000).toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </p>
            <p className="mt-0.5 font-mono text-14 text-accent-ink tnum">
              {formatSol(hs.total)} SOL
            </p>
            <p className="text-mid">
              reclaimed by then · transaction {hover! + 1} of {steps.length}
            </p>
          </div>
        )}
      </div>
      <div className="mt-2 flex justify-between text-12 text-meta">
        <span>
          {new Date(t0 * 1000).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
          })}
        </span>
        <span>Today</span>
      </div>
    </div>
  );
}
