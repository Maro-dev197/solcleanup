/**
 * Referral codes.
 *   GET  ?code=abc123     → { code, wallet, shareBps }  (used before a claim to route the referrer's share)
 *   GET  ?wallet=<addr>   → { code, wallet, shareBps, claims, earnedLamports } | { code: null, wallet, shareBps }
 *   POST { wallet }       → { code }                    (creates the wallet's code once; idempotent)
 *
 * A code only ever pays the wallet it was created for, so creating one needs
 * no signature: registering someone else's wallet just sends them money.
 */
import { NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { db } from "@/lib/server/db";
import { LIMITS, rateLimit } from "@/lib/server/rateLimit";
import { logSecurityEvent } from "@/lib/server/security";
import { REFERRAL_CODE_RE, REFERRAL_RESERVED, REFERRAL_SHARE_BPS, clampShareBps, referralCodeMessage } from "@/lib/config";
import { SITE_URL } from "@/lib/site";


/**
 * Never cache these answers. Netlify's CDN cache key ignores query strings
 * unless told otherwise, so a cached ?code=sei answer was once served for
 * ?wallet=<someone else> and for other codes, which could have pointed a
 * claim's referral share at the wrong wallet.
 */
const NO_CACHE = { "cache-control": "no-store", "netlify-cdn-cache-control": "no-store", "netlify-vary": "query" };
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: NO_CACHE });
const notConfigured = () => json({ error: "Referrals aren't set up on this server yet" }, 503);

function validWallet(w: unknown): string | null {
  if (typeof w !== "string" || w.length < 32 || w.length > 44) return null;
  try {
    return new PublicKey(w).toBase58();
  } catch {
    return null;
  }
}

const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes (0/o, 1/l/i)
function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

export async function GET(req: Request) {
  const client = db();
  if (client) {
    const limited = await rateLimit(req, LIMITS.referralRead);
    if (limited) return limited;
  }
  if (!client) return notConfigured();
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const wallet = url.searchParams.get("wallet");

  if (code !== null) {
    if (!REFERRAL_CODE_RE.test(code)) return json({ error: "Invalid code" }, 400);
    const { data, error } = await client.from("referrers").select("code, wallet, share_bps").eq("code", code).maybeSingle();
    if (error) return json({ error: "Lookup failed" }, 500);
    if (!data) return json({ error: "Unknown code" }, 404);
    return json({ code: data.code, wallet: data.wallet, shareBps: clampShareBps(data.share_bps) });
  }

  const w = validWallet(wallet);
  if (!w) return json({ error: "Invalid wallet" }, 400);
  const { data, error } = await client.from("referrers").select("code, share_bps").eq("wallet", w).maybeSingle();
  if (error) return json({ error: "Lookup failed" }, 500);
  if (!data) return json({ code: null, wallet: w, shareBps: REFERRAL_SHARE_BPS });
  const stats = await client.rpc("referral_stats", { p_code: data.code });
  const row = Array.isArray(stats.data) ? (stats.data[0] as { claims: number; earned_lamports: number } | undefined) : undefined;
  return json({ code: data.code, wallet: w, shareBps: clampShareBps(data.share_bps), claims: Number(row?.claims ?? 0), earnedLamports: Number(row?.earned_lamports ?? 0) });
}

export async function POST(req: Request) {
  const client = db();
  if (!client) return notConfigured();
  const limited = await rateLimit(req, LIMITS.referralCreate);
  if (limited) return limited;
  const body: unknown = await req.json().catch(() => null);
  const w = validWallet(typeof body === "object" && body !== null ? (body as { wallet?: unknown }).wallet : null);
  if (!w) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });

  const existing = await client.from("referrers").select("code").eq("wallet", w).maybeSingle();
  if (existing.data) return NextResponse.json({ code: existing.data.code });

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode();
    const { error } = await client.from("referrers").insert({ code, wallet: w });
    if (!error) return NextResponse.json({ code }, { status: 201 });
    // 23505 = unique violation: either the code collided (retry) or the wallet raced in (return it).
    if (error.code !== "23505") return NextResponse.json({ error: "Couldn't create a code" }, { status: 500 });
    const again = await client.from("referrers").select("code").eq("wallet", w).maybeSingle();
    if (again.data) return NextResponse.json({ code: again.data.code });
  }
  return NextResponse.json({ error: "Couldn't create a code" }, { status: 500 });
}

