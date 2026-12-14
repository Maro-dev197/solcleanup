"use client";

/**
 * Theme sweep: the page leans in toward the switch, then a band of coloured
 * light runs down the screen and leaves the new theme behind it.
 *
 * Built on the View Transitions API. The old page is a snapshot laid over the
 * live new page; a soft mask uncovers the new page from the top down, and a
 * blurred colour band (its own transition group, so it paints above both)
 * rides the edge. Browsers without the API, and anyone who asks for reduced
 * motion, get the plain colour fade instead (see setTheme).
 */
import type { Theme } from "./theme";

/** Timing, read frame by frame off the reference (ms from the click). */
const GATHER_MS = 600; // the page leans in
const RELEASE_MS = 500; // and settles back
const SWEEP_DELAY = 450; // the band's leading haze reaches the top
const SWEEP_MS = 1950; // until the trailing glow leaves the bottom

/** Where the new/old edge is (fraction of the viewport) at each point of the sweep. */
const EDGE: [offset: number, y: number][] = [
  [0, -0.45],
  [0.138, 0],
  [0.385, 0.35],
  [0.538, 0.55],
  [0.692, 0.8],
  [0.846, 1],
  [1, 1.25],
];

/** Band: 70 vh tall, the edge sits 30 % down it (glow runs further ahead than behind). */
const BAND_VH = 0.7;
const EDGE_IN_BAND = 0.3;
/** Mask image for the old page: 3 viewports tall, soft step in the middle (see globals.css). */
const MASK_VH = 3;

/**
 * The band changes colour as it travels (cosine palettes from the reference):
 * three layers, each one hue pair (trailing top, leading bottom), handed over
 * in turn. Going dark: violet, then magenta, then coral. Going light: indigo,
 * then blue, then teal.
 */
const LAYERS: Record<Theme, [trail: string, lead: string][]> = {
  dark: [
    ["#9f38f1", "#6e65fc"],
    ["#fe2f7a", "#d624bf"],
    ["#ef8a1c", "#ff4058"],
  ],
  light: [
    ["#3772ff", "#5e5af1"],
    ["#00b6ed", "#1096fe"],
    ["#10c3b9", "#00c8d2"],
  ],
};

/** Each layer's opacity over the sweep (offset 0..1 of SWEEP_MS). */
const LAYER_OPACITY: [number, number][][] = [
  [[0, 0], [0.06, 1], [0.34, 1], [0.5, 0], [1, 0]],
  [[0, 0], [0.28, 0], [0.44, 1], [0.64, 1], [0.8, 0], [1, 0]],
  [[0, 0], [0.58, 0], [0.72, 1], [0.86, 0.45], [1, 0]],
];

const hexA = (hex: string, alpha: number) => `${hex}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;

function bandBackground([trail, lead]: [string, string]) {
  // A soft vertical ramp peaking at the edge (30 % down), with off-centre blooms
  // so the light reads as a cloud rather than a stripe. Kept translucent: the
  // text under it stays readable.
  return [
    `radial-gradient(55% 30% at 24% 34%, ${hexA(trail, 0.45)}, transparent 70%)`,
    `radial-gradient(50% 28% at 76% 42%, ${hexA(lead, 0.45)}, transparent 70%)`,
    `linear-gradient(to bottom, ${hexA(trail, 0)} 0%, ${hexA(trail, 0.4)} 14%, ${hexA(trail, 0.7)} 26%, ${hexA(
      lead,
      0.7,
    )} 36%, ${hexA(lead, 0.4)} 50%, #ffffff26 58%, ${hexA(lead, 0.12)} 70%, ${hexA(lead, 0)} 90%)`,
  ].join(",");
}

let running: ViewTransition | null = null;

type DocWithVT = Document & { startViewTransition?: (cb: () => void) => ViewTransition };

export function canSweep() {
  return typeof document !== "undefined" && typeof (document as DocWithVT).startViewTransition === "function";
}

/**
 * Switch to `next` with the sweep. `apply` makes the actual change (attribute,
 * storage, meta). `origin` is the switch's centre, in viewport px.
 */
export function sweepTheme(next: Theme, apply: () => void, origin?: { x: number; y: number }) {
  const doc = document as DocWithVT;
  running?.skipTransition();

  const html = document.documentElement;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const ox = origin?.x ?? vw / 2;
  const oy = origin?.y ?? 0;

  const bands = LAYERS[next].map((pair, i) => {
    const el = document.createElement("div");
    el.setAttribute("aria-hidden", "true");
    el.style.cssText = [
      "position:fixed",
      "left:-10vw",
      "top:0",
      "width:120vw",
      `height:${Math.round(BAND_VH * vh)}px`,
      "pointer-events:none",
      "filter:blur(26px)",
      `background:${bandBackground(pair)}`,
      `view-transition-name:theme-sweep-${i}`,
    ].join(";");
    return el;
  });

  html.dataset.sweep = next;
  const vt = doc.startViewTransition!(() => {
    apply();
    document.body.append(...bands);
  });
  running = vt;

  const cleanup = () => {
    for (const el of bands) el.remove();
    if (running === vt) {
      running = null;
      delete html.dataset.sweep;
    }
  };
  vt.finished.then(cleanup, cleanup);

  vt.ready
    .then(() => {
      const bandH = BAND_VH * vh;
      const maskH = MASK_VH * vh;
      const total = SWEEP_DELAY + SWEEP_MS;
      const sweepTiming: KeyframeAnimationOptions = {
        duration: SWEEP_MS,
        delay: SWEEP_DELAY,
        fill: "both",
        easing: "linear",
      };

      // 1. The old page leans in toward the switch and dims, then lets go.
      html.animate(
        [
          { transform: "scale(1)", filter: "brightness(1)", transformOrigin: `${ox}px ${oy}px`, easing: "cubic-bezier(.22,1,.36,1)" },
          {
            transform: "scale(1.012)",
            filter: "brightness(.94)",
            transformOrigin: `${ox}px ${oy}px`,
            offset: GATHER_MS / total,
            easing: "cubic-bezier(.45,0,.2,1)",
          },
          { transform: "scale(1)", filter: "brightness(1)", transformOrigin: `${ox}px ${oy}px`, offset: (GATHER_MS + RELEASE_MS) / total },
          { transform: "scale(1)", filter: "brightness(1)", transformOrigin: `${ox}px ${oy}px` },
        ],
        { duration: total, fill: "both", pseudoElement: "::view-transition-old(root)" },
      );

      // 2. A soft edge uncovers the new page from the top down.
      html.animate(
        EDGE.map(([offset, y]) => ({ offset, maskPosition: `0px ${y * vh - maskH / 2}px` })),
        { ...sweepTiming, pseudoElement: "::view-transition-old(root)" },
      );

      // 3. The band rides that edge, changing colour as it goes.
      bands.forEach((_, i) => {
        const group = `::view-transition-group(theme-sweep-${i})`;
        html.animate(
          EDGE.map(([offset, y]) => ({ offset, transform: `translateY(${y * vh - EDGE_IN_BAND * bandH}px)` })),
          { ...sweepTiming, pseudoElement: group },
        );
        html.animate(
          (LAYER_OPACITY[i] ?? []).map(([offset, opacity]) => ({ offset, opacity })),
          { ...sweepTiming, pseudoElement: `::view-transition-new(theme-sweep-${i})` },
        );
      });

      // The transition ends when its longest animation does.
      html.animate([{ opacity: 1 }, { opacity: 1 }], { duration: total, pseudoElement: "::view-transition-group(root)" });
    })
    .catch(() => {
      /* skipped or failed: the theme is already applied */
    });
}
