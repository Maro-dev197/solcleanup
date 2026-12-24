import test from "node:test";
import assert from "node:assert/strict";
import bs58 from "bs58";
import { ed25519 } from "@noble/curves/ed25519";
import { type Connection, Keypair, type ParsedTransactionWithMeta, PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { FEE_WALLET, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT } from "../lib/config";
import { accumulatorAddress, createClosePumpRewardsInstruction, fetchPumpRewards, nativeRewardInstruction, PUMP_PROGRAM_ID, PUMP_PROGRAMS } from "../lib/pump";
import { batchGross, batchRequest, gaslessBatch, verifyGaslessMessage, rewardShortfall, MAX_SPONSORED, prepareGasless, sponsorable, sponsorableSelection } from "../lib/gasless";
import { vaultBalanceGuard } from "../lib/walletClose";
import { lighthouse } from "../lib/walletBatch";
import { USDC } from "../lib/discover/balances";
import { defaultSelection, bulkEligible, protectDestinations, recoveryRows, rewardRows, toggleSelection } from "../lib/discover/selection";
import { feeFor, type ScannedAccount } from "../lib/scan";
import { gaslessQuote } from "../lib/cleanup";
import { parseSponsorKey, submitGasless } from "../lib/server/gasless";
import { confirmedChange } from "../lib/discover/receipts";
import { readClaim } from "../lib/portfolioActivity";
import { toRow } from "../lib/server/claimSync";

const key = () => Keypair.generate().publicKey;
test("sponsor accepts a matching Base58 wallet export or padded Base64 keypair", () => {
  const sponsor = Keypair.generate();
  const address = sponsor.publicKey.toBase58();
  for (const raw of [bs58.encode(sponsor.secretKey), Buffer.from(sponsor.secretKey).toString("base64")]) {
    assert.ok(parseSponsorKey(raw, address)?.publicKey.equals(sponsor.publicKey));
    assert.ok(parseSponsorKey(raw, key().toBase58()) === null);
  }
});

test("sponsor rejects public addresses, malformed exports and inconsistent keypairs", () => {
  const sponsor = Keypair.generate();
  const address = sponsor.publicKey.toBase58();
  const bad = sponsor.secretKey.slice();
  bad[0] = bad[0]! ^ 1;
  const base64 = Buffer.from(sponsor.secretKey).toString("base64");
  for (const raw of [address, "", "x".repeat(89), "0".repeat(88), base64.slice(0, -2),
    bs58.encode(bad), Buffer.from(bad).toString("base64"), bs58.encode(bad.slice(0, 32))]) {
    assert.ok(parseSponsorKey(raw, address) === null);
  }
});

const system = (lamports: number) => ({ lamports, data: Buffer.alloc(0), owner: SystemProgram.programId });
function fixture(count = 1) {
  const owner = Keypair.generate(), sponsor = Keypair.generate();
  const accounts = Array.from({length: count}, () => key().toBase58());
  const sources = accounts.map((_, i) => {
    const data = Buffer.alloc(165);
    key().toBuffer().copy(data);
    owner.publicKey.toBuffer().copy(data, 32);
    data[108] = 1;
    return { data, owner: new PublicKey(i % 2 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID), lamports: 2_039_280 };
  });
  const state = { payer: system(5_000_000), wallet: null as ReturnType<typeof system> | null,
    cost: 11800, mismatch: 0, sent: [] as VersionedTransaction[], share: 0 };
  const gross = count * 2_039_280, fee = Math.floor(gross / 20), net = gross - fee;
  const rpc = {
    getMultipleAccountsInfoAndContext: async () => ({ context: {slot: 1},
      value: [state.wallet, state.payer, system(4_000_000), ...sources, ...(state.share ? [system(1_000_000)] : [])] }),
    getMinimumBalanceForRentExemption: async () => 890880,
    getFeeForMessage: async () => ({ value: state.cost }),
    getLatestBlockhashAndContext: async () => ({ context: { slot: 2 }, value: { blockhash: key().toBase58() } }),
    simulateTransaction: async () => ({ value: { err: null, unitsConsumed: 15000, accounts: [
      system(net + state.mismatch), system(state.payer.lamports - state.cost), system(4_000_000 + fee - state.share),
      ...sources.map(() => null), ...(state.share ? [system(1_000_000 + state.share)] : []),
    ] } }),
    sendRawTransaction: async (raw: Uint8Array) => state.sent.push(VersionedTransaction.deserialize(raw)),
  } as unknown as Connection;
  const prepare = () => prepareGasless(rpc, sponsor.publicKey, owner.publicKey, accounts, null);
  const submit = (tx: VersionedTransaction, allow = true) => submitGasless(rpc, sponsor, {
    accounts, transaction: Buffer.from(tx.serialize()).toString("base64"),
  }, async () => allow);
  return { owner, sponsor, accounts, state, rpc, sources, prepare, submit, net, fee };
}

function usdcFixture(raw = 100n) {
  const f = fixture();
  const source = f.sources[0]!;
  new PublicKey(USDC).toBuffer().copy(source.data);
  source.data.writeBigUInt64LE(raw, 64);
  const row = {
    address: f.accounts[0]!, kind: "token", programId: TOKEN_PROGRAM_ID, mint: USDC,
    symbol: "USDC", decimals: 6, amountRaw: String(raw), uiAmount: Number(raw) / 1e6,
    valueUsd: Number(raw) / 1e6, lamports: source.lamports, burn: true, closable: true, status: "dust",
  } as ScannedAccount;
  const preview = () => prepareGasless(f.rpc, f.sponsor.publicKey, f.owner.publicKey, f.accounts, null, [row]);
  return { ...f, row, source, preview };
}

function recoveryFixture(mint = false) {
  const f = usdcFixture();
  const reserve = 754475, excess = 733965;
  f.source.lamports = reserve + excess;
  if (mint) {
    const data = Buffer.alloc(82);
    data.writeUInt32LE(1);
    f.owner.publicKey.toBuffer().copy(data, 4);
    data[45] = 1;
    f.source.data = data;
    f.source.owner = new PublicKey(TOKEN_2022_PROGRAM_ID);
  }
  const post = { lamports: reserve, owner: f.source.owner.toBase58(), data: [f.source.data.toString("base64"), "base64"] };
  Object.assign(f.rpc, {
    getAccountInfo: async () => null,
    getMinimumBalanceForRentExemption: async (space: number) => space ? reserve : 329600,
    simulateTransaction: async () => ({ value: { err: null, unitsConsumed: 10000, accounts: [
      system(697267), system(4988200), system(4036698), post,
    ] } }),
  });
  const recover = () => prepareGasless(f.rpc, f.sponsor.publicKey, f.owner.publicKey, f.accounts, null, undefined, excess);
  const send = (tx: VersionedTransaction, expectedExcess = excess) => submitGasless(f.rpc, f.sponsor, {
    accounts: f.accounts, expectedExcess, transaction: Buffer.from(tx.serialize()).toString("base64"),
  }, async () => true);
  return { ...f, post, recover, send, reserve, excess };
}

test("stranded SOL replaces only the close of the same account", () => {
  const { row } = usdcFixture();
  const [source] = recoveryRows({ partial: false, items: [{ kind: "Token account", address: row.address,
    balance: 1488440, space: 165, excess: 733965, inRent: true }] });
  assert.ok(source && !bulkEligible(source));
  const recovery = toggleSelection(new Set([row.address, "claim:fees:0"]), source.id);
  assert.deepEqual([...recovery], ["claim:fees:0", source.id]);
  assert.deepEqual([...toggleSelection(recovery, row.address)], ["claim:fees:0", row.address]);
  assert.deepEqual([...toggleSelection(recovery, source.id)], ["claim:fees:0"]);
});

test("zero SOL sponsored recovery keeps USDC or a controlled mint intact and signs only withdrawal and fee", async () => {
  for (const mint of [false, true]) {
    const f = recoveryFixture(mint);
    const plan = await f.recover();
    assert.equal(plan.net, 697267);
    assert.equal(plan.fee, 36698);
    assert.equal(plan.burnRaw, 0n);
    assert.equal(plan.reserve, f.reserve);
    const { compiledInstructions: ix, staticAccountKeys: keys } = plan.tx.message;
    assert.equal(ix.length, 4);
    assert.deepEqual([...ix[2]!.data], [38]);
    assert.deepEqual(ix[2]!.accountKeyIndexes.map(i => keys[i]!.toBase58()),
      [f.row.address, f.owner.publicKey.toBase58(), f.owner.publicKey.toBase58()]);
    plan.tx.sign([f.owner]);
    await f.send(plan.tx);
    assert.equal(f.state.sent.length, 1);
  }
});

test("sponsored recovery rejects changed authority, balances, instructions, wrapped SOL and mixed actions", async () => {
  for (const change of ["authority", "data", "floor", "amount", "native", "mixed", "close", "mode", "quote"]) {
    const f = recoveryFixture();
    const { tx } = await f.recover();
    if (change === "authority") key().toBuffer().copy(f.source.data, 32);
    if (change === "data") f.post.data[0] = "";
    if (change === "floor") f.post.lamports--;
    if (change === "amount") f.source.lamports--;
    if (change === "native") new PublicKey(WSOL_MINT).toBuffer().copy(f.source.data);
    if (change === "mixed") f.accounts.push(key().toBase58());
    if (change === "close") tx.message.compiledInstructions[2]!.data[0] = 9;
    tx.sign([f.owner]);
    await assert.rejects(change === "mode" ? f.submit(tx) : f.send(tx, f.excess + Number(change === "quote")));
    assert.equal(f.state.sent.length, 0);
  }
  const f = recoveryFixture();
  f.source.lamports = f.reserve + 10000;
  await assert.rejects(prepareGasless(f.rpc, f.sponsor.publicKey, f.owner.publicKey, f.accounts, null, undefined, 10000),
    /minimum wallet balance/);
});

test("lagging simulation retries the same approved transaction and broadcasts only once", async () => {
  const f = usdcFixture();
  const { tx } = await f.preview();
  tx.sign([f.owner]);
  let calls = 0;
  const simulate = f.rpc.simulateTransaction.bind(f.rpc);
  Object.assign(f.rpc, { simulateTransaction: async (actual: VersionedTransaction) => {
    assert.deepEqual(actual.serialize(), tx.serialize());
    if (!calls++) throw Object.assign(new Error("Behind"), { code: -32016 });
    return simulate(actual);
  } });
  await f.submit(tx);
  assert.equal(calls, 2);
  assert.equal(f.state.sent.length, 1);
});

test("zero SOL and 0.0001 USDC require a manual selection and an exact checked burn before closing", async () => {
  const f = usdcFixture();
  assert.equal(defaultSelection([f.row], []).size, 0);
  assert.equal(sponsorable(f.row), false);
  assert.ok(sponsorableSelection([f.row]));
  await assert.rejects(f.prepare());
  const plan = await f.preview();
  assert.equal(plan.burnRaw, 100n);
  assert.equal(plan.net, f.net);
  assert.equal(plan.fee, f.fee);
  const message = plan.tx.message;
  const burn = message.compiledInstructions[2]!;
  assert.equal(message.staticAccountKeys[burn.programIdIndex]?.toBase58(), TOKEN_PROGRAM_ID);
  assert.deepEqual(burn.accountKeyIndexes.map(i => message.staticAccountKeys[i]!.toBase58()),
    [f.row.address, USDC, f.owner.publicKey.toBase58()]);
  assert.equal(burn.data[0], 15); // BurnChecked
  assert.equal(Buffer.from(burn.data).readBigUInt64LE(1), 100n);
  assert.equal(burn.data[9], 6);
  assert.equal(message.compiledInstructions[3]!.data[0], 9); // CloseAccount
  plan.tx.sign([f.owner]);
  await f.submit(plan.tx);
  assert.equal(f.state.sent.length, 1);
});

test("gasless rejects changed USDC amounts before review and after signing", async () => {
  for (const raw of [0n, 101n, 10_000n]) {
    const f = usdcFixture();
    const { tx } = await f.preview();
    tx.sign([f.owner]);
    f.source.data.writeBigUInt64LE(raw, 64);
    await assert.rejects(f.preview());
    await assert.rejects(f.submit(tx));
    assert.equal(f.state.sent.length, 0);
  }
  const f = usdcFixture();
  const { tx } = await f.preview();
  tx.message.compiledInstructions[2]!.data[1] = 1;
  tx.sign([f.owner]);
  await assert.rejects(f.submit(tx));
  assert.equal(f.state.sent.length, 0);
});

test("gasless USDC limit applies to the whole selection and excludes lookalikes and non-burn actions", async () => {
  const { row } = usdcFixture(5000n);
  assert.ok(!sponsorableSelection([row, { ...row, address: key().toBase58() }]));
  assert.ok(sponsorableSelection([usdcFixture(9999n).row]));
  for (const patch of [{ mint: key().toBase58() }, { programId: TOKEN_2022_PROGRAM_ID },
    { amountRaw: "10000" }, { status: "protected" }, { burn: false }, { frozen: true },
    { decimals: 5 }, { valueUsd: 0.05 }, { kind: "nft" }, { harvest: true }, { closable: false }]) {
    assert.ok(!sponsorableSelection([{ ...row, ...patch } as ScannedAccount]));
  }
  for (const change of ["mint", "program", "cap", "combined"]) {
    const f = usdcFixture();
    const { tx } = await f.preview();
    tx.sign([f.owner]);
    if (change === "mint") key().toBuffer().copy(f.source.data);
    if (change === "program") f.source.owner = new PublicKey(TOKEN_2022_PROGRAM_ID);
    if (change === "cap") f.source.data.writeBigUInt64LE(10_000n, 64);
    if (change === "combined") {
      f.accounts.push(key().toBase58());
      const data = Buffer.from(f.source.data);
      data.writeBigUInt64LE(9900n, 64);
      f.sources.push({ ...f.source, data });
    }
    await assert.rejects(f.submit(tx), change === "combined" ? /less than/ : /details changed/);
    assert.equal(f.state.sent.length, 0);
  }
});

test("sponsored closes charge 5% once, standard closes stay at 3.5%, and stale quotes are rejected", async () => {
  const f = fixture();
  const plan = await f.prepare();
  assert.equal(plan.fee, 101_964);
  assert.equal(plan.net, 1_937_316);
  assert.deepEqual(gaslessQuote(2_039_299), { fee: 101_964, net: 1_937_335 });
  assert.equal(feeFor(plan.gross), 71_374);
  const transfer = plan.tx.message.compiledInstructions.at(-1)!;
  assert.equal(Buffer.from(transfer.data).readBigUInt64LE(4), 101_964n);
  const old = Buffer.from(transfer.data);
  old.writeBigUInt64LE(BigInt(feeFor(plan.gross)), 4);
  transfer.data.set(old);
  plan.tx.sign([f.owner]);
  await assert.rejects(f.submit(plan.tx), /changed the cleanup/);
  assert.equal(f.state.sent.length, 0);
});

test("gasless closes mixed token programs with two signatures and no network cost for the owner", async () => {
  const f = fixture(MAX_SPONSORED);
  const plan = await f.prepare();
  assert.equal(plan.net, f.net);
  assert.equal(plan.tx.message.header.numRequiredSignatures, 2);
  assert.equal(plan.tx.message.staticAccountKeys[0]!.toBase58(), f.sponsor.publicKey.toBase58());
  assert.equal(plan.tx.message.staticAccountKeys[1]!.toBase58(), f.owner.publicKey.toBase58());
  assert.equal(plan.tx.message.compiledInstructions.length, MAX_SPONSORED + 3);
  plan.tx.sign([f.owner]);
  const response = await f.submit(plan.tx);
  assert.deepEqual(Object.keys(response), ["signature"]);
  assert.equal(f.state.sent.length, 1);
  const sent = f.state.sent[0]!;
  for (const [i, signer] of [f.sponsor, f.owner].entries()) {
    assert.ok(ed25519.verify(sent.signatures[i]!, sent.message.serialize(), signer.publicKey.toBytes()));
  }
});

test("no broadcast for unsigned requests, changed closes, fee changes, or an instruction touching the sponsor", async () => {
  const f = fixture();
  await assert.rejects(f.submit((await f.prepare()).tx));
  for (const change of ["close", "recipient", "sponsor", "price", "extra"]) {
    const { tx } = await f.prepare();
    const ix = tx.message.compiledInstructions;
    if (change === "close") ix[2]!.data[0] = 8;
    if (change === "recipient") ix[3]!.accountKeyIndexes[1] = 1;
    if (change === "sponsor") ix[3]!.accountKeyIndexes[0] = 0;
    if (change === "price") ix[1]!.data[5] = 1;
    if (change === "extra") ix.push(ix[3]!);
    tx.sign([f.owner]);
    await assert.rejects(f.submit(tx));
  }
  assert.equal(f.state.sent.length, 0);
});

test("server rechecks eligibility, fee, simulated return and shared reservations after wallet approval", async () => {
  for (const change of ["funded", "owner", "balance", "authority", "frozen", "shortfall", "cost", "return", "budget", "duplicate"]) {
    const f = fixture();
    const { tx } = await f.prepare();
    tx.sign([f.owner]);
    const data = f.sources[0]!.data;
    if (change === "funded") f.state.wallet = system(1_000_000);
    if (change === "owner") key().toBuffer().copy(data, 32);
    if (change === "balance") data.writeBigUInt64LE(1n, 64);
    if (change === "authority") { data.writeUInt32LE(1, 129); key().toBuffer().copy(data, 133); }
    if (change === "frozen") data[108] = 2;
    if (change === "shortfall") f.state.payer = system(900000);
    if (change === "cost") f.state.cost = 20001;
    if (change === "return") f.state.mismatch = -1;
    if (change === "duplicate") f.accounts.push(f.accounts[0]!);
    await assert.rejects(f.submit(tx, change !== "budget"), change);
    assert.equal(f.state.sent.length, 0);
  }
});

test("insufficient rent, too many accounts and unsupported selections are excluded", async () => {
  const f = fixture();
  f.sources[0]!.lamports = 770000;
  await assert.rejects(f.prepare(), /minimum wallet/);
  await assert.rejects(fixture(MAX_SPONSORED + 1).prepare());
  const row = { kind: "token", programId: TOKEN_PROGRAM_ID, mint: key().toBase58(),
    status: "empty", amountRaw: "0", uiAmount: 0, closable: true } as ScannedAccount;
  assert.ok(sponsorable(row));
  for (const patch of [{ status: "protected" }, { kind: "nft" }, { kind: "pump" }, { mint: WSOL_MINT },
    { harvest: true }, { burn: true }, { closable: false }, { amountRaw: "1" }]) {
    assert.ok(!sponsorable({ ...row, ...patch } as ScannedAccount));
  }
});

test("referrals split the same service fee without charging the owner extra", async () => {
  const f = fixture();
  f.state.share = Math.floor(f.fee / 4);
  const plan = await prepareGasless(f.rpc, f.sponsor.publicKey, f.owner.publicKey, f.accounts,
    { wallet: key().toBase58(), shareBps: 2500 });
  assert.equal(plan.net, f.net);
  assert.equal(plan.referralFee, f.state.share);
});

test("portfolio, receipts and admin attribute sponsored rent to the owner", () => {
  const f = fixture();
  const owner = f.owner.publicKey.toBase58();
  const tx = { blockTime: 1234, meta: { err: null, preBalances: [5000000, 0], postBalances: [4988200, f.net] },
    transaction: { signatures: ["sig", "owner"], message: {
      accountKeys: [f.sponsor, f.owner].map(k => ({ pubkey: k.publicKey, signer: true, writable: true })),
      instructions: [
        { programId: new PublicKey(TOKEN_PROGRAM_ID), program: "spl-token",
          parsed: { type: "closeAccount", info: { owner, destination: owner } } },
        { programId: SystemProgram.programId, program: "system",
          parsed: { type: "transfer", info: { source: owner, destination: FEE_WALLET, lamports: f.fee } } },
      ],
    } } } as unknown as ParsedTransactionWithMeta;
  assert.equal(confirmedChange(tx, owner, "sig"), f.net);
  assert.equal(readClaim(owner, "sig", tx)?.receivedLamports, f.net);
  assert.equal(readClaim(f.sponsor.publicKey.toBase58(), "sig", tx), null);
  assert.equal(toRow("sig", 1, tx).wallet, owner);
  assert.equal(toRow("sig", 1, tx).net_lamports, f.net);
  tx.transaction.message.instructions[0] = { programId: new PublicKey(TOKEN_PROGRAM_ID), program: "spl-token",
    parsed: { type: "withdrawExcessLamports", info: { authority: owner, destination: owner } } };
  assert.equal(confirmedChange(tx, owner, "sig"), f.net);
  assert.equal(readClaim(owner, "sig", tx)?.receivedLamports, f.net);
  assert.equal(toRow("sig", 1, tx).wallet, owner);
  for (const source of ["pumpCreator", "pump"] as const) {
    const ix = nativeRewardInstruction(f.owner.publicKey, source);
    tx.transaction.message.instructions[0] = { programId: ix.programId,
      accounts: ix.keys.map(k => k.pubkey), data: bs58.encode(ix.data) };
    assert.equal(confirmedChange(tx, owner, "sig"), f.net);
    assert.equal(readClaim(owner, "sig", tx)?.receivedLamports, f.net);
    assert.equal(toRow("sig", 1, tx).wallet, owner);
    assert.equal(toRow("sig", 1, tx).accounts, 0);
  }
  for (const { id, label } of PUMP_PROGRAMS) {
    const address = accumulatorAddress(f.owner.publicKey, id).toBase58();
    const ix = createClosePumpRewardsInstruction(f.owner.publicKey, address, { programId: id, label });
    tx.transaction.message.instructions[0] = { programId: ix.programId,
      accounts: ix.keys.map(k => k.pubkey), data: bs58.encode(ix.data) };
    assert.equal(toRow("sig", 1, tx).wallet, owner);
    assert.equal(readClaim(owner, "sig", tx)?.receivedLamports, f.net);
  }
});

function rewardFixture(amount: number, source: "pumpCreator" | "pump" = "pumpCreator", empty = false) {
  const f = usdcFixture();
  const owner = f.owner.publicKey;
  const ix = nativeRewardInstruction(owner, source);
  const address = ix.keys[1]!.pubkey.toBase58();
  const vault = system(329_600 + amount);
  if (source === "pump") {
    vault.data = Buffer.alloc(137);
    vault.data.set([86, 255, 112, 14, 102, 53, 154, 250]);
    owner.toBuffer().copy(vault.data, 8);
    vault.owner = new PublicKey(PUMP_PROGRAM_ID);
    vault.lamports = 682_375 + amount;
  }
  const post = { lamports: vault.lamports - amount, owner: vault.owner.toBase58() };
  const closes: ScannedAccount[] = [];
  if (empty) {
    f.source.data.writeBigUInt64LE(0n, 64);
    closes.push({ ...f.row, status: "empty", burn: false, uiAmount: 0, amountRaw: "0" });
  } else {
    f.accounts.pop();
    f.sources.pop();
  }
  f.accounts.push(address);
  f.sources.push(vault);
  const gross = amount + (empty ? f.row.lamports : 0);
  const { net, fee } = gaslessQuote(gross);
  Object.assign(f.rpc, {
    getMinimumBalanceForRentExemption: async (space: number) => space ? 682_375 : 329_600,
    simulateTransaction: async () => ({ value: { err: null, unitsConsumed: 33000, accounts: [
      system(net + f.state.mismatch), system(f.state.payer.lamports - f.state.cost), system(4_000_000 + fee - f.state.share),
      ...(empty ? [null] : []), post, ...(f.state.share ? [system(1_000_000 + f.state.share)] : []),
    ] } }),
  });
  const row = { source, items: [{ label: source, amount: "SOL", account: address, lamports: BigInt(amount) }] };
  const selection = gaslessBatch([row], closes)!;
  const preview = () => prepareGasless(f.rpc, f.sponsor.publicKey, owner, f.accounts, null, closes, undefined, selection.rewards);
  return { ...f, preview, row, vault, post, ix, selection };
}

test("sponsored rewards share the full combined fee once and retain the 3x cost floor", async () => {
  const ref = { wallet: key().toBase58(), shareBps: 2500 };
  for (const [amount, empty] of [[1_000_000, false], [750_000, false], [321_130, true]] as const) {
    const f = rewardFixture(amount, "pumpCreator", empty);
    const base = await f.preview();
    f.state.share = Math.min(Math.floor(base.fee / 4), base.fee - base.cost * 3);
    const args = [f.rpc, f.sponsor.publicKey, f.owner.publicKey, f.accounts, ref] as const;
    const plan = await prepareGasless(...args, f.selection.closes, undefined, f.selection.rewards);
    assert.equal(plan.net, base.net);
    assert.equal(plan.referralFee, f.state.share);
    assert.ok(plan.fee - plan.referralFee >= plan.cost * 3);
    const ix = plan.tx.message.compiledInstructions.at(-1)!;
    assert.equal(plan.tx.message.staticAccountKeys[ix.accountKeyIndexes[1]!]!.toBase58(), ref.wallet);
    assert.equal(Buffer.from(ix.data).readBigUInt64LE(4), BigInt(f.state.share));
    plan.tx.sign([f.owner]);
    await prepareGasless(...args, plan.tx);
    await assert.rejects(prepareGasless(f.rpc, f.sponsor.publicKey, f.owner.publicKey, f.accounts,
      { ...ref, wallet: key().toBase58() }, plan.tx));
  }
});

test("tiny creator fees show the gross gap and can be combined with empty rent without double charging", async () => {
  const tiny = rewardFixture(321_130);
  assert.equal(rewardShortfall(321_130), 386_870);
  await assert.rejects(tiny.preview(), /0.00038687 SOL more/);
  assert.equal(tiny.state.sent.length, 0);
  const combined = rewardFixture(321_130, "pumpCreator", true);
  const plan = await combined.preview();
  assert.equal(plan.gross, 2_360_410);
  assert.equal(plan.fee, 118_020);
  assert.equal(plan.net, 2_242_390);
  assert.equal(plan.burnRaw, 0n);
  assert.equal(plan.tx.message.compiledInstructions[2]!.data[0], 9); // close first
  plan.tx.sign([combined.owner]);
  await combined.submit(plan.tx);
  assert.equal(combined.state.sent.length, 1);
});

test("Pump.fun SOL claims verify both wallet PDAs, preserve rent and enforce 3x after signing", async () => {
  for (const source of ["pumpCreator", "pump"] as const) {
    const f = rewardFixture(708_000, source);
    const plan = await f.preview();
    assert.equal(plan.fee, 3 * plan.cost);
    assert.equal(plan.net, 672_600);
    assert.deepEqual(Buffer.from(plan.tx.message.compiledInstructions[3]!.data), f.ix.data);
    plan.tx.sign([f.owner]);
    f.state.cost++;
    await assert.rejects(f.submit(plan.tx), /more before fees/);
    f.state.cost--;
    f.post.lamports--;
    await assert.rejects(f.submit(plan.tx), /simulation/);
    f.post.lamports++;
    f.state.mismatch = -708_000;
    await assert.rejects(f.submit(plan.tx), /simulation/);
    f.state.mismatch = 0;
    assert.equal(f.state.sent.length, 0);
    await f.submit(plan.tx);
    assert.equal(f.state.sent.length, 1);
  }
});

test("gasless rewards reject token payouts, burns, spoofed vaults and stale balances", async () => {
  const f = rewardFixture(900_000);
  const item = f.row.items[0]!;
  assert.equal(gaslessBatch([{ ...f.row, items: [{ ...item, mint: USDC }] }], []), null);
  assert.equal(gaslessBatch([f.row, f.row], []), null);
  assert.equal(gaslessBatch([{ ...f.row, source: "stake" }], []), null);
  assert.equal(gaslessBatch([f.row], [usdcFixture().row]), null);
  const plan = await f.preview();
  plan.tx.sign([f.owner]);
  f.vault.lamports++;
  await assert.rejects(f.preview(), /reward changed/);
  await assert.rejects(f.submit(plan.tx), /changed the cleanup/);
  f.accounts[0] = key().toBase58();
  await assert.rejects(f.submit(plan.tx));
  const cashback = rewardFixture(900_000, "pump");
  key().toBuffer().copy(cashback.vault.data, 8);
  await assert.rejects(cashback.preview());
  assert.equal(f.state.sent.length, 0);
});

test("sponsorship off by default, cross-origin requests refused and missing shared budget prevents broadcast", async () => {
  const { GET, POST } = await import("../app/api/gasless/route");
  delete process.env.GASLESS_SPONSOR_SECRET_KEY;
  delete process.env.SUPABASE_SECRET_KEY;
  const response = GET();
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { sponsor: null });
  const request = (origin: string) => new Request("https://example.org/api/gasless", {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}",
  });
  assert.equal((await POST(request("https://other.example.org"))).status, 403);
  assert.equal((await POST(request("https://example.org"))).status, 503);
  const f = fixture();
  const { tx } = await f.prepare();
  tx.sign([f.owner]);
  await assert.rejects(submitGasless(f.rpc, f.sponsor, {
    accounts: f.accounts, transaction: Buffer.from(tx.serialize()).toString("base64"),
  }), /busy/);
  assert.equal(f.state.sent.length, 0);
});

