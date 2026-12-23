import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest, type NextFetchEvent } from "next/server";
import { middleware } from "../middleware";
import { Keypair, PublicKey } from "@solana/web3.js";
import { AccountLayout, NATIVE_MINT_2022 } from "@solana/spl-token";
import { ed25519 } from "@noble/curves/ed25519";
import { canonicalIp, clientIp, geoFromHeaders, inspectRequest } from "../lib/security/detect";
import { isBanned, logEventEdge } from "../lib/security/edgeDb";
import { createChallenge, verifyLogin } from "../lib/server/adminAuth";
import { dedicatedRpc } from "../lib/server/rpcConfig";
import { sponsorKey } from "../lib/server/gasless";
import { tokenImage, remoteTokenImage } from "../lib/tokenImage";
import { eligible, splitCleanup } from "../lib/cleanup";
import { protectDestinations } from "../lib/discover/selection";
import { LST_MINTS } from "../lib/protected";
import type { ScannedAccount } from "../lib/scan";
import { fetchPrices, fetchTokenMeta } from "../lib/market";
import { sweepAssets } from "../lib/das";
import { GET } from "../app/api/portfolio/route";

process.env.SUPABASE_URL = "https://index.example.org/";
process.env.SUPABASE_SECRET_KEY = "unit-test";
process.env.ADMIN_SESSION_SECRET = "test".repeat(10);
delete process.env.VERCEL;
delete process.env.NETLIFY;

test("a preview build disables sponsorship even with an otherwise valid sponsor", (t) => {
  const env = process.env;
  t.after(() => { process.env = env; });
  const payer = Keypair.generate();
  process.env = {
    ...env,
    RPC_URL: "https://rpc.example.org",
    NEXT_PUBLIC_RPC_URL: "https://browser.example.org",
    NEXT_PUBLIC_SPONSOR_ADDRESS: payer.publicKey.toBase58(),
    GASLESS_SPONSOR_SECRET_KEY: Buffer.from(payer.secretKey).toString("base64"),
    SC_DISABLE_SPONSOR: "1",
  };
  assert.equal(sponsorKey(), null);
  process.env.SC_DISABLE_SPONSOR = "0";
  assert.ok(sponsorKey()?.publicKey.equals(payer.publicKey));
});

test("browser RPC credentials cannot double as a server endpoint", () => {
  const client = "https://browser.example.org/?api-key=public";
  assert(!dedicatedRpc(client, client));
  assert(!dedicatedRpc("https://server.example.org/?other=1&api-key=public", client));
  assert(dedicatedRpc("https://server.example.org/?api-key=private", client));
});

test("request screening bounds decoding, detects comments and preserves normal traffic", () => {
  const query = "/* note */".repeat(240);
  const start = performance.now();
  for (let i = 0; i < 500; i++) assert.equal(inspectRequest("/", query, "")?.kind, "injection");
  assert.ok(performance.now() - start < 500);
  assert.equal(inspectRequest("/", "?test=union+all+select", "")?.kind, "injection");
  assert.equal(inspectRequest("/app", "", "a".repeat(512) + "nmap"), null);
  assert.equal(inspectRequest("/portfolio", "?view=quick", "Chrome"), null);
});

test("IP, bans and geography use only configured proxies and canonical addresses", () => {
  const h = new Headers({
    "x-real-ip": "203.0.113.1", "x-forwarded-for": "192.0.2.2, 192.0.2.1",
    "x-vercel-forwarded-for": "2001:0DB8::0010", "x-vercel-ip-country": "MA",
    "x-nf-client-connection-ip": "192.0.2.5", "x-nf-geo": JSON.stringify({ country: { code: "FR" } }),
  });
  delete process.env.TRUSTED_PROXY_PLATFORM;
  assert.equal(clientIp(h), "unknown");
  assert.equal(geoFromHeaders(h).countryCode, null);
  process.env.TRUSTED_PROXY_PLATFORM = "vercel";
  assert.equal(clientIp(h), "2001:db8::10");
  assert.equal(geoFromHeaders(h).countryCode, "MA");
  process.env.TRUSTED_PROXY_PLATFORM = "netlify";
  assert.equal(clientIp(h), "192.0.2.5");
  assert.equal(geoFromHeaders(h).countryCode, "FR");
  process.env.TRUSTED_PROXY_PLATFORM = "forwarded";
  assert.equal(clientIp(h), "192.0.2.1");
  assert.equal(canonicalIp("::ffff:192.0.2.1"), "192.0.2.1");
  for (const ip of ["01.2.3.4", "999.0.0.1", "2001::abcd::1", "1.2.3.4:123", "unknown"]) assert.equal(canonicalIp(ip), null);
  delete process.env.TRUSTED_PROXY_PLATFORM;
});

