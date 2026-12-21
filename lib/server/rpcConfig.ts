// Server endpoints must never reuse the browser credential. Compare keys
// too, since provider aliases and extra query parameters can mask reuse.
export function dedicatedRpc(raw?: string, browser = process.env.NEXT_PUBLIC_RPC_URL) {
  if (!raw) return false;
  try {
    const server = new URL(raw);
    if (server.protocol !== "https:" || server.username || server.password) return false;
    if (!browser) return true;
    const client = new URL(browser);
    const key = client.searchParams.get("api-key");
    return server.href !== client.href && !(key && server.searchParams.getAll("api-key").includes(key));
  } catch {
    return false;
  }
}
