"use client";

/**
 * Slide-to-confirm. Drag the knob to the end (or focus it and press Enter /
 * Space) to fire onConfirm once. Short of 90% it springs back. Changing
 * resetKey returns the knob to the start, e.g. after the flow is cancelled.
 *
 * Look: at rest the knob is a glossy pill. Pressed, it lifts into a glass
 * lens, bigger than the track, that magnifies the label it passes over (the
 * lens holds a copy of the label lined up with the track, so its own swell is
 * the magnification). At the end the lens settles into a cornflower knob with
 * a check and the track draws in around it. Reduced motion: no lens.
 */
import { animate, motion, useMotionValue, useReducedMotion, useSpring, useTransform } from "framer-motion";
import { Check, ChevronsRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

const KNOB = 48;
const PAD = 4;
const SETTLE = { type: "spring" as const, stiffness: 400, damping: 36 };

export function SlideToConfirm({
  label,
  onConfirm,
  disabled = false,
  resetKey,
  className = "",
  doneLabel = "Preparing your claim…",
}: {
  label: string;
  onConfirm: () => void;
  disabled?: boolean;
  resetKey?: unknown;
  className?: string;
  doneLabel?: string;
}) {
  const reduce = useReducedMotion();
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [done, setDone] = useState(false);
  const max = Math.max(0, width - KNOB - PAD * 2);

  const x = useMotionValue(0);
  const bedLeft = useMotionValue(0);
  const lens = useSpring(0, { stiffness: 420, damping: 26, mass: 0.8 });

  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setDone(false);
    lens.set(0);
    void animate(x, 0, SETTLE);
    void animate(bedLeft, 0, SETTLE);
  }, [resetKey, x, bedLeft, lens]);

  // Lens: swells past the track, the solid face clears to glass, the shadow drops further.
  const scale = useTransform(lens, (l) => 1 + l * 0.32);
  const face = useTransform(lens, (l) => 1 - l);
  const icon = useTransform(lens, (l) => 1 - l * 0.9);
  const glass = useTransform(lens, (l) => Math.min(1, l * 1.5));
  const lift = useTransform(lens, (l) => `0 ${6 + l * 10}px ${14 + l * 16}px -${4 + l * 2}px rgb(var(--shadow-ink) / ${0.32 + l * 0.12})`);
  // The label stays readable until the knob is most of the way across.
  const labelOpacity = useTransform(x, [max * 0.55, Math.max(1, max * 0.92)], [1, 0]);
  // The copy inside the lens is the label, offset so it lines up with the track.
  const copyX = useTransform(x, (v) => -(v + PAD));

  const press = (on: boolean) => {
    if (reduce || disabled || done) return;
    lens.set(on ? 1 : 0);
  };

  const complete = () => {
    if (done || disabled) return;
    setDone(true);
    lens.set(0);
    void animate(bedLeft, max, { type: "spring", stiffness: 300, damping: 32, delay: 0.05 });
    void animate(x, max, SETTLE).then(onConfirm);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      complete();
    }
  };

  return (
    <div ref={track} className={`relative h-14 select-none ${disabled ? "opacity-50" : ""} ${className}`}>
      {/* What happened, uncovered as the track draws in */}
      <motion.span
        aria-hidden={!done}
        role="status"
        initial={false}
        animate={{ opacity: done ? 1 : 0, x: done ? 0 : 12 }}
        transition={{ duration: 0.35, delay: done ? 0.2 : 0 }}
        className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-2 text-14 font-medium text-hi"
        style={{ right: KNOB + PAD * 3 }}
      >
        <span className="truncate">{done ? doneLabel : ""}</span>
      </motion.span>

      {/* The bed */}
      <motion.div
        aria-hidden
        style={{ left: bedLeft }}
        className="absolute inset-y-0 right-0 overflow-hidden rounded-full bg-overlay shadow-[inset_0_1px_2px_rgb(var(--shadow-ink)/0.12),inset_0_0_0_1px_var(--border)]"
      >
        <motion.span
          style={{ opacity: labelOpacity }}
          className="slide-shimmer absolute inset-y-0 left-0 flex items-center justify-center whitespace-nowrap pl-12 text-14 font-medium"
        >
          <span style={{ width: Math.max(0, width - 48) }} className="text-center">
            {label}
          </span>
        </motion.span>
      </motion.div>

      {/* The knob */}
      <motion.button
        type="button"
        aria-label={label}
        disabled={disabled}
        drag={disabled || done ? false : "x"}
        dragConstraints={{ left: 0, right: max }}
        dragElastic={0}
        dragMomentum={false}
        onPointerDown={() => press(true)}
        onPointerUp={() => press(false)}
        onPointerCancel={() => press(false)}
        onDragEnd={() => {
          press(false);
          if (x.get() >= max * 0.9) complete();
          else void animate(x, 0, { type: "spring", stiffness: 400, damping: 30 });
        }}
        onKeyDown={onKey}
        style={{ x, scale, width: KNOB, height: KNOB, top: PAD, left: PAD, boxShadow: lift }}
        className="absolute z-10 cursor-grab rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-raised)] active:cursor-grabbing disabled:cursor-not-allowed"
      >
        {/* Solid face: glossy at rest, cornflower once claimed */}
        <motion.span style={{ opacity: face }} className="absolute inset-0 overflow-hidden rounded-full">
          <span className="absolute inset-0 rounded-full [background:var(--knob-face)] shadow-[inset_0_1px_0_rgb(255_255_255/0.9),inset_0_-2px_5px_rgb(var(--shadow-ink)/0.08),0_0_0_0.5px_rgb(var(--shadow-ink)/0.14)]" />
          <motion.span
            initial={false}
            animate={{ opacity: done ? 1 : 0, scale: done ? 1 : 0.6 }}
            transition={{ type: "spring", stiffness: 380, damping: 24 }}
            className="absolute inset-0 rounded-full bg-accent shadow-[inset_0_1px_0_rgb(255_255_255/0.35)]"
          />
        </motion.span>

        {/* Glass lens: a magnified copy of the label behind it */}
        {!reduce && (
          <motion.span
            aria-hidden
            style={{ opacity: glass }}
            className="absolute inset-0 overflow-hidden rounded-full [background:var(--lens-glass)] shadow-[inset_0_1px_0_var(--lens-rim),inset_0_-1px_0_var(--lens-rim),inset_0_3px_8px_rgb(var(--shadow-ink)/0.16),inset_1px_0_1px_rgb(255_80_150/0.2),inset_-1px_0_1px_rgb(0_170_255/0.22),0_0_0_0.5px_rgb(var(--shadow-ink)/0.22)]"
          >
            <motion.span style={{ x: copyX, opacity: labelOpacity }} className="absolute -top-1 left-0 flex h-14 items-center whitespace-nowrap pl-12 text-14 font-medium text-hi">
              <span style={{ width: Math.max(0, width - 48) }} className="text-center">
                {label}
              </span>
            </motion.span>
          </motion.span>
        )}

        <motion.span
          style={{ opacity: icon }}
          className={`relative flex size-full items-center justify-center transition-colors duration-300 ${done ? "text-[var(--on-accent)]" : "text-accent-ink"}`}
        >
          {done ? <Check size={20} strokeWidth={2.5} aria-hidden /> : <ChevronsRight size={20} strokeWidth={2.25} aria-hidden />}
        </motion.span>
      </motion.button>
    </div>
  );
}
