import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import bs58 from "bs58";
import { Connection, Keypair, type ParsedTransactionWithMeta, PublicKey, SystemInstruction } from "@solana/web3.js";
import { POST as devRpc } from "../app/api/rpc/route";
import { type AssetSource, programs, sources } from "../lib/assetPrograms";
import { protectedDomain } from "../lib/cleanup";
import { FEE_WALLET } from "../lib/config";
import { isDomainMint, scanDomains } from "../lib/discover/domains";
import { buildAssetAction, decodeAsset, scanSource } from "../lib/discover/extraAssets";
import { prepareReview } from "../lib/discover/prepareReview";
import { simulate } from "../lib/discover/transaction";
import { readClaim } from "../lib/portfolioActivity";
import { feeFor, type ScannedAccount } from "../lib/scan";

const pk = (n: number) => new PublicKey(Buffer.alloc(32, n));
const owner = pk(1);
const market = pk(2);
const account = (owner: PublicKey, data: Buffer) => ({ owner, data, executable: false, lamports: 23_357_760 });
function fixture(source: AssetSource, name = "The\u202E NFT") {
  const program = new PublicKey(programs[source]);
  const core = source === "Metaplex Core";
  const v2 = source === "OpenBook v2";
  const data = Buffer.alloc(core ? 75 + Buffer.byteLength(name) : v2 ? 1264 : 3228);
  let address = pk(3);
  if (core) {
    data[0] = 1;
    owner.toBuffer().copy(data, 1);
    data[33] = 2;
    market.toBuffer().copy(data, 34);
    data.writeUInt32LE(Buffer.byteLength(name), 66);
    data.write(name, 70);
  } else if (v2) {
    createHash("sha256").update("account:OpenOrdersAccount").digest().copy(data, 0, 0, 8);
    owner.toBuffer().copy(data, 8);
    market.toBuffer().copy(data, 40);
    data.writeUInt32LE(1, 136);
    const [key, bump] = PublicKey.findProgramAddressSync([Buffer.from("OpenOrders"), owner.toBuffer(), data.subarray(136, 140)], program);
    address = key;
    data[140] = bump;
    for (let i = 0; i < 24; i++) data[336 + 40 * i] = 1;
  } else {
    data.write("serum"); data.write("padding", 3221);
    data[5] = 5;
    market.toBuffer().copy(data, 13);
    owner.toBuffer().copy(data, 45);
    data.fill(255, 109, 125);
  }
  const info = account(program, data);
  return { address, info, decode: () => decodeAsset(source, address, info, owner) };
}

function setup(source: AssetSource) {
  const { info, address, decode } = fixture(source);
  const core = source === "Metaplex Core";
  const refund = core ? 693_000 : info.lamports;
  const balance = 1e8;
  const state = { used: false, changed: false, removed: true };
  const connection = {
    rpcEndpoint: "https://rpc.invalid",
    getProgramAccounts: async () => [{ pubkey: address, account: info }, { pubkey: pk(5), account: { ...info, owner: pk(5) } }],
    getAccountInfo: async (key: PublicKey) => key.equals(address) ? { ...info, lamports: info.lamports + Number(state.changed) } :
      key.equals(market) ? account(info.owner, Buffer.from([5])) : null,
    getSignaturesForAddress: async () => state.used ? [{}] : [],
    getTokenAccountsByOwner: async () => ({ value: [] }),
    getMultipleAccountsInfo: async () => [{ lamports: balance }],
    getLatestBlockhash: async () => ({ blockhash: pk(6).toBase58(), lastValidBlockHeight: 10 }),
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async (tx: { message: { compiledInstructions: unknown[] } }, options: { accounts: { addresses: string[] } }) => {
      assert.deepEqual(options.accounts.addresses, [owner.toBase58(), address.toBase58()]);
      const fee = tx.message.compiledInstructions.length >= 4 ? feeFor(refund) : 0;
      return { value: { accounts: [{ lamports: balance + refund - 5000 - fee },
        !state.removed ? { lamports: 10, data: ["AQ=="] } : core ? { lamports: 897840, data: ["AA=="] } : null] } };
    },
  } as unknown as Connection;
  const asset = decode()!;
  return { connection, state, refund, asset, build: () => buildAssetAction(connection, owner, asset) };
}

