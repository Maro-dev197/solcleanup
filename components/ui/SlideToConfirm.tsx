"use client";

import { animate, motion, useMotionValue, useTransform } from "framer-motion";
import { Check, ChevronsRight } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import styles from "./SlideToConfirm.module.css";

const HEIGHT = 56;
const THRESHOLD = 0.9;
const clamp = (value: number) => Math.max(0, Math.min(1, value));

// A single shared normal map for all lenses. Red and green are horizontal and
// vertical offsets. Magnify the centre, then reverse the bend at the bevel.
let mapURL: string | undefined;
function lensMap() {
  if (mapURL) return mapURL;
  const size = 160;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (2 * x + 1) / size - 1;
      const v = (2 * y + 1) / size - 1;
      const r = Math.hypot(u, v);
      const bend = -0.32 + 0.72 * Math.pow(Math.min(1, r), 6);
      const i = (y * size + x) * 4;
      image.data[i] = 127.5 + 255 * u * bend;
      image.data[i + 1] = 127.5 + 255 * v * bend;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  mapURL = canvas.toDataURL();
  return mapURL;
}

type Props = {
  label: string;
  onConfirm: () => void;
  disabled?: boolean;
  resetKey?: unknown;
  className?: string;
  doneLabel?: string;
};

export function SlideToConfirm({
  label, onConfirm, disabled = false, resetKey, className = "", doneLabel = "Preparing your claim…",
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; start: number; range: number; events: AbortController } | null>(null);
  const heldKey = useRef<string | null>(null);
  const locked = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const confirm = useRef(onConfirm);
  const [held, setHeld] = useState(false);
  const [done, setDone] = useState(false);
  const [reduce, setReduce] = useState(false);
  const filterId = "lens-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [map, setMap] = useState<string>();

  const progress = useMotionValue(0);
  const range = useMotionValue(0);
  const x = useTransform(() => clamp(progress.get()) * range.get());
  const offset = useTransform(() => -clamp(progress.get()) * range.get());
  // Anchor the far cap. The track catches up to the thumb in the final third.
  const clipPath = useTransform(() => {
    const t = clamp((progress.get() - 0.48) / 0.52);
    return `inset(0 0 0 ${range.get() * t * t}px round 999px)`;
  });
  const trackOpacity = useTransform(progress, [0, 0.6, 0.9, 1], [1, 1, 0.6, 0]);
  const textOpacity = useTransform(progress, [0, 0.52, 0.91], [1, 1, 0]);

  useLayoutEffect(() => { confirm.current = onConfirm; });
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      setReduce(media.matches);
      if (!media.matches) setMap(lensMap());
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  function endDrag() {
    const pointer = drag.current;
    drag.current = null;
    if (!pointer) return;
    pointer.events.abort();
    if (button.current?.hasPointerCapture(pointer.id)) button.current.releasePointerCapture(pointer.id);
  }

  useLayoutEffect(() => {
    const el = root.current!;
    const measure = () => {
      const next = Math.max(0, el.clientWidth - HEIGHT);
      if (drag.current && next !== drag.current.range) {
        endDrag();
        setHeld(false);
        progress.jump(0);
      }
      range.set(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [range, progress]);

  // Cancel both a gesture and an in-flight landing when selection/gating changes.
  useLayoutEffect(() => {
    locked.current = false;
    setHeld(false);
    setDone(false);
    progress.jump(0);
    return () => {
      window.clearTimeout(timer.current);
      progress.stop();
      heldKey.current = null;
      endDrag();
    };
  }, [disabled, resetKey, label, progress]);

  function cancel() {
    if (locked.current) return;
    endDrag();
    heldKey.current = null;
    setHeld(false);
    if (reduce) progress.jump(0);
    else void animate(progress, 0, { type: "spring", stiffness: 435, damping: 30, velocity: 0 });
  }

  function complete() {
    if (disabled || locked.current) return;
    locked.current = true;
    setHeld(false);
    setDone(true);
    if (reduce) {
      progress.jump(1);
      confirm.current();
    } else {
      void animate(progress, 1, { duration: 0.21, ease: [0.2, 0.8, 0.25, 1] });
      timer.current = window.setTimeout(() => confirm.current(), 320);
    }
  }

  function begin(e: ReactPointerEvent<HTMLButtonElement>) {
    if (disabled || locked.current || drag.current || heldKey.current || !e.isPrimary || e.button !== 0) return;
    const distance = range.get();
    if (distance <= 0) return;
    progress.stop();
    e.currentTarget.setPointerCapture(e.pointerId);
    const events = new AbortController();
    drag.current = { id: e.pointerId, start: e.clientX - x.get(), range: distance, events };
    // Catch releases outside the moving thumb, including when another handler
    // stops propagation before React receives the event. Never finish on cancel.
    const options = { capture: true, signal: events.signal };
    window.addEventListener("pointerup", release, options);
    window.addEventListener("pointercancel", event => {
      if (event.pointerId === drag.current?.id) cancel();
    }, options);
    window.addEventListener("blur", cancel, { signal: events.signal });
    setHeld(true);
  }

  function move(e: Pick<PointerEvent, "pointerId" | "clientX">) {
    const pointer = drag.current;
    if (pointer?.id === e.pointerId) progress.set(clamp((e.clientX - pointer.start) / pointer.range));
  }

  function release(e: PointerEvent) {
    if (drag.current?.id !== e.pointerId) return;
    move(e);
    endDrag();
    if (progress.get() >= THRESHOLD) complete();
    else cancel();
  }

  // The lens sees an aligned copy of the entire track, including the rounded
  // ends. Only its small circular viewport is filtered, even on wide screens.
  const track = (copy: boolean) => (
    <motion.span aria-hidden className={styles.track}
      style={{ clipPath, opacity: trackOpacity, x: copy ? offset : 0 }}>
      <motion.span className={styles.label} style={{ opacity: textOpacity }}>{label}</motion.span>
    </motion.span>
  );

  return (
    <div ref={root} className={`${styles.root} ${className}`} data-held={held} data-done={done}
      data-disabled={disabled} style={{ height: HEIGHT }}>
      <span role="status" className={styles.status}>{done ? doneLabel : ""}</span>
      {track(false)}
      <motion.button type="button" ref={button} aria-label={label} disabled={disabled} aria-disabled={disabled || done}
        className={styles.thumb} style={{ x }}
        onPointerDown={begin} onPointerMove={move}
        onLostPointerCapture={e => { if (drag.current?.id === e.pointerId) cancel(); }}
        onBlur={cancel}
        onKeyDown={e => {
          if (e.key === "Escape") return cancel();
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          if (e.repeat || disabled || locked.current || drag.current || heldKey.current) return;
          heldKey.current = e.key;
          setHeld(true);
        }}
        onKeyUp={e => {
          if (e.key !== heldKey.current) return;
          e.preventDefault();
          heldKey.current = null;
          complete();
        }}
        onClick={e => {
          // Assistive technology can activate the button without pointer events.
          if (e.detail === 0 && !heldKey.current && !drag.current) complete();
        }}
      >
        <span aria-hidden className={styles.disc}>
          {!reduce && <>
            {map && <svg width="0" height="0" className="absolute" focusable="false">
              <defs>
                <filter id={filterId} x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
                  <feImage href={map} width="100%" height="100%" preserveAspectRatio="none" result="map" />
                  <feDisplacementMap in="SourceGraphic" in2="map" scale="35" xChannelSelector="R" yChannelSelector="G" />
                  <feGaussianBlur stdDeviation="0.38" />
                </filter>
              </defs>
            </svg>}
            <span className={styles.glass}>
              <span className={styles.optics} style={{ filter: map ? `url(#${filterId})` : undefined }}>
                {track(true)}
              </span>
            </span>
          </>}
          <span className={styles.frost} />
          <span className={styles.rim} />
          <span className={styles.icon}>
            {done ? <Check size={23} strokeWidth={3} /> : <ChevronsRight size={21} strokeWidth={2.8} />}
          </span>
        </span>
      </motion.button>
    </div>
  );
}
