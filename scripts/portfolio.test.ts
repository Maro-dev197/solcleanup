import type { ParsedTransactionWithMeta } from "@solana/web3.js";
import { assetTotals, mergeClaims, readClaim } from "../lib/portfolioActivity";
import { additionalActivity } from "../lib/portfolio";
import { TOKEN_PROGRAM_ID, WSOL_MINT } from "../lib/config";
import { USDC } from "../lib/discover/balances";
import { PUMP_PROGRAM_ID } from "../lib/pump";
import { dlmmId } from "../lib/discover/programs";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";

import assert from "node:assert/strict";
import test from "node:test";
import { PublicKey, type Connection } from "@solana/web3.js";
import { loadClaimDetails, type PortfolioClaim } from "../lib/portfolio";
import { FEE_WALLET } from "../lib/config";
import { GET } from "../app/api/portfolio/route";

process.env.SUPABASE_URL = "https://index.example.org";
process.env.SUPABASE_SECRET_KEY = "test";
process.env.RPC_URL = process.env.NEXT_PUBLIC_RPC_URL = "https://mainnet.helius-rpc.com/?api-key=test";

const owner = PublicKey.default.toBase58();
const request = (quick = false) =>
  new Request("https://example.org/api/portfolio?wallet=" + owner + (quick ? "&view=quick" : ""));

test("saved totals render before RPC, shared browser credentials are skipped, and concurrent requests share a public delta", async (t) => {
  let calls = 0;
  const signatures = Array.from({ length: 91 }, (_, i) => ({
    signature: "tx" + i,
    block_time: "2026-10-01T00:00:00Z",
    net_lamports: 1000 + i,
  }));
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const q = url.searchParams;
    if (url.pathname.endsWith("/rpc/hit_rate_limit")) return Response.json(true);
    if (url.hostname === "index.example.org") {
      if (q.has("wallet")) {
        assert.equal(q.get("wallet"), "eq." + owner);
        assert.equal(q.get("is_claim"), "eq.true");
        assert.equal(q.get("select"), "signature,block_time,net_lamports");
        return Response.json(signatures);
      }
      return Response.json(q.has("is_claim") ? [] : [{ signature: "last" }]);
    }
    calls++;
    assert.equal(url.hostname, "api.mainnet-beta.solana.com");
    const { method, id, params } = JSON.parse(String(init.body));
    assert.equal(method, "getSignaturesForAddress");
    assert.equal(params[0], FEE_WALLET);
    assert.equal(params[1].until, "last");
    return Response.json({ jsonrpc: "2.0", id, result: [] });
  });
  const preview = await (await GET(request(true))).json();
  assert.equal(preview.refresh, true);
  assert.equal(preview.claims.length, 91);
  assert.equal(preview.claims[0].closed, null);
  assert.equal(preview.claims[0].receivedLamports, 1000);
  assert.equal(calls, 0);
  const responses = await Promise.all([GET(request()), GET(request()), GET(request(true))]);
  for (const response of responses) assert.equal((await response.json()).claims.length, 91);
  const cached = await (await GET(request(true))).json();
  assert.equal(cached.refresh, undefined);
  assert.equal(calls, 1); // shared Helius credential is never sent
});

test("private RPC refresh never refetches indexed receipts or marks valid totals partial", async (t) => {
  process.env.HISTORY_RPC_URL = "https://server.example.org";
  t.after(() => { delete process.env.HISTORY_RPC_URL; });
  const wallet = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
  const methods: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/rpc/hit_rate_limit")) return Response.json(true);
    if (url.hostname === "index.example.org") {
      if (url.searchParams.has("wallet")) return Response.json(Array.from({length: 91}, (_, i) => ({
        signature: "saved-" + i, block_time: "2026-01-01T00:00:00Z", net_lamports: 200,
      })));
      return Response.json(url.searchParams.has("is_claim") ? [] : [{ signature: "last" }]);
    }
    const { id, method } = JSON.parse(String(init.body));
    methods.push(method);
    if (method === "getSignaturesForAddress") return Response.json({ id, jsonrpc: "2.0", result: [] });
    return new Response("", {status: 429});
  });
  const body = await (await GET(new Request("https://example.org/api/portfolio?view=refresh&wallet=" + wallet))).json();
  assert.deepEqual(methods, ["getSignaturesForAddress"]);
  assert.equal(body.claims.length, 91);
  assert.equal(body.partial, undefined);
});

