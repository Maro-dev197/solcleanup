"use client";

/**
 * Segmented control whose selection travels as a glass lens. At rest the
 * selection is a solid pill. On change the pill lifts into a lens (taller
 * than the track, clear, rimmed, casting a shadow) that magnifies the labels
 * it passes over, overshoots slightly, then settles back into a pill.
 *
 * The magnification is real: the lens holds a copy of the labels, offset so
 * they line up with the track, and the lens's own swell scales that copy.
 * Reduced motion: the pill moves without the lens.
 */
import { animate, motion, useMotionValue, useReducedMotion, useSpring, useTransform } from "framer-motion";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export type LensOption<T extends string> = { key: T; label: string };

const SPRING = { stiffness: 380, damping: 26, mass: 0.9 }; // a small overshoot, as in the reference

export function LensTabs<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: LensOption<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  const reduce = useReducedMotion();
  const track = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<T, HTMLButtonElement>());
  const placed = useRef(false);
  const [ready, setReady] = useState(false);

  const x = useSpring(0, SPRING);
  const w = useSpring(0, SPRING);
  const lens = useMotionValue(0); // 0 = pill, 1 = lens

  // The lens swells past the track and clears; the pill's fill fades out under it.
  const scaleX = useTransform(lens, (l) => 1 + l * 0.14);
  const scaleY = useTransform(lens, (l) => 1 + l * 0.32);
  const fill = useTransform(lens, (l) => 1 - l);
  const glass = useTransform(lens, (l) => Math.min(1, l * 1.6));
  const shadow = useTransform(lens, (l) => 0.45 + l * 0.55);
  const copyX = useTransform(x, (v) => -v);

  const place = useCallback(
    (jump: boolean) => {
      const b = buttons.current.get(value);
      if (!b) return;
      if (jump) {
        x.jump(b.offsetLeft);
        w.jump(b.offsetWidth);
      } else {
        x.set(b.offsetLeft);
        w.set(b.offsetWidth);
      }
    },
    [value, x, w],
  );

  // First placement, and on every resize: no motion.
  useLayoutEffect(() => {
    place(true);
    placed.current = true;
    setReady(true);
    const el = track.current;
    if (!el) return;
    const ro = new ResizeObserver(() => place(true));
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Every change after that: travel as a lens.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (reduce) return place(true);
    place(false);
    const c = animate(lens, [lens.get(), 1, 1, 0], { duration: 0.55, times: [0, 0.16, 0.55, 1], ease: ["easeOut", "linear", "easeInOut"] });
    return () => c.stop();
  }, [value, reduce, place, lens]);

  const select = (i: number) => {
    const o = options[(i + options.length) % options.length];
    if (o) {
      onChange(o.key);
      buttons.current.get(o.key)?.focus();
    }
  };

  return (
    <div ref={track} role="radiogroup" aria-label={label} className="relative isolate inline-flex w-fit shrink-0 self-start gap-1 sm:self-auto rounded-full bg-[var(--lens-track)] p-1">
      {/* The pill: shadow and solid fill, under the labels. */}
      <motion.span
        aria-hidden
        style={{ x, width: w, scaleX, scaleY, opacity: ready ? 1 : 0 }}
        className="absolute bottom-1 left-0 top-1 z-0 rounded-full"
      >
        <motion.span style={{ opacity: shadow }} className="absolute inset-0 rounded-full shadow-[0_8px_18px_-6px_rgb(var(--shadow-ink)/0.38),0_1px_2px_rgb(var(--shadow-ink)/0.1)]" />
        <motion.span style={{ opacity: fill }} className="absolute inset-0 rounded-full bg-[var(--lens-pill)]" />
      </motion.span>

      {options.map((o, i) => {
        const on = o.key === value;
        return (
          <button
            key={o.key}
            ref={(el) => {
              if (el) buttons.current.set(o.key, el);
              else buttons.current.delete(o.key);
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(o.key)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowDown") (e.preventDefault(), select(i + 1));
              if (e.key === "ArrowLeft" || e.key === "ArrowUp") (e.preventDefault(), select(i - 1));
            }}
            className={`relative z-10 rounded-full px-4 py-1.5 text-14 font-medium transition-colors duration-300 ${on ? "text-hi" : "text-meta hover:text-hi"}`}
          >
            {o.label}
          </button>
        );
      })}

      {/* The lens: over the labels, clear glass holding a magnified copy of them. */}
      {!reduce && (
        <motion.span
          aria-hidden
          style={{ x, width: w, scaleX, scaleY, opacity: glass }}
          className="pointer-events-none absolute bottom-1 left-0 top-1 z-20 overflow-hidden rounded-full [background:var(--lens-glass)] shadow-[inset_0_1px_0_var(--lens-rim),inset_0_-1px_0_var(--lens-rim),inset_0_3px_7px_rgb(var(--shadow-ink)/0.16),inset_1px_0_1px_rgb(255_80_150/0.16),inset_-1px_0_1px_rgb(0_170_255/0.18),0_0_0_0.5px_rgb(var(--shadow-ink)/0.2)]"
        >
          <motion.span style={{ x: copyX }} className="absolute -top-1 left-0 flex gap-1 p-1">
            {options.map((o) => (
              <span key={o.key} className="whitespace-nowrap rounded-full px-4 py-1.5 text-14 font-medium text-hi">
                {o.label}
              </span>
            ))}
          </motion.span>
        </motion.span>
      )}
    </div>
  );
}