// Phantom can reuse the Lighthouse key that already protects the cashback vault.
function addWalletCheck(tx: VersionedTransaction, minimum: number) {
  const message = tx.message;
  const programIdIndex = message.staticAccountKeys.findIndex(key => key.toBase58() === lighthouse);
  assert.ok(programIdIndex >= 0);
  const { data } = vaultBalanceGuard(message.staticAccountKeys[1]!, BigInt(minimum));
  message.compiledInstructions.push({ programIdIndex, accountKeyIndexes: [1], data });
}

test("Phantom can request more compute within the sponsor fee cap, never above it", async () => {
  const f = rewardFixture(1_400_000, "pump");
  const { tx, net } = await f.preview();
  const original = Buffer.from(tx.message.serialize());
  addWalletCheck(tx, net);
  const ix = tx.message.compiledInstructions;
  const units = Buffer.from(ix[0]!.data);
  units.writeUInt32LE(250_000, 1);
  ix[0]!.data = units;
  const price = Buffer.from(ix[1]!.data);
  ix[1]!.data = price;
  price.writeBigUInt64LE(40_001n, 1);
  assert.throws(() => verifyGaslessMessage(original, tx), /priority fee/);
  tx.sign([f.owner]);
  await assert.rejects(f.submit(tx), /priority fee/);
  assert.equal(f.state.sent.length, 0);
  price.writeBigUInt64LE(40_000n, 1);
  verifyGaslessMessage(original, tx);
  tx.sign([f.owner]);
  f.state.cost = 20_000;
  await f.submit(tx);
  assert.equal(f.state.sent.length, 1);
});

