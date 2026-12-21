/**
 * Log a suspicious request from an API route (Node runtime). Never throws and
 * never delays the response by more than the insert itself.
 */
import { clientIp, eventRpcArgs, geoFromHeaders, type EventKind } from "@/lib/security/detect";
import { db } from "./db";

/** Some kinds repeat on every request (rate limits): log each IP+kind at most once a minute per instance. */
const recent = new Map<string, number>();
const DEDUPE_MS = 60_000;

export async function logSecurityEvent(req: Request, kind: EventKind, severity: number, detail: string): Promise<void> {
  const client = db();
  if (!client) return;
  const ip = clientIp(req.headers);
  const key = `${ip}|${kind}|${detail}`;
  const now = Date.now();
  if ((recent.get(key) ?? 0) > now - DEDUPE_MS) return;
  recent.set(key, now);
  if (recent.size > 5_000) recent.delete(recent.keys().next().value!);

  const url = new URL(req.url);
  try {
    await client.rpc(
      "log_security_event",
      eventRpcArgs({
        ip,
        kind,
        severity,
        method: req.method,
        path: url.pathname,
        detail,
        userAgent: req.headers.get("user-agent") ?? "",
        geo: geoFromHeaders(req.headers),
      }),
    );
  } catch {
    /* logging must never break the request */
  }
}
