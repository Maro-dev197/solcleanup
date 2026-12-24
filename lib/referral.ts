/**
 * Client side of referrals. A visit with ?ref=<code> remembers the code in
 * this browser for 30 days (first link wins). At claim time the code is
 * resolved to the referrer's wallet, which receives its share on-chain.
 */
import { type Connection, type PublicKey, SystemProgram } from "@solana/web3.js";
import { referralKey, type ReviewReferral } from "./feeSplit";
import { REFERRAL_CODE_RE, clampShareBps } from "./config";

const KEY = "solcleanup-ref";
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface Stored {
  code: string;
  at: number;
}

function read(): Stored | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Stored>;
    if (typeof v.code !== "string" || typeof v.at !== "number" || !REFERRAL_CODE_RE.test(v.code)) return null;
    if (Date.now() - v.at > TTL_MS) return null;
    return { code: v.code, at: v.at };
  } catch {
    return null;
  }
}

/** Save ?ref= from the current URL unless a fresh code is already stored. */
export function captureReferral(): void {
  try {
    const code = new URLSearchParams(window.location.search).get("ref")?.toLowerCase();
    if (!code || !REFERRAL_CODE_RE.test(code) || read()) return;
    localStorage.setItem(KEY, JSON.stringify({ code, at: Date.now() }));
  } catch {
    /* storage blocked: referral just isn't remembered */
  }
}

export const storedReferralCode = (): string | null => read()?.code ?? null;

/** The wallet behind a code and its reward rate, or null if unknown or the server isn't configured. */
export async function resolveReferrer(code: string): Promise<{ wallet: string; shareBps: number } | null> {
  try {
    const res = await fetch(`/api/referral?code=${encodeURIComponent(code)}`, { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { code?: unknown; wallet?: unknown; shareBps?: unknown };
    // Only trust an answer about the code we asked for: a cached answer for
    // another code would send the referral share to the wrong wallet.
    if (data.code !== code || typeof data.wallet !== "string") return null;
    return { wallet: data.wallet, shareBps: clampShareBps(data.shareBps) };
  } catch {
    return null;
  }
}

// Resolve once per review, before parallel jobs start. Bind reporting to
// this code even if browser storage changes while the wallet is open.
export async function reviewReferral(connection: Connection, owner: PublicKey): Promise<ReviewReferral | undefined> {
  const code = storedReferralCode();
  if (!code) return;
  const ref = await resolveReferrer(code);
  const key = referralKey(owner, ref);
  if (!key || !ref) return;
  try {
    const info = await connection.getAccountInfo(key, "confirmed");
    if (info && (info.executable || !info.owner.equals(SystemProgram.programId) || info.data.length)) return;
    const minimum = info?.lamports ? 0 : await connection.getMinimumBalanceForRentExemption(0, "confirmed");
    if (Number.isSafeInteger(minimum) && minimum >= 0) return { ...ref, code, minimumLamports: BigInt(minimum) };
  } catch {
    // A referral lookup failure must not block the user's claim.
  }
}

/** Tell the server about successful referred claims. Best effort; the server verifies each on-chain. */
export function reportReferredClaims(signatures: string[], code: string): void {
  for (const signature of signatures) {
    void fetch("/api/claims", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ signature, code }),
      keepalive: true,
    }).catch(() => undefined);
  }
}