for (const source of sources) {
  test(source + " verifies the owner, destination, operation, simulated refund, history and stale state", async t => {
    t.mock.method(globalThis, "fetch", async () => Response.json({ result: { items: [] } }));
    const { connection, asset, state, refund, build } = setup(source);
    const core = source === "Metaplex Core";
    assert.deepEqual(await scanSource(connection, owner, source), [asset]);
    assert.deepEqual(await scanSource(connection, pk(9), source), []);
    const job = { label: source, build };
    const { steps } = await prepareReview(connection, owner, [job]);
    const { action, change } = steps[0]!.preview;
    assert.equal(change, refund - feeFor(refund) - 5000);
    assert.equal(action.rentFee, feeFor(refund));
    const ix = action.instructions[0]!;
    assert.equal(ix.programId.toBase58(), programs[source]);
    const v2 = source === "OpenBook v2";
    assert.equal(ix.data.toString("hex"), core ? "0c00" : v2 ?
      createHash("sha256").update("global:close_open_orders_account").digest("hex").slice(0, 16) : "000e000000");
    assert.ok(ix.keys[v2 ? 3 : 2]!.pubkey.equals(owner));
    assert.ok(ix.keys[v2 ? 2 : 0]!.pubkey.equals(asset.address));
    if (core) {
      assert.equal(asset.name, "The NFT");
      assert.ok(ix.keys[1]!.pubkey.equals(market));
    }
    const transfer = SystemInstruction.decodeTransfer(action.instructions[1]!);
    assert.equal(transfer.toPubkey.toBase58(), FEE_WALLET);
    assert.equal(transfer.lamports, BigInt(feeFor(refund)));
    const ref = { wallet: Keypair.generate().publicKey.toBase58(), shareBps: 4000, code: "test", minimumLamports: 0n };
    const split = await buildAssetAction(connection, owner, asset, ref);
    assert.equal(split.referralCode, ref.code);
    assert.equal((await simulate(connection, owner, split)).change, change);
    const payments = split.instructions.slice(1).map(ix => SystemInstruction.decodeTransfer(ix));
    assert.equal(payments[1]!.toPubkey.toBase58(), ref.wallet);
    assert.equal(payments[1]!.lamports, transfer.lamports * 4n / 10n);
    assert.equal(payments[0]!.lamports + payments[1]!.lamports, transfer.lamports);
    const tx = { blockTime: 10, meta: { preBalances: [1e6], postBalances: [1e6 + change] },
      transaction: { signatures: ["sig"], message: { accountKeys: [{ pubkey: owner }],
        instructions: [{ programId: ix.programId, accounts: ix.keys.map(k => k.pubkey), data: bs58.encode(ix.data) }] } } };
    const claim = readClaim(owner.toBase58(), "sig", tx as unknown as ParsedTransactionWithMeta);
    assert.equal(claim?.activity?.protocol, source);
    assert.equal(claim?.burned, Number(core));
    assert.equal(claim?.closed, Number(!core));
    await assert.rejects(prepareReview(connection, owner, [job, job]), /separately/);
    state.removed = false;
    await assert.rejects(simulate(connection, owner, action), /removal/);
    state.changed = true;
    await assert.rejects(action.recheck(), /changed/);
  });
}