/**
 * Choose your own code.
 *   PUT { domain, wallet, code, issuedAt, signature }   signature = base64 ed25519 over referralCodeMessage()
 * The signature proves the caller owns the wallet, so nobody can rename
 * someone else's code (which would break their shared links).
 */
export async function PUT(req: Request) {
  const client = db();
  if (!client) return notConfigured();
  const limited = await rateLimit(req, LIMITS.referralRename);
  if (limited) return limited;
  const body = (await req.json().catch(() => null)) as { domain?: unknown; wallet?: unknown; code?: unknown; issuedAt?: unknown; signature?: unknown } | null;
  // The signed message must name this site. In production that's the canonical
  // domain, never a request header (headers can be set by the caller, which
  // would let a signature collected by a look-alike site pass).
  const host =
    process.env.NODE_ENV === "production"
      ? new URL(SITE_URL).host
      : ((req.headers.get("host") ?? "").split(",")[0]?.trim() ?? "");
  if (typeof body?.domain !== "string" || !host || body.domain !== host) {
    await logSecurityEvent(req, "spoof", 35, `tried to rename a referral code with a signature made for another site (${String(body?.domain ?? "none").slice(0, 60)})`);
    return NextResponse.json({ error: "This signature was made for a different website" }, { status: 401 });
  }
  const domain = body.domain;
  const w = validWallet(body?.wallet);
  const code = typeof body?.code === "string" ? body.code.trim().toLowerCase() : "";
  const issuedAt = typeof body?.issuedAt === "number" ? body.issuedAt : NaN;
  if (!w) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  if (!REFERRAL_CODE_RE.test(code)) {
    return NextResponse.json({ error: "Use 3–16 characters: letters, numbers, - or _" }, { status: 400 });
  }
  if (REFERRAL_RESERVED.has(code)) return NextResponse.json({ error: "That code is reserved" }, { status: 409 });
  if (!Number.isFinite(issuedAt) || Math.abs(Date.now() - issuedAt) > 10 * 60 * 1000) {
    return NextResponse.json({ error: "Signature expired, try again" }, { status: 401 });
  }

  let ok = false;
  try {
    const sig = Buffer.from(String(body?.signature ?? ""), "base64");
    const msg = new TextEncoder().encode(referralCodeMessage(domain, w, code, issuedAt));
    ok = sig.length === 64 && ed25519.verify(sig, msg, new PublicKey(w).toBytes());
  } catch {
    ok = false;
  }
  if (!ok) {
    await logSecurityEvent(req, "spoof", 30, "tried to rename someone else's referral code with a wrong signature");
    return NextResponse.json({ error: "Signature doesn't match this wallet" }, { status: 401 });
  }

  const taken = await client.from("referrers").select("wallet").eq("code", code).maybeSingle();
  if (taken.data && taken.data.wallet !== w) return NextResponse.json({ error: "That code is taken" }, { status: 409 });
  if (taken.data) return NextResponse.json({ code });

  const existing = await client.from("referrers").select("code").eq("wallet", w).maybeSingle();
  const { error } = existing.data
    ? await client.from("referrers").update({ code }).eq("wallet", w)
    : await client.from("referrers").insert({ code, wallet: w });
  if (error?.code === "23505") return NextResponse.json({ error: "That code is taken" }, { status: 409 });
  if (error) return NextResponse.json({ error: "Couldn't save your code" }, { status: 500 });
  return NextResponse.json({ code });
}
