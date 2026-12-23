// Read-only release checks. Never print URLs, payloads, keys or provider errors.
import { trustedPlatform } from "../lib/security/detect";
import { dedicatedRpc } from "../lib/server/rpcConfig";
import { loadEnvConfig } from "@next/env";
import { Connection, PublicKey } from "@solana/web3.js";
import { FEE_WALLET, WSOL_MINT } from "../lib/config";
import { USDC, RAY } from "../lib/discover/balances";
import { checkRewardDestinations } from "../lib/discover/rewardFees";

function check(ok: boolean, label: string) {
  console.log(ok ? "PASS" : "FAIL", label);
  if (!ok) process.exitCode = 1;
}

function https(raw?: string) {
  try {
    const url = new URL(raw ?? "");
    return url.protocol === "https:" && !url.hostname.endsWith("your-domain.com") && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function main() {
  loadEnvConfig(process.cwd(), false);
  const env = process.env;
  const site = env.NEXT_PUBLIC_SITE_URL;
  check(https(site) && new URL(site!).origin === site?.replace(/\/$/, ""), "Public HTTPS site origin in NEXT_PUBLIC_SITE_URL");
  check(https(env.NEXT_PUBLIC_RPC_URL), "Browser RPC configured. Check its allowed domains in your provider dashboard.");
  const rpc = env.RPC_URL;
  check(https(rpc) && dedicatedRpc(rpc) && (!env.HISTORY_RPC_URL || dedicatedRpc(env.HISTORY_RPC_URL)), "Dedicated HTTPS server RPC_URL");
  check(!!env.RATE_LIMIT_SALT?.trim(), "Rate limit salt configured");
  if (env.ADMIN_WALLETS?.trim()) check((env.ADMIN_SESSION_SECRET?.length ?? 0) >= 32, "Admin session secret configured");
  if (process.argv.includes("--netlify")) {
    console.log("Checking a Netlify target locally. Hosted environment settings are not verified.");
    env.NETLIFY ??= "true";
    check(trustedPlatform() === "netlify", "Netlify proxy configuration compatible");
  } else {
    check(["vercel", "netlify", "cloudflare", "forwarded"].includes(trustedPlatform()), "Trusted hosting proxy selected");
  }
  if (process.exitCode) {
    console.log("Configuration incomplete. Database and provider checks skipped.");
    return;
  }
  const db = env.SUPABASE_URL?.replace(/\/+$/, "");
  const secret = env.SUPABASE_SECRET_KEY;
  if (db && https(db) && secret) {
    for (const path of ["referrers?select=code,share_bps", "fee_wallet_txs?select=signature", "referral_claims?select=signature", "admin_used_nonces?select=nonce"]) {
      const response = await fetch(db + "/rest/v1/" + path + "&limit=0", {
        method: "HEAD", headers: { apikey: secret, authorization: "Bearer " + secret },
        redirect: "error", signal: AbortSignal.timeout(8000),
      }).catch(() => null);
      check(!!response?.ok, "Supabase table " + path.split("?")[0]);
    }
  } else check(false, "Supabase URL and server key configured");

  const connect = (url: string) => new Connection(url, {
    commitment: "confirmed", disableRetryOnRateLimit: true,
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(8000) }),
  });
  let chain = connect("https://api.mainnet-beta.solana.com");
  if (rpc && https(rpc) && dedicatedRpc(rpc)) {
    const configured = connect(rpc);
    const reads = await configured.getSignaturesForAddress(new PublicKey(FEE_WALLET), { limit: 1 }).catch(() => null);
    check(!!reads, "Server RPC can read transaction history directly");
    if (reads) chain = configured;
  }

  const items = Object.entries({ USDC, RAY, wSOL: WSOL_MINT }).map(([label, mint]) => ({ label, mint, raw: 100000n, amount: "test" }));
  const status = await checkRewardDestinations(chain, { items });
  for (const item of status.items) check(!item.feeUnavailable, item.label + " reward fee account verified");
  if (process.exitCode) console.log("Resolve failed checks before releasing all features. No transactions were submitted.");
}

main().catch(() => check(false, "Release checks could not finish"));