test("gasless wallet assertions can share Lighthouse, but cannot replace the reviewed guard or change the payout", async () => {
  const f = rewardFixture(900_000, "pump");
  const { tx, net } = await f.preview();
  const original = Buffer.from(tx.message.serialize());
  addWalletCheck(tx, net);
  const ix = tx.message.compiledInstructions;
  ix.unshift({ ...ix.at(-1)!, data: vaultBalanceGuard(f.owner.publicKey, 0n).data });
  const signed = Buffer.from(tx.message.serialize());
  verifyGaslessMessage(original, tx);
  assert.deepEqual(Buffer.from(tx.message.serialize()), signed);
  for (const change of ["removed", "moved", "amount", "target", "extra", "write", "sponsor", "price"]) {
    const altered = VersionedTransaction.deserialize(tx.serialize());
    const ops = altered.message.compiledInstructions;
    if (change === "removed") ops.splice(3, 1);
    if (change === "moved") ops.splice(4, 0, ops.splice(3, 1)[0]!);
    if (change === "amount") ops[3]!.data[3] = ops[3]!.data[3]! ^ 1;
    if (change === "target") ops[3]!.accountKeyIndexes[0] = 1;
    if (change === "extra") ops.push(ops[5]!);
    if (change === "write") ops[0]!.data[0] = 0;
    if (change === "sponsor") ops[0]!.accountKeyIndexes[0] = 0;
    if (change === "price") ops[2]!.data[5] = 1;
    altered.sign([f.owner]);
    await assert.rejects(f.submit(altered), change);
  }
  assert.equal(f.state.sent.length, 0);
  tx.sign([f.owner]);
  await f.submit(tx);
  assert.deepEqual(Buffer.from(f.state.sent[0]!.message.serialize()), signed);
});