test("edge writes deduplicate and bans survive a transient failure", async t => {
  const ip = "192.0.2.10";
  let now = Date.now(), writes = 0, reads = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.ok(url.startsWith("https://index.example.org/rest/v1/rpc/"));
    if (url.endsWith("log_security_event")) { writes++; return Response.json(true); }
    reads++;
    if (reads === 2) return new Response(null, { status: 503 });
    return Response.json(reads === 1 ? [ip] : []);
  });
  const e = { ip, kind: "probe" as const, method: "GET", severity: 15, path: "/", detail: "", userAgent: "", geo: geoFromHeaders(new Headers()) };
  await Promise.all([logEventEdge(e), logEventEdge(e)]);
  assert.equal(writes, 1);
  assert(await isBanned(ip));
  now += 60_001;
  await logEventEdge(e);
  assert.equal(writes, 2);
  assert(await isBanned(ip));
  now += 4999;
  assert(await isBanned(ip));
  assert.equal(reads, 2);
  now++;
  assert.equal(await isBanned(ip), false);
  assert.equal(reads, 3);
});

test("Netlify edge requests use the real client context and keep public pages available", async t => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "Netlify");
  const platform = process.env.TRUSTED_PROXY_PLATFORM;
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, "Netlify", prior);
    else Reflect.deleteProperty(globalThis, "Netlify");
    if (platform === undefined) delete process.env.TRUSTED_PROXY_PLATFORM;
    else process.env.TRUSTED_PROXY_PLATFORM = platform;
  });
  process.env.TRUSTED_PROXY_PLATFORM = "Netlify";
  const runtime: { context: { ip: string } | null } = { context: null };
  Object.defineProperty(globalThis, "Netlify", { configurable: true, value: runtime });
  const event = { waitUntil() {} } as unknown as NextFetchEvent;
  const request = (path: string, method = "GET", headers = new Headers()) =>
    middleware(new NextRequest("https://example.org" + path, { method, headers }), event);
  const later = Date.now() + 300_000;
  t.mock.method(Date, "now", () => later);
  t.mock.method(globalThis, "fetch", async () => Response.json(["192.0.2.22"]));
  const forwarded = new Headers({ "x-forwarded-for": "192.0.2.1", "x-real-ip": "192.0.2.2" });
  assert.equal(clientIp(forwarded), "unknown");
  for (const path of ["/", "/app", "/check", "/portfolio", "/rewards", "/api/portfolio"]) {
    assert.equal((await request(path)).headers.get("x-middleware-next"), "1");
  }
  assert.equal((await request("/api/control/challenge")).status, 403);
  assert.equal((await request("/control-room")).status, 403);
  assert.equal((await request("/api/claims", "POST")).status, 403);
  assert.equal((await request("/?q=union+select")).status, 403);
  runtime.context = { ip: "::ffff:192.0.2.22" };
  forwarded.set("x-nf-client-connection-ip", "192.0.2.3");
  assert.equal((await request("/", "GET", forwarded)).status, 403);
  runtime.context = { ip: "2001:0db8::1" };
  assert.equal(clientIp(forwarded), "2001:db8::1");
  assert.equal((await request("/api/claims", "POST")).headers.get("x-middleware-next"), "1");
  assert.equal((await request("/api/control/challenge")).headers.get("x-middleware-next"), "1");
});

test("admin sign-in requires canonical encoding and successful atomic nonce consumption", async t => {
  const key = ed25519.utils.randomPrivateKey();
  const wallet = new PublicKey(ed25519.getPublicKey(key)).toBase58();
  process.env.ADMIN_WALLETS = wallet;
  const req = new Request("https://example.org/", { headers: { host: "example.org" } });
  const challenge = createChallenge(req);
  const signature = Buffer.from(ed25519.sign(new TextEncoder().encode(challenge.message), key)).toString("base64");
  const body = { ...challenge, wallet, signature };
  let calls = 0;
  const used = new Set<string>();
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.ok(String(input).endsWith("/rpc/consume_admin_nonce"));
    const { p_nonce } = JSON.parse(String(init.body));
    assert.match(p_nonce, /^[0-9a-f]{32}$/);
    if (++calls > 2) return new Response(null, { status: 503 });
    if (used.has(p_nonce)) return Response.json(false);
    used.add(p_nonce);
    return Response.json(true);
  });
  for (const bad of [signature.trimEnd() + " ", signature.slice(0, -2), signature.slice(0, -1) + " "]) {
    assert.equal((await verifyLogin(req, { ...body, signature: bad })).ok, false);
  }
  assert.equal(calls, 0);
  const results = await Promise.all([verifyLogin(req, body), verifyLogin(req, body)]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(calls, 2);
  assert.equal((await verifyLogin(req, body)).ok, false);
});

test("token metadata cannot select a local route or inline resource", () => {
  for (const url of ["/api/control/me", "//example.org", "data:image/svg+xml,test", "blob:test", "http://example.org", "https://solcleanup.xyz/api/portfolio", "/protocols/../api/x.png"]) {
    assert.equal(tokenImage(url), null);
  }
  assert.equal(tokenImage("/protocols/pump.webp"), "/protocols/pump.webp");
  assert.equal(remoteTokenImage("/protocols/pump.webp"), null);
  assert.equal(remoteTokenImage("https://example.org/logo.png"), "https://example.org/logo.png");
});

