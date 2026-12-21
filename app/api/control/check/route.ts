import { adminJson, requireAdmin } from "@/lib/server/adminAuth";

export const dynamic = "force-dynamic";

// Compatibility for older clients. Never answer for an arbitrary wallet.
export async function POST(req: Request) {
  const auth = requireAdmin(req);
  if ("response" in auth) return auth.response;
  const body = await req.json().catch(() => null);
  return adminJson({ admin: body?.wallet === auth.wallet });
}
