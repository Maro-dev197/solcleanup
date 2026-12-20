"use client";

/**
 * Oversized, low-contrast wordmark that closes every page: the whole word,
 * filled with a soft top-to-bottom fade (lighter at the top). Decorative
 * (aria-hidden). Letters rise in once when it scrolls into view; after that,
 * the letters near the mouse lift in a small wave as it passes over.
 */
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform, type MotionValue, type Variants } from "framer-motion";
import { useRef } from "react";

const LETTERS = "SolCleanup".split("");
const REACH = 240; // px either side of the cursor that still feels the wave

const row: Variants = { hidden: {}, shown: { transition: { staggerChildren: 0.04 } } };
const letter: Variants = {
  hidden: { y: "30%", opacity: 0 },
  shown: { y: "0%", opacity: 1, transition: { duration: 0.9, ease: [0.16, 1, 0.3, 1] } },
};

function Letter({ ch, mouseX }: { ch: string; mouseX: MotionValue<number> }) {
  const ref = useRef<HTMLSpanElement>(null);
  const pull = useTransform(mouseX, (x) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || !Number.isFinite(x)) return 0;
    const d = Math.abs(x - (r.left + r.width / 2));
    return Math.max(0, 1 - d / REACH);
  });
  const k = useSpring(pull, { stiffness: 260, damping: 18, mass: 0.6 });
  const y = useTransform(k, (v) => `${-v * 12}%`);
  const scale = useTransform(k, (v) => 1 + v * 0.06);

  return (
    <motion.span variants={letter} className="inline-block motion-reduce:transform-none! motion-reduce:opacity-100!">
      <motion.span
        ref={ref}
        style={{ y, scale }}
        className="inline-block origin-bottom bg-[linear-gradient(to_bottom,var(--wordmark-top),var(--wordmark-bottom))] bg-clip-text text-transparent"
      >
        {ch}
      </motion.span>
    </motion.span>
  );
}

export function FooterWordmark() {
  const reduce = useReducedMotion();
  const mouseX = useMotionValue(Number.POSITIVE_INFINITY);

  return (
    <div aria-hidden className="select-none overflow-hidden">
      <motion.p
        variants={row}
        initial="hidden"
        whileInView="shown"
        viewport={{ once: true, amount: 0.3 }}
        onMouseMove={reduce ? undefined : (e) => mouseX.set(e.clientX)}
        onMouseLeave={() => mouseX.set(Number.POSITIVE_INFINITY)}
        className="mx-auto flex w-fit max-w-full justify-center whitespace-nowrap px-6 pb-1 pt-[4vw] text-[min(15.5vw,186px)] font-bold leading-[1.05] tracking-[-0.045em] md:pt-12"
      >
        {LETTERS.map((ch, i) => (
          <Letter key={i} ch={ch} mouseX={mouseX} />
        ))}
      </motion.p>
    </div>
  );
}
