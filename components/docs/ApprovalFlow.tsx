import { motion, useInView } from "framer-motion";
import { useReducedMotion } from "./useReducedMotion";
import { RotateCcw, Wallet } from "lucide-react";
import { useRef, useState } from "react";

const sources = ["pump.webp", "raydium.png", "meteora.png"];

/** One signing request fans out into separate on-chain confirmations. */
export function ApprovalFlow() {
  const ref = useRef<HTMLElement>(null);
  const visible = useInView(ref, { once: true, amount: 0.5 });
  const reduce = useReducedMotion();
  const [run, setRun] = useState(0);
  const play = visible && !reduce;

  return (
    <figure ref={ref} className="rounded-2xl border border-line bg-raised p-4">
      <figcaption className="flex items-center justify-between gap-2 text-12 text-meta">
        Example with batch signing
        {!reduce && (
          <button type="button" onClick={() => setRun((r) => r + 1)} className="inline-flex items-center gap-1.5 rounded-lg px-1 py-1 hover:text-hi">
            <RotateCcw size={12} aria-hidden /> Replay
          </button>
        )}
      </figcaption>
      <svg key={run} viewBox="0 0 400 138" aria-hidden className="mx-auto block w-full max-w-[480px] text-accent">
        {sources.map((logo, i) => {
          const y = 25 + i * 44;
          const delay = 1.3 + i * 0.32;
          return (
            <g key={logo}>
              {[
                `M84 ${y} C132 ${y} 132 69 175 69`,
                `M225 69 C268 69 268 ${y} 316 ${y}`,
              ].map((d, side) => (
                <g key={d} fill="none" stroke="currentColor" strokeLinecap="round">
                  <path d={d} opacity=".22" />
                  {play && <motion.path d={d} strokeWidth="3" initial={{ pathLength: 0, pathOffset: 0 }}
                    animate={{ pathLength: [0, 0.22, 0], pathOffset: [0, 0.39, 1] }}
                    transition={{ duration: 0.72, delay: side ? delay - 0.64 : i * 0.13, ease: "easeInOut" }} />}
                </g>
              ))}
              <image href={`/protocols/${logo}`} x="52" y={y - 15} width="30" height="30" style={{ clipPath: "circle(50%) fill-box" }} />
              <circle cx="333" cy={y} r="14" fill="currentColor" fillOpacity=".1" stroke="currentColor" strokeOpacity=".5" />
              <motion.path d={`M327 ${y} l4 4 8 -8`} stroke="var(--accent-ink)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none"
                initial={{ pathLength: reduce ? 1 : 0 }} animate={{ pathLength: visible || reduce ? 1 : 0 }} transition={{ duration: play ? 0.28 : 0, delay: play ? delay : 0 }} />
            </g>
          );
        })}
        {play && <motion.circle cx="200" cy="69" fill="currentColor" initial={{ r: 20, opacity: 0 }}
          animate={{ r: [20, 45], opacity: [0.25, 0] }} transition={{ delay: 0.85, duration: 0.85 }} />}
        <rect x="175" y="44" width="50" height="50" rx="15" fill="var(--bg-raised)" stroke="currentColor" />
        <Wallet x="188" y="57" size={24} className="text-accent-ink" strokeWidth={1.6} />
      </svg>
      <div className="mx-auto grid max-w-[480px] grid-cols-3 text-center text-12 text-mid">
        <span>3 claims</span><span className="font-medium text-accent-ink">1 wallet request</span><span>3 confirmations</span>
      </div>
    </figure>
  );
}
