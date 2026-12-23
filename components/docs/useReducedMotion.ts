import { useSyncExternalStore } from "react";

const query = "(prefers-reduced-motion: reduce)";
const readPreference = () => window.matchMedia(query).matches;
const serverPreference = () => false;

function subscribe(onChange: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

// The account labels and replay controls must match the server during hydration.
export function useReducedMotion() {
  return useSyncExternalStore(subscribe, readPreference, serverPreference);
}
