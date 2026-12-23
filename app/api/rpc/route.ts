/**
 * DEVELOPMENT-ONLY JSON-RPC proxy, used when NEXT_PUBLIC_RPC_URL is unset.
 * The public mainnet RPC rejects browser-origin requests (403), so local
 * development without a Helius key would otherwise be impossible.
 *
 * It holds no keys, forwards only read methods plus simulation/sending of
 * already-signed transactions, and returns 404 in production builds.
 */
import { programs, SNS_REGISTRY, SNS_ROOT, SNS_TOKENIZER } from "@/lib/assetPrograms";
import { dlmmId, farms, kaminoId, positionV2 } from "@/lib/discover/programs";
import { NextResponse } from "next/server";

const UPSTREAM = "https://api.mainnet-beta.solana.com";
const ALLOWED = new Set([
  "getTokenAccountsByOwner",
  "getMultipleAccounts",
  "getBalance",
  "getFeeForMessage",
  "getLatestBlockhash",
  "isBlockhashValid",
  "getRecentPrioritizationFees",
  "getMinimumBalanceForRentExemption",
  "simulateTransaction",
  "sendTransaction",
  "getSignatureStatuses",
  "getTransaction",
  "getSignaturesForAddress",
  "getBlockHeight",
  "getAccountInfo",
  // DAS (compressed NFTs). The public RPC doesn't serve these; they fail cleanly and cNFTs are skipped.
  "getAssetsByOwner",
  "getAssetProof",
]);

export async function POST(req: Request) {
  if (process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_RPC_URL) {
    return new NextResponse("Not found", { status: 404 });
  }
  const body: unknown = await req.json();
  const calls = Array.isArray(body) ? body : [body];
  for (const c of calls) {
    const method = typeof c === "object" && c !== null ? (c as { method?: unknown }).method : undefined;
    if (method === "getProgramAccounts") {
      const program = c.params?.[0];
      const filters = c.params?.[1]?.filters;
      const last = Array.isArray(filters) ? filters.at(-1)?.memcmp : null;
      if (typeof last?.bytes === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(last.bytes) &&
          (!last.encoding || last.encoding === "base58")) {
        const tag = filters[0]?.memcmp;
        const second = filters[1]?.memcmp;
        if (filters.length === 2) {
          if ((program === programs.OpenBook || program === programs["Serum v3"]) &&
              filters[0]?.dataSize === 3228 && last.offset === 45) continue;
          if (program === programs["Metaplex Core"] && tag?.offset === 0 && tag.bytes === "2" && last.offset === 1) continue;
          if (program === SNS_REGISTRY && tag?.offset === 0 && tag.bytes === SNS_ROOT && last.offset === 32) continue;
        }
        if (filters.length === 3 && second?.offset === 0) {
          if (program === programs["OpenBook v2"] && filters[0]?.dataSize === 1264 &&
              second.bytes === "jnBbrPioefN" && last.offset === 8) continue;
          if (program === SNS_TOKENIZER && filters[0]?.dataSize === 98 && second.bytes === "3" && last.offset === 66) continue;
        }
      }
      const match = filters?.[1]?.memcmp;
      if (Array.isArray(filters) && filters.length === 2 && typeof match?.bytes === "string" &&
          /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(match.bytes)) {
        const size = filters[0]?.dataSize;
        if (program === "Stake11111111111111111111111111111111111111" && size === 200 && match.offset === 44) continue;
        if (program === kaminoId && size === 920 && match.offset === 48) continue;
        if (farms.some((f) => f.program === program && size === f.size && match.offset === f.offset)) continue;
        const tag = filters[0]?.memcmp;
        if (program === dlmmId && tag?.offset === 0 && tag.bytes === positionV2 && match.offset === 40) continue;
      }
    }
    if (typeof method !== "string" || !ALLOWED.has(method)) {
      return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32601, message: "Method not allowed by dev proxy" } }, { status: 400 });
    }
  }
  const res = await fetch(UPSTREAM, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return new NextResponse(await res.text(), { status: res.status, headers: { "content-type": "application/json" } });
}
