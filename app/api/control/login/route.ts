import { ADMIN_COOKIE, adminJson, cookieOptions, sessionCookie, verifyLogin } from "@/lib/server/adminAuth";
import { LIMITS, rateLimit } from "@/lib/server/rateLimit";
import { logSecurityEvent } from "@/lib/server/security";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const limited = await rateLimit(req, LIMITS.adminLogin);
  if (limited) return limited;
  const body: unknown = await req.json().catch(() => null);
  const result = await verifyLogin(req, body);
  if (!result.ok) {
    await logSecurityEvent(req, "admin_login", 25, `failed admin sign-in: ${result.reason}`);
    return adminJson({ error: "Sign-in failed. Request a new challenge and try again." }, 401);
  }
  const { value, maxAge } = sessionCookie(result.wallet);
  const res = adminJson({ wallet: result.wallet });
  res.cookies.set(ADMIN_COOKIE, value, cookieOptions(maxAge));
  return res;
}