test("a rate-limited new transaction preserves the indexed claim and marks the result incomplete", async (t) => {
  process.env.HISTORY_RPC_URL = "https://server.example.org";
  t.after(() => {
    delete process.env.HISTORY_RPC_URL;
  });
  const wallet = new PublicKey(new Uint8Array(32).fill(4)).toBase58();
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/rpc/hit_rate_limit")) return Response.json(true);
    if (url.hostname === "index.example.org") {
      if (url.searchParams.has("wallet"))
        return Response.json([{ signature: "saved", block_time: "2026-01-01T00:00:00Z", net_lamports: 200 }]);
      return Response.json(url.searchParams.has("is_claim") ? [] : [{ signature: "last" }]);
    }
    const { id, method } = JSON.parse(String(init.body));
    if (method === "getSignaturesForAddress") return Response.json({ id, jsonrpc: "2.0", result: [
      { signature: "new", slot: 88, blockTime: 1500, err: null, memo: null }
    ] });
    return new Response("", { status: 429 });
  });
  const response = await GET(new Request("https://example.org/api/portfolio?wallet=" + wallet));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.partial, true);
  assert.equal(body.claims[0].receivedLamports, 200);
});

test("receipts match signature and wallet delta, preserve incomplete results and stop on disconnect", async (t) => {
  const rows: PortfolioClaim[] = ["burn", "close", "other"].map((signature) => ({
    signature,
    time: 100,
    closed: null,
    burned: null,
    receivedLamports: 100,
  }));
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls++;
    const params = new URL(url, "http://localhost").searchParams;
    assert.deepEqual(params.getAll("sig"), ["burn", "close", "other"]);
    assert.equal(params.get("wallet"), owner);
    return Response.json({
      claims: [
        { ...rows[2], receivedLamports: 500 },
        { ...rows[1], burned: 0, closed: 1 },
        { ...rows[0], burned: 1, closed: 0 },
      ],
    });
  });
  let result = rows;
  const controller = new AbortController();
  await assert.rejects(
    loadClaimDetails(owner, rows, controller.signal, (batch) => {
      result = mergeClaims(rows, batch);
    }),
    /Incomplete receipts/,
  );
  assert.deepEqual(
    result.map((row) => [row.closed, row.burned]),
    [
      [0, 1],
      [1, 0],
      [null, null],
    ],
  );
  controller.abort();
  await assert.rejects(loadClaimDetails(FEE_WALLET, rows, controller.signal, () => assert.fail()));
  assert.equal(calls, 1);
});

test("full wallet history retains failed transactions, accepts older cursors and rejects malformed requests", async (t) => {
  const signature = "3".repeat(88);
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/rpc/hit_rate_limit")) return Response.json(true);
    reads++;
    assert.equal(url.hostname, "api.mainnet-beta.solana.com");
    const { id, method, params } = JSON.parse(String(init.body));
    assert.equal(method, "getSignaturesForAddress");
    assert.equal(params[0], owner);
    assert.equal(params[1].before, signature);
    return Response.json({
      id,
      jsonrpc: "2.0",
      result: [
        { signature: "old", slot: 42, blockTime: 700, err: { InstructionError: [0, "InvalidArgument"] }, memo: null },
      ],
    });
  });
  const read = (view: string) => GET(new Request(request().url + "&view=" + view));
  assert.equal((await read("wallet&before=oops")).status, 400);
  assert.equal((await read("details&sig=invalid")).status, 400);
  assert.equal(
    (await read("details" + Array.from({ length: 9 }, (_, i) => "&sig=" + (i + 1) + signature.slice(1)).join("")))
      .status,
    400,
  );
  assert.deepEqual(await (await read("wallet&before=" + signature)).json(), {
    transactions: [{ signature: "old", time: 700, slot: 42, failed: true }],
    next: null,
  });
  assert.equal(reads, 1);
});

