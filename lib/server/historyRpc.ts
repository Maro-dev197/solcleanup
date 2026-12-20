import { Connection } from "@solana/web3.js";
import { serverRpcUrl } from "./db";

const publicMainnet = "https://api.mainnet-beta.solana.com";
const historyMethods = new Set(["getSignaturesForAddress", "getTransaction"]);

// Browser-restricted Helius keys reject server requests. If the host reused
// the browser URL, allow only public history reads to retry on mainnet.
// Never forward the original request URL, credentials or provider headers.
export function historyConnection(disableRetryOnRateLimit = false) {
  const rpc = serverRpcUrl();
  const shared = rpc === process.env.NEXT_PUBLIC_RPC_URL && new URL(rpc).hostname === "mainnet.helius-rpc.com";
  let refused = false;
  return new Connection(rpc, {
    commitment: "confirmed",
    disableRetryOnRateLimit,
    fetch: async (url, init) => {
      if (!shared || typeof init?.body !== "string") return fetch(url, init);
      const request = JSON.parse(init.body);
      const batch = Array.isArray(request) ? request : [request];
      if (!batch.length || !batch.every((call) => historyMethods.has(call.method))) return fetch(url, init);
      if (!refused) {
        const response = await fetch(url, init);
        if (response.status !== 401 && response.status !== 403) return response;
        await response.body?.cancel();
        refused = true;
      }
      return fetch(publicMainnet, {
        method: "POST", body: init.body, headers: { "content-type": "application/json" },
        cache: "no-store", signal: AbortSignal.timeout(8000),
      });
    },
  });
}
