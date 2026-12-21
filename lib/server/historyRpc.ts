import { Connection } from "@solana/web3.js";
import { serverRpcUrl } from "./db";
import { dedicatedRpc } from "./rpcConfig";

const publicMainnet = "https://api.mainnet-beta.solana.com";
export function portfolioConnection(signal: AbortSignal, onPublic?: () => void) {
  const url = process.env.HISTORY_RPC_URL;
  const endpoint = url && dedicatedRpc(url) ? url : serverRpcUrl();
  if (endpoint === publicMainnet) onPublic?.();
  return new Connection(endpoint, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
    fetch: (input, init) => fetch(input, { ...init, signal, cache: "no-store" }),
  });
}

export function historyConnection(disableRetryOnRateLimit = false, signal?: AbortSignal, onPublicFallback?: () => void) {
  const rpc = serverRpcUrl();
  if (rpc === publicMainnet) onPublicFallback?.();
  return new Connection(rpc, {
    commitment: "confirmed",
    disableRetryOnRateLimit,
    fetch: (url, init) => fetch(url, { ...init, signal, cache: "no-store" }),
  });
}
