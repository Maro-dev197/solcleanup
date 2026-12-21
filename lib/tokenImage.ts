import { SITE_URL } from "./site";

// Metadata is external input. Never let it request an authenticated local route.
export function remoteTokenImage(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048 || !/^https:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (url.origin === new URL(SITE_URL).origin || url.hostname === "solcleanup.xyz" ||
        (typeof window !== "undefined" && url.origin === window.location.origin)) return null;
    return url.href;
  } catch { return null; }
}

export function tokenImage(value: string | null) {
  if (value === "/icon.svg" || (value && /^\/protocols\/[a-z0-9_-]+\.(png|webp|svg|jpe?g|avif)$/i.test(value))) return value;
  return remoteTokenImage(value);
}
