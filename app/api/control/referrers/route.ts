/**
 * Admin edits to referrers.
 *   POST { action: "update", code, shareBps?, newCode?, note? }
 *   POST { action: "create", wallet, code, shareBps?, note? }
 * shareBps is the referrer's share of the fee in basis points, 0 to
 * REFERRAL_SHARE_MAX_BPS (50%). The user always pays the same fee; this only
 * changes how it is split. 0 pauses a referrer without deleting their history.
 */
import { PublicKey } from "@solana/web3.js";
import { adminJson, requireAdmin } from "@/lib/server/adminAuth";
import { db } from "@/lib/server/db";
import { REFERRAL_CODE_RE, REFERRAL_RESERVED, REFERRAL_SHARE_BPS, REFERRAL_SHARE_MAX_BPS } from "@/lib/config";

export const dynamic = "force-dynamic";

type Body = { action?: unknown; code?: unknown; newCode?: unknown; wallet?: unknown; shareBps?: unknown; note?: unknown };

function readBps(v: unknown): number | null | "bad" {
  if (v === undefined) return null;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= REFERRAL_SHARE_MAX_BPS ? v : "bad";
}

function readNote(v: unknown): string | null | undefined | "bad" {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  return typeof v === "string" && v.trim().length <= 80 ? v.trim() || null : "bad";
}

const codeError = (code: string) =>
  !REFERRAL_CODE_RE.test(code) ? "Codes are 3–16 characters: a–z, 0–9, - or _" : REFERRAL_RESERVED.has(code) ? "That code is reserved" : null;

export async function POST(req: Request) {
  const auth = requireAdmin(req);
  if ("response" in auth) return auth.response;
  const client = db();
  if (!client) return adminJson({ error: "Database not configured" }, 503);
  const body = (await req.json().catch(() => null)) as Body | null;
  const bps = readBps(body?.shareBps);
  if (bps === "bad") return adminJson({ error: `The rate must be a whole number from 0 to ${REFERRAL_SHARE_MAX_BPS / 100}%` }, 400);
  const note = readNote(body?.note);
  if (note === "bad") return adminJson({ error: "Notes are 80 characters at most" }, 400);
  const code = typeof body?.code === "string" ? body.code.trim().toLowerCase() : "";

  if (body?.action === "create") {
    let wallet = "";
    try {
      wallet = new PublicKey(String(body.wallet ?? "").trim()).toBase58();
    } catch {
      return adminJson({ error: "That isn't a Solana wallet address" }, 400);
    }
    const bad = codeError(code);
    if (bad) return adminJson({ error: bad }, 400);
    const { error } = await client.from("referrers").insert({ code, wallet, share_bps: bps ?? REFERRAL_SHARE_BPS, note: note ?? null });
    if (error?.code === "23505") return adminJson({ error: "That code or wallet already has a referral code" }, 409);
    if (error) return adminJson({ error: "Couldn't add the referrer" }, 500);
    return adminJson({ ok: true });
  }

  if (body?.action !== "update") return adminJson({ error: "Unknown action" }, 400);
  if (!REFERRAL_CODE_RE.test(code)) return adminJson({ error: "Unknown referrer" }, 400);
  const changes: { share_bps?: number; note?: string | null; code?: string } = {};
  if (bps !== null) changes.share_bps = bps;
  if (note !== undefined) changes.note = note;
  if (body.newCode !== undefined) {
    const next = typeof body.newCode === "string" ? body.newCode.trim().toLowerCase() : "";
    if (next !== code) {
      const bad = codeError(next);
      if (bad) return adminJson({ error: bad }, 400);
      changes.code = next;
    }
  }
  if (Object.keys(changes).length === 0) return adminJson({ ok: true });
  // Renaming carries the claim history along (the foreign key cascades on update).
  const { data, error } = await client.from("referrers").update(changes).eq("code", code).select("code");
  if (error?.code === "23505") return adminJson({ error: "That code is taken" }, 409);
  if (error) return adminJson({ error: "Couldn't save the referrer" }, 500);
  if (!data || data.length === 0) return adminJson({ error: "Unknown referrer" }, 404);
  return adminJson({ ok: true });
}