const mint = new PublicKey(USDC);
const treasury = new PublicKey(FEE_WALLET);
const feeAccount = getAssociatedTokenAddressSync(mint, treasury);
const solFee = { program: "system", parsed: { type: "transfer", info: { source: owner, destination: FEE_WALLET } } };
const tokenIx = (type: string, info: object) => ({ program: "spl-token", parsed: { type, info } });
const instruction = (programId: string, data = "") => ({ programId: new PublicKey(programId), data, accounts: [] });
function fixture(instructions: unknown[], extra = {}) {
  return {
    blockTime: 2000,
    meta: { preBalances: [4000], postBalances: [5100], ...extra },
    transaction: {
      signatures: ["signature"],
      message: {
        accountKeys: [PublicKey.default, mint, feeAccount].map((pubkey) => ({ pubkey })),
        instructions,
      },
    },
  } as unknown as ParsedTransactionWithMeta;
}

test("cashback, burn and two types of close share one net receipt", () => {
  const tx = fixture([
    solFee,
    instruction(PUMP_PROGRAM_ID, "7E9g4XZrCjE"),
    tokenIx("burnChecked", { mint: USDC, tokenAmount: { amount: "9007199254740993", decimals: 6 } }),
    tokenIx("closeAccount", { owner }),
    instruction(PUMP_PROGRAM_ID, "ihFZiQrP7CM"),
  ]);
  const row = readClaim(owner, "signature", tx)!;
  assert.equal(row.closed, 2);
  assert.equal(row.burned, 1);
  assert.equal(row.activity?.protocol, "Pump.fun");
  assert.deepEqual(row.activity?.kinds, ["reward", "burn", "claim"]);
  const records = mergeClaims([row], [{ ...row, activity: undefined }], [row]);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.receivedLamports, 1100);
  assert.equal(assetTotals(records, "burn")[0]?.raw, "9007199254740993");
  assert.equal(readClaim(owner, "mismatch", tx), null);
});

test("swaps report sale output separately from rent and exclude the two temporary accounts", () => {
  const tx = fixture(
    [
      solFee,
      tokenIx("transferChecked", { authority: owner, mint: USDC, tokenAmount: { amount: "500000", decimals: 6 } }),
      {
        ...instruction("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"),
        accounts: [mint, mint, feeAccount, mint, new PublicKey(WSOL_MINT)],
      },
      tokenIx("closeAccount", { owner: "temporary" }),
      tokenIx("closeAccount", { owner: "temporary" }),
      tokenIx("closeAccount", { owner }),
    ],
    {
      innerInstructions: [
        {
          index: 2,
          instructions: [
            tokenIx("transfer", { destination: feeAccount.toBase58(), amount: "1000" }),
            tokenIx("transfer", { source: feeAccount.toBase58(), amount: "30" }),
          ],
        },
      ],
    },
  );
  const row = readClaim(owner, "signature", tx)!;
  assert.equal(row.closed, 1);
  assert.deepEqual(row.activity?.kinds, ["swap"]);
  assert.equal(row.activity?.assets[0]?.raw, "500000");
  assert.equal(row.activity?.swapOutput, 970);
  assert.equal(row.receivedLamports, 1100);
});

test("stranded SOL is distinct from a simple claim for both SPL instruction formats", () => {
  for (const ix of [instruction(TOKEN_PROGRAM_ID, "f"), tokenIx("withdrawExcessLamports", {})]) {
    const row = readClaim(owner, "signature", fixture([solFee, ix]));
    assert.deepEqual(row?.activity?.kinds, ["stranded"]);
    assert.equal(row.closed, 0);
  }
});