test("zero SOL selects cashback, both Pump rents and stranded SOL once without burning PUMP or a cNFT", async () => {
  const f = fixture(1);
  const owner = f.owner.publicKey;
  const token = f.sources[0]!;
  token.owner = new PublicKey(TOKEN_2022_PROGRAM_ID);
  token.data.writeBigUInt64LE(1n, 64);
  token.lamports = 1_539_240;
  const pumps = PUMP_PROGRAMS.map(({ id }) => {
    const data = Buffer.alloc(137);
    data.set([86, 255, 112, 14, 102, 53, 154, 250]);
    owner.toBuffer().copy(data, 8);
    return { owner: new PublicKey(id), data, lamports: 1_346_200 };
  });
  const post = { lamports: 780_225, owner: TOKEN_2022_PROGRAM_ID, data: [token.data.toString("base64"), "base64"] };
  Object.assign(f.rpc, {
    getMultipleAccountsInfoAndContext: async () => ({ context: { slot: 1 },
      value: [null, f.state.payer, system(4_000_000), ...pumps, token] }),
    getMultipleAccountsInfo: async () => [...pumps, null, null],
    getMinimumBalanceForRentExemption: async (space: number) => space === 137 ? 682_375 : space ? 780_225 : 329_600,
    getAccountInfo: async () => null,
    simulateTransaction: async () => ({ value: { err: null, unitsConsumed: 36015, accounts: [
      system(3_278_845), system(4_988_200), system(4_172_570), null, null, post,
    ] } }),
  });
  const rent = (await fetchPumpRewards(f.rpc, owner)).map(a => ({
    address: a.address, kind: "pump", amountRaw: "0", programId: a.info.programId, pump: a.info,
    lamports: a.lamports - (a.info.cashbackLamports ?? 0), status: a.reasons.length ? "protected" : "empty",
    closable: !a.reasons.length, burn: false, reasons: a.reasons,
  } as ScannedAccount));
  const claims = rewardRows({ pump: { items: [{ label: "Cashback", amount: "SOL", account: rent[0]!.address, lamports: 663825n }] } });
  const stranded = recoveryRows({ partial: false, items: [{ kind: "Token account", address: f.accounts[0]!,
    balance: token.lamports, space: 165, excess: 759_015, inRent: false }] });
  const burns = ["token", "cnft"].map((kind, i) => ({ kind, address: i ? key().toBase58() : f.accounts[0],
    amountRaw: "1", status: "dust", burn: true, closable: true } as ScannedAccount));
  const accounts = protectDestinations(owner, [...rent, ...burns], claims);
  const ids = defaultSelection(accounts, claims, stranded);
  assert.equal(ids.size, 4);
  assert.ok(burns.every(a => !ids.has(a.address) && !bulkEligible(a)));
  const closes = accounts.filter(a => ids.has(a.address));
  assert.equal(gaslessBatch([], closes), null);
  assert.equal(gaslessBatch(claims, closes, [stranded[0]!.item, stranded[0]!.item]), null);
  assert.equal(gaslessBatch(claims, closes, [{ ...stranded[0]!.item, address: closes[0]!.address }]), null);
  const batch = gaslessBatch(claims, closes, stranded.map(a => a.item))!;
  assert.equal(batchGross(batch), 3_451_415);
  const { addresses, operations } = batchRequest(batch);
  assert.equal(addresses.length, 3);
  const preview = () => prepareGasless(f.rpc, f.sponsor.publicKey, owner, addresses, null, closes, undefined, batch.rewards, operations);
  const plan = await preview();
  assert.equal(plan.net, 3_278_845);
  assert.equal(plan.fee, 172_570);
  const original = Buffer.from(plan.tx.message.serialize());
  addWalletCheck(plan.tx, plan.net);
  verifyGaslessMessage(original, plan.tx);
  assert.equal(plan.burnRaw, 0n);
  plan.tx.sign([f.owner]);
  const send = (ops: unknown) => submitGasless(f.rpc, f.sponsor, {
    accounts: addresses, operations: ops, transaction: Buffer.from(plan.tx.serialize()).toString("base64"),
  }, async () => true);
  await assert.rejects(send({ ...operations, withdrawals: [{ address: addresses[2], excess: 759_016 }] }));
  await assert.rejects(send({ ...operations, pumpCloses: [addresses[0], addresses[0]] }));
  pumps[1]!.data[40] = 1;
  await assert.rejects(send(operations), /Pump rent/);
  pumps[1]!.data[40] = 0;
  post.lamports--;
  await assert.rejects(send(operations), /simulation/);
  post.lamports++;
  assert.equal(f.state.sent.length, 0);
  await send(operations);
  assert.equal(f.state.sent.length, 1);
});
