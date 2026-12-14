"use client";

/**
 * Light / dark theme. The choice lives on <html data-theme>, set before first
 * paint by THEME_SCRIPT (saved choice, else the system setting), so there is
 * no flash. Components subscribe to the attribute instead of holding a copy.
 */
import { useSyncExternalStore } from "react";
import { THEME_KEY } from "./theme-script";
import { canSweep, sweepTheme } from "./themeSweep";

export type Theme = "light" | "dark";

function read(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function subscribe(cb: () => void) {
  const mo = new MutationObserver(cb);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => mo.disconnect();
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, read, () => "light");
}

function apply(next: Theme) {
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    /* private mode: the choice just won't persist */
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", next === "dark" ? "#050505" : "#F7F5EF");
}

/**
 * Switch theme. With `origin` (the switch's centre, viewport px) and a browser
 * that has View Transitions, the change runs as the colour sweep; otherwise,
 * and always under reduced motion, it is a short colour fade.
 */
export function setTheme(next: Theme, origin?: { x: number; y: number }) {
  const html = document.documentElement;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduce && origin && canSweep()) {
    sweepTheme(next, () => apply(next), origin);
    return;
  }
  if (!reduce) html.classList.add("theme-fade");
  apply(next);
  if (!reduce) window.setTimeout(() => html.classList.remove("theme-fade"), 400);
}