test("nonempty slots, unsettled amounts, rebates and invalid layouts never qualify", () => {
  for (const offset of [77, 85, 93, 101, 109, 124, 3213]) {
    const { info, decode } = fixture("Serum v3");
    info.data[offset] = 1;
    assert.ok(decode()?.protectedReason);
  }
  for (const offset of [144, 152, 160, 168, 176, 184, 192, 232, 336, 1256]) {
    const { info, decode } = fixture("OpenBook v2");
    info.data[offset] = offset >= 336 ? 0 : 1;
    assert.ok(decode()?.protectedReason);
  }
  for (const source of sources) {
    const { info, decode } = fixture(source);
    info.data[0] = 0;
    assert.equal(decode(), undefined);
  }
});

test("Core protects used signers, NFTs holding assets, unavailable DAS, domains and malformed names", async t => {
  const { state, build } = setup("Metaplex Core");
  let answer: unknown = { result: { items: [] } };
  t.mock.method(globalThis, "fetch", async () => Response.json(answer));
  state.used = true;
  await assert.rejects(build(), /signer/);
  state.used = false;
  answer = { result: { items: [{}] } };
  await assert.rejects(build(), /holdings/);
  answer = { error: {} };
  await assert.rejects(build(), /verify assets/);
  assert.ok(fixture("Metaplex Core", "wallet.sol").decode()?.protectedReason);
  const { info, decode } = fixture("Metaplex Core");
  info.data.writeUInt32LE(300, 66);
  assert.equal(decode(), undefined);
});

test("SNS verifies direct ownership and forward resolution, never producing a cleanup action", async () => {
  const registry = new PublicKey("namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX");
  const root = new PublicKey("58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx");
  const reverse = new PublicKey("33m47vH6Eav6jr5Ry86XjhRft2jRBLDnDgPSHoquXi2Z");
  const header = Buffer.concat([root.toBuffer(), owner.toBuffer(), Buffer.alloc(32)]);
  const hash = createHash("sha256").update("SPL Name Serviceexample").digest();
  const [pubkey] = PublicKey.findProgramAddressSync([hash, Buffer.alloc(32), root.toBuffer()], registry);
  const data = Buffer.concat([Buffer.alloc(64), reverse.toBuffer(), Buffer.from([7, 0, 0, 0]), Buffer.from("example")]);
  const conn = {
    getProgramAccounts: async () => [{ pubkey, account: account(registry, header) }],
    getMultipleAccountsInfo: async () => [account(registry, data)],
  } as unknown as Connection;
  assert.deepEqual(await scanDomains(conn, owner), [{ address: pubkey.toBase58(), name: "example.sol" }]);
  assert.deepEqual(await scanDomains(conn, pk(9)), []);
  data[100] = 97;
  assert.deepEqual(await scanDomains(conn, owner), [{ address: pubkey.toBase58() }]);
  assert.ok(protectedDomain({ name: "Example.SOL", amountRaw: "1" } as ScannedAccount));
  assert.ok(await isDomainMint(conn, pk(2).toBase58()));
});

test("development proxy accepts the scoped queries emitted by web3.js and refuses broad scans", async t => {
  const endpoint = "https://app.invalid/api/rpc";
  const original = process.env.NEXT_PUBLIC_RPC_URL;
  delete process.env.NEXT_PUBLIC_RPC_URL;
  t.after(() => { if (original !== undefined) process.env.NEXT_PUBLIC_RPC_URL = original; });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    requests.push(body.params[0]);
    return Response.json({ jsonrpc: "2.0", id: body.id, result: [] });
  });
  const connection = new Connection(endpoint, { fetch: async (_, options) => devRpc(new Request(endpoint, options)) });
  for (const source of sources) assert.deepEqual(await scanSource(connection, owner, source), []);
  assert.deepEqual(await scanDomains(connection, owner), []);
  assert.equal(await isDomainMint(connection, pk(3).toBase58()), false);
  assert.equal(requests.length, 6);
  await assert.rejects(connection.getProgramAccounts(new PublicKey(programs.OpenBook)), /400/);
  assert.equal(requests.length, 6);
});