test("native, staking, LP and discovered position assets stay out of cleanup", () => {
  const a = { kind: "token", address: "account", mint: "mint", closable: true, burn: true, amountRaw: "1", decimals: 6,
    valueUsd: 1, swapCandidate: true, name: "Example", symbol: "TEST" } as ScannedAccount;
  assert(eligible(a));
  for (const asset of [{ ...a, mint: NATIVE_MINT_2022.toBase58() }, { ...a, mint: Object.keys(LST_MINTS)[0]! }, { ...a, name: "Pool LP" }]) {
    assert.equal(eligible(asset), false);
    assert.deepEqual(splitCleanup([{ ...asset, valueUsd: null }]).closes, []);
  }
  const nft = { ...a, kind: "nft" as const, decimals: 0 };
  for (const results of [{ fees: { items: [], positionMints: ["mint"] } }, { raydium: { items: [], unavailable: true } },
    { damm: { items: [{ label: "reward", amount: "1", positionMint: "mint" }] } }]) {
    const [protectedNft] = protectDestinations(PublicKey.default, [nft], [], results);
    assert.equal(protectedNft?.closable, false);
    assert.equal(protectedNft?.burn, false);
  }
});

test("DAS and market requests stop on abort without scheduling another attempt", async t => {
  const controller = new AbortController();
  let requests = 0;
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    requests++;
    init.signal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
  }));
  const work = [fetchPrices(["a"], 5000, controller.signal), fetchTokenMeta(["a"], 5000, controller.signal),
    sweepAssets("https://example.org", "address", 1, controller.signal)];
  controller.abort();
  await Promise.all(work);
  assert.equal(requests, 3);
});

test("portfolio errors and successes are never shared by a CDN", async t => {
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (String(url).includes("hit_rate_limit")) return Response.json(true);
    const { id } = JSON.parse(String(init.body));
    return Response.json({ jsonrpc: "2.0", id, result: [] });
  });
  for (const wallet of ["invalid!", PublicKey.default.toBase58()]) {
    const res = await GET(new Request("https://example.org/api/portfolio?view=wallet&wallet=" + wallet));
    assert.equal(res.status, wallet === "invalid!" ? 400 : 200);
    assert.match(res.headers.get("cache-control")!, /no-store/);
    assert.equal(res.headers.get("netlify-cdn-cache-control"), "no-store");
    assert.equal(res.headers.get("netlify-vary"), "query");
  }
});

test("SPL token accounts round-trip unsigned 64-bit amounts with the JS layout helpers", () => {
  const buf = Buffer.alloc(AccountLayout.span);
  const account = AccountLayout.decode(buf);
  for (const amount of [0n, 1n, 0x0102030405060708n, (1n << 64n) - 1n]) {
    AccountLayout.encode({ ...account, amount }, buf);
    assert.equal(buf.readBigUInt64LE(64), amount);
    assert.equal(AccountLayout.decode(buf).amount, amount);
  }
});

test("the SPL layout package resolves only the local unsigned conversion implementation", () => {
  const path = require.resolve("bigint-buffer", { paths: [require.resolve("@solana/buffer-layout-utils")] });
  assert.equal(path, require.resolve("../vendor/solana-bigint/index.js"));
  const helpers = require(path);
  for (const suffix of ["BE", "LE"]) {
    const number = 0x0123456789abcdefn;
    const bytes = helpers["toBuffer" + suffix](number, 8);
    assert.equal(helpers["toBigInt" + suffix](bytes), number);
    assert.equal(bytes[0], suffix === "BE" ? 1 : 239);
    assert.throws(() => helpers["toBuffer" + suffix](number, 2), RangeError);
  }
});

test("a long indexed wallet returns verified receipts and caps its signature walk", async t => {
  const wallet = new PublicKey(new Uint8Array(32).fill(5)).toBase58();
  let pages = 0;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.pathname.endsWith("hit_rate_limit")) return Response.json(true);
    if (url.hostname === "index.example.org") {
      if (url.searchParams.has("wallet")) return Response.json([{ signature: "saved", block_time: "2026-01-01", net_lamports: 30 }]);
      return Response.json([{ signature: url.searchParams.has("is_claim") ? "candidate" : "head" }]);
    }
    const { id, params } = JSON.parse(String(init.body));
    if (params[0] !== wallet) return Response.json({ jsonrpc: "2.0", id, result: [] });
    if (++pages > 5) throw new Error("Exceeded page limit");
    const result = Array.from({ length: 1000 }, (_, i) => ({
      signature: "tx" + pages + "-" + i, slot: 10000 - pages * 1000 - i, blockTime: 500, err: null, memo: null,
    }));
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  for (let i = 0; i < 2; i++) {
    const response = await GET(new Request("https://example.org/api/portfolio?wallet=" + wallet));
    const body = await response.json();
    assert.equal(body.claims[0].signature, "saved");
    assert.equal(body.partial, true);
    assert.equal(pages, 5);
  }
});