test("token-only Meteora rewards are found through receiving accounts and counted net of the transfer", async () => {
  const balance = (address: string, accountIndex: number, amount: string) => ({
    owner: address,
    accountIndex,
    mint: USDC,
    uiTokenAmount: { amount, decimals: 6 },
  });
  const tx = fixture(
    [
      instruction(dlmmId),
      tokenIx("transferChecked", {
        authority: owner,
        destination: feeAccount.toBase58(),
        mint: USDC,
        tokenAmount: { amount: "35", decimals: 6 },
      }),
    ],
    {
      preTokenBalances: [balance(owner, 1, "1000")],
      postTokenBalances: [balance(owner, 1, "1965"), balance(FEE_WALLET, 2, "35")],
      postBalances: [3995],
    },
  );
  const rpc = {
    getTokenAccountsByOwner: async (_owner: PublicKey, filter: { programId: PublicKey }) => ({
      value:
        filter.programId.toBase58() === TOKEN_PROGRAM_ID
          ? [{ pubkey: feeAccount, account: { data: mint.toBuffer() } }]
          : [],
    }),
    getSignaturesForAddress: async () => [{ signature: "signature", err: null }],
    getParsedTransactions: async () => [tx],
  } as unknown as Connection;
  const results: PortfolioClaim[] = [];
  await additionalActivity(rpc, owner, new AbortController().signal, (claims) => results.push(...claims));
  assert.equal(results.length, 1);
  assert.equal(results[0]?.receivedLamports, -5);
  assert.equal(results[0]?.activity?.protocol, "Meteora");
  assert.equal(assetTotals(results, "reward")[0]?.raw, "965");
  assert.equal(readClaim(FEE_WALLET, "signature", tx), null);
});

test("refresh reads all indexed pages, even when the wallet has over 1,000 claims", async (t) => {
  const wallet = new PublicKey(new Uint8Array(32).fill(6)).toBase58();
  const offsets: number[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const q = url.searchParams;
    if (url.pathname.endsWith("/rpc/hit_rate_limit")) return Response.json(true);
    if (url.hostname === "index.example.org") {
      if (q.has("wallet")) {
        const offset = Number(q.get("offset"));
        offsets.push(offset);
        assert.ok(offset <= 1000);
        return Response.json(
          Array.from({ length: offset ? 3 : 1000 }, (_, i) => ({
            signature: "sig" + (offset + i),
            block_time: "2026-10-01T00:00:00Z",
            net_lamports: 42,
          })),
        );
      }
      return Response.json(q.has("is_claim") ? [] : [{ signature: "last" }]);
    }
    const { id, method } = JSON.parse(String(init.body));
    assert.equal(method, "getSignaturesForAddress");
    return Response.json({ id, jsonrpc: "2.0", result: [] });
  });
  const response = await GET(new Request("https://example.org/api/portfolio?wallet=" + wallet));
  const body = await response.json();
  assert.deepEqual(offsets, [0, 1000]);
  assert.equal(body.claims.length, 1003);
  assert.equal(body.claims.at(-1).signature, "sig1002");
});

test("only the missing receipt is retried after a partially throttled group", async (t) => {
  const rows: PortfolioClaim[] = ["done", "retry"].map((signature) => ({
    signature,
    time: 100,
    closed: null,
    burned: null,
    receivedLamports: 100,
  }));
  const groups: string[][] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const params = new URL(url, "http://localhost").searchParams;
    groups.push(params.getAll("sig"));
    const row = rows[groups.length - 1]!;
    return Response.json({ claims: [{ ...row, closed: 1, burned: 0 }], throttled: groups.length === 1 });
  });
  const received: string[] = [];
  await loadClaimDetails(owner, rows, new AbortController().signal, (batch) =>
    received.push(...batch.map((r) => r.signature)),
  );
  assert.deepEqual(received, ["done", "retry"]);
  assert.deepEqual(groups, [["done", "retry"], ["retry"]]);
});
