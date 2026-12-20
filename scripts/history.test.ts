import assert from "node:assert/strict";
import test from "node:test";
import { PublicKey } from "@solana/web3.js";
import { historyConnection } from "../lib/server/historyRpc";
import { FEE_WALLET } from "../lib/config";

const wallet = new PublicKey(FEE_WALLET);
const browser = "https://mainnet.helius-rpc.com/?api-key=browser-test";
const fallback = "https://api.mainnet-beta.solana.com";

// The test runner isolates this file in its own process.
process.env.NEXT_PUBLIC_RPC_URL = browser;
process.env.RPC_URL = browser;
delete process.env.SUPABASE_URL;

test("a refused browser key retries only history reads, without provider headers or key", async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    urls.push(input);
    if (input === browser) return new Response("", { status: 403 });
    assert.equal(input, fallback);
    assert.deepEqual(init.headers, { "content-type": "application/json" });
    const { id, method } = JSON.parse(String(init.body));
    assert.equal(method, "getSignaturesForAddress");
    return Response.json({ id, jsonrpc: "2.0", result: [] });
  });
  const rpc = historyConnection(true);
  assert.deepEqual(await rpc.getSignaturesForAddress(wallet), []);
  assert.deepEqual(await rpc.getSignaturesForAddress(wallet), []);
  await assert.rejects(rpc.getBalance(wallet));
  assert.deepEqual(urls, [browser, fallback, fallback, browser]);
});

test("a private endpoint or rate limit never triggers the shared-key fallback", async (t) => {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(url);
    return new Response("", { status: url === browser ? 429 : 403 });
  });
  await assert.rejects(historyConnection(true).getSignaturesForAddress(wallet));
  const privateRpc = "https://mainnet.helius-rpc.com/?api-key=server-test";
  process.env.RPC_URL = privateRpc;
  try {
    await assert.rejects(historyConnection(true).getSignaturesForAddress(wallet));
    assert.deepEqual(urls, [browser, privateRpc]);
  } finally {
    process.env.RPC_URL = browser;
  }
});

test("portfolio retries incomplete index pages without committing a partial cursor", async (t) => {
  const { GET } = await import("../app/api/portfolio/route");
  const cursors: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body));
    assert.equal(method, "getSignaturesForAddress");
    let result: unknown[] = [];
    if (params[0] === FEE_WALLET) {
      cursors.push([params[1].before, params[1].until]);
      if (cursors.length === 2) return new Response("", { status: 502 });
      if (!params[1].before) result = Array.from({ length: 1000 }, (_, i) => ({
        signature: "tx" + i, slot: 2000 - i, blockTime: 5000 - i, err: null, memo: null,
      }));
    }
    return Response.json({ id, jsonrpc: "2.0", result });
  });
  const req = new Request("https://example.org/api/portfolio?wallet=11111111111111111111111111111111");
  assert.equal((await GET(req)).status, 502);
  assert.equal((await GET(req)).status, 200);
  assert.deepEqual(cursors, [[undefined, undefined], ["tx999", undefined], [undefined, undefined], ["tx999", undefined]]);
});
