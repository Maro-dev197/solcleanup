/**
 * Admin sign-in with a wallet signature.
 *
 *   1. GET  /api/control/challenge → { message, token }   token = HMAC(message)
 *   2. The admin's wallet signs `message` (signMessage: free, no transaction).
 *   3. POST /api/control/login { wallet, message, token, signature }
 *      → checks the HMAC, age (5 min), domain, that the wallet is in
 *        ADMIN_WALLETS, and the ed25519 signature; then sets an httpOnly
 *        session cookie (8 hours) scoped to /api/control.
 *
 * Env: ADMIN_WALLETS (comma-separated addresses), ADMIN_SESSION_SECRET (32+
 * random characters). Without both, the admin area is switched off.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { db } from "./db";
import { SITE_URL } from "@/lib/site";

export const ADMIN_COOKIE = "sc_admin";
const SESSION_HOURS = 8;
const CHALLENGE_MAX_AGE_MS = 5 * 60 * 1000;

const secret = () => {
  const s = process.env.ADMIN_SESSION_SECRET ?? "";
  return s.length >= 32 ? s : null;
};

export function adminWallets(): Set<string> {
  return new Set(
    (process.env.ADMIN_WALLETS ?? "")
      .split(",")
      .map((w) => w.trim())
      .filter((w) => {
        try {
          return new PublicKey(w).toBase58() === w;
        } catch {
          return false;
        }
      }),
  );
}

export const adminEnabled = () => secret() !== null && adminWallets().size > 0;

const hmac = (data: string) => createHmac("sha256", secret() ?? "").update(data).digest("base64url");

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The host the signed message must name: the canonical one in production. */
export function expectedHost(req: Request): string {
  if (process.env.NODE_ENV === "production") return new URL(SITE_URL).host;
  return (req.headers.get("host") ?? "").split(",")[0]?.trim() ?? "";
}

export function createChallenge(req: Request): { message: string; token: string } {
  const issued = new Date().toISOString();
  const nonce = randomBytes(16).toString("hex");
  const message = [
    "SolCleanup admin sign-in",
    "",
    `Domain: ${expectedHost(req)}`,
    `Nonce: ${nonce}`,
    `Issued: ${issued}`,
    "",
    "Signing this proves you own this wallet. It is free and does not approve any transaction.",
  ].join("\n");
  return { message, token: hmac(`challenge|${message}`) };
}

export type LoginResult = { ok: true; wallet: string } | { ok: false; reason: string };

export async function verifyLogin(req: Request, body: unknown): Promise<LoginResult> {
  if (!adminEnabled()) return { ok: false, reason: "Admin is not set up on this server" };
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const { wallet, message, token, signature } = b;
  if (typeof wallet !== "string" || typeof message !== "string" || typeof token !== "string" || typeof signature !== "string") {
    return { ok: false, reason: "Missing fields" };
  }
  if (signature.length !== 88 || wallet.length > 44 || token.length !== 43 || message.length > 600 ||
      !safeEqual(token, hmac(`challenge|${message}`))) {
    return { ok: false, reason: "Unknown or edited sign-in message" };
  }
  const issued = /^Issued: (.+)$/m.exec(message)?.[1];
  const age = issued ? Date.now() - Date.parse(issued) : NaN;
  if (!Number.isFinite(age) || age < -60_000 || age > CHALLENGE_MAX_AGE_MS) return { ok: false, reason: "Sign-in message expired, try again" };
  if (/^Domain: (.+)$/m.exec(message)?.[1] !== expectedHost(req)) return { ok: false, reason: "Signed for another website" };
  let valid = false;
  try {
    const sig = Buffer.from(signature, "base64");
    valid = sig.length === 64 && sig.toString("base64") === signature && ed25519.verify(sig, new TextEncoder().encode(message), new PublicKey(wallet).toBytes());
  } catch {
    valid = false;
  }
  const nonce = /^Nonce: ([0-9a-f]{32})$/m.exec(message)?.[1];
  if (!valid || !nonce || !adminWallets().has(wallet)) return { ok: false, reason: "Invalid sign-in" };
  try {
    const result = await db()?.rpc("consume_admin_nonce", { p_nonce: nonce }).abortSignal(AbortSignal.timeout(3000));
    if (result?.error || result?.data !== true) return { ok: false, reason: "Challenge unavailable or already used" };
  } catch {
    return { ok: false, reason: "Challenge unavailable" };
  }
  return { ok: true, wallet };
}

export function sessionCookie(wallet: string): { value: string; maxAge: number } {
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const payload = Buffer.from(JSON.stringify({ w: wallet, exp })).toString("base64url");
  return { value: `${payload}.${hmac(`session|${payload}`)}`, maxAge: SESSION_HOURS * 3600 };
}

export const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/api/control",
  maxAge,
});

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

/** The signed-in admin's wallet, or null. Checks the cookie's HMAC, expiry and that the wallet is still an admin. */
export function sessionWallet(req: Request): string | null {
  if (!adminEnabled()) return null;
  const raw = readCookie(req, ADMIN_COOKIE);
  if (!raw) return null;
  const [payload, mac] = raw.split(".");
  if (!payload || !mac || !safeEqual(mac, hmac(`session|${payload}`))) return null;
  try {
    const { w, exp } = JSON.parse(Buffer.from(payload, "base64url").toString()) as { w?: string; exp?: number };
    if (typeof w !== "string" || typeof exp !== "number" || exp < Date.now() || !adminWallets().has(w)) return null;
    return w;
  } catch {
    return null;
  }
}

const NO_STORE = { "cache-control": "no-store" };

export const adminJson = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: NO_STORE });

/** What every hidden admin route answers to a stranger: plain "not found". */
export const notFound = () => adminJson({ error: "Not found" }, 404);

/**
 * Guard for admin routes. Returns the admin wallet, or a response to send
 * back (404 to strangers). Changes (POST) must also come from this site's own pages.
 */
export function requireAdmin(req: Request): { wallet: string } | { response: NextResponse } {
  // Anyone without a valid session gets the same 404 as a page that doesn't exist.
  if (!adminEnabled()) return { response: notFound() };
  // Session first, so a stranger's POST gets the same 404 as a GET (a 403 would reveal the route).
  const wallet = sessionWallet(req);
  if (!wallet) return { response: notFound() };
  if (req.method !== "GET") {
    const origin = req.headers.get("origin");
    let originHost = "";
    try {
      originHost = origin ? new URL(origin).host : "";
    } catch {
      originHost = "";
    }
    if (originHost !== expectedHost(req)) return { response: adminJson({ error: "Bad origin" }, 403) };
  }
  return { wallet };
}
