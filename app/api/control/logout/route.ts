import { ADMIN_COOKIE, adminJson, cookieOptions, requireAdmin } from "@/lib/server/adminAuth";

export const dynamic = "force-dynamic";

export function POST(req: Request) {
  const auth = requireAdmin(req);
  if ("response" in auth) return auth.response;
  const res = adminJson({ ok: true });
  res.cookies.set(ADMIN_COOKIE, "", cookieOptions(0));
  return res;
}
