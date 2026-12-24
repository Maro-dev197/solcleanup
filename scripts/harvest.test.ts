import assert from "node:assert/strict";
import test from "node:test";
import { type AccountInfo, ComputeBudgetProgram, type Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { decodeTransferCheckedInstruction, getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { applyRewardFees, checkRewardDestinations, setupRewardAccounts } from "../lib/discover/rewardFees";
import { rewardRows } from "../lib/discover/selection";
import { FEE_WALLET, WSOL_MINT } from "../lib/config";
import { RAY, tokenBalances, USDC } from "../lib/discover/balances";
import { pda, quoteHarvests, reviewHarvest } from "../lib/discover/collect";
import { creatorBalances, creatorClaim, creatorVaults, launchLab } from "../lib/discover/creators";
import { positions } from "../lib/discover/positions";
import { clmm } from "../lib/discover/raydium";
import { damm } from "../lib/discover/meteora";
import { dlmmId, farms, kaminoId } from "../lib/discover/programs";
import { simulate } from "../lib/discover/transaction";
import type { ScannedAccount } from "../lib/scan";

const wallet = new PublicKey(FEE_WALLET);
const usd = new PublicKey(USDC);
const wsol = new PublicKey(WSOL_MINT);
const key = () => Keypair.generate().publicKey;
const info = (data: Buffer, owner = TOKEN_PROGRAM_ID, lamports = 5000000) =>
  ({ data, owner, lamports, executable: false, rentEpoch: 0 });
function data(size: number, tag: string, keys: Record<number, PublicKey>) {
  const bytes = Buffer.alloc(size);
  bytes.set(Buffer.from(tag, "hex"));
  for (const [offset, address] of Object.entries(keys)) bytes.set(address.toBytes(), Number(offset));
  return bytes;
}
function token(mint: PublicKey, owner: PublicKey, amount: bigint) {
  const bytes = data(165, "", { 0: mint, 32: owner });
  bytes[108] = 1;
  bytes.writeBigUInt64LE(amount, 64);
  return bytes;
}

function fixture() {
  const accounts = new Map<string, AccountInfo<Buffer>>();
  const add = (address: PublicKey, bytes: Buffer, program = TOKEN_PROGRAM_ID) =>
    accounts.set(address.toBase58(), info(bytes, program));
  const get = (address: PublicKey) => accounts.get(address.toBase58()) ?? null;
  for (const mint of [usd, wsol]) {
    const bytes = Buffer.alloc(82);
    bytes[45] = 1;
    bytes[44] = mint.equals(usd) ? 6 : 9;
    add(mint, bytes);
  }
  accounts.set(wallet.toBase58(), info(Buffer.alloc(0), SystemProgram.programId, 20000000));
  const rows: { pubkey: PublicKey; account: AccountInfo<Buffer> }[] = [];
  const simulated = { amount: 10n, recipient: wallet };
  const connection = {
    getAccountInfo: async (address: PublicKey) => get(address),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map(get),
    getProgramAccounts: async (program: PublicKey) => rows.filter((r) => r.account.owner.equals(program)),
    getMinimumBalanceForRentExemption: async () => 890880,
    getLatestBlockhash: async () => ({ blockhash: USDC, lastValidBlockHeight: 10 }),
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async (_: unknown, options: { sigVerify: boolean; accounts: { addresses: string[] } }) => {
      assert.equal(options.sigVerify, false);
      const received = options.accounts.addresses.slice(1).map((address) => {
        const mint = [usd, wsol].find((m) => getAssociatedTokenAddressSync(m, wallet).toBase58() === address)!;
        return { data: [token(mint, simulated.recipient, simulated.amount).toString("base64"), "base64"] };
      });
      return { value: { err: null, accounts: [{ lamports: 19995000 }, ...received] } };
    },
  } as unknown as Connection;
  return { connection, add, accounts, rows, simulated };
}

test("treasury setup only opens missing accounts and requires the fee wallet", async () => {
  const { connection, add } = fixture();
  await assert.rejects(setupRewardAccounts(connection, key()), /fee wallet/);
  const ray = new PublicKey(RAY);
  const bytes = Buffer.alloc(82);
  bytes[45] = 1;
  add(ray, bytes);
  add(getAssociatedTokenAddressSync(usd, wallet), token(usd, wallet, 0n));
  const setup = await setupRewardAccounts(connection, wallet);
  const creates = setup.instructions.slice(2);
  assert.equal(creates.length, 2);
  for (const [i, ix] of creates.entries()) {
    assert.ok(ix.keys[0]!.pubkey.equals(wallet) && ix.keys[2]!.pubkey.equals(wallet));
    assert.ok(ix.keys[1]!.pubkey.equals(getAssociatedTokenAddressSync([ray, wsol][i]!, wallet)));
  }
  await assert.rejects(setupRewardAccounts(connection, wallet, USDC), /already set up/);
});

test("three-account setup fixes the wallet budget before simulation and retains signed guards", async () => {
  const { matchesReview } = await import("../lib/walletBatch");
  const { connection, add } = fixture();
  const mint = Buffer.alloc(82);
  mint[45] = 1;
  add(new PublicKey(RAY), mint);
  const setup = await setupRewardAccounts(connection, wallet);
  assert.deepEqual(setup.instructions.slice(0, 2), [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 150_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }),
  ]);
  assert.equal(setup.instructions.length, 5);
  const { tx } = await simulate(connection, wallet, setup);
  const message = tx.message;
  assert.equal(message.version, 0);
  const original = Buffer.from(message.serialize());
  assert.deepEqual(message.compiledInstructions.slice(0, 2).map(ix => ix.data[0]), [2, 3]);
  const programIdIndex = message.staticAccountKeys.length;
  message.staticAccountKeys.push(new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"));
  message.header.numReadonlyUnsignedAccounts++;
  message.compiledInstructions.push({ programIdIndex, accountKeyIndexes: [0], data: Uint8Array.of(5, 0, 0, 0) });
  assert.ok(matchesReview(original, tx));
  message.compiledInstructions[1]!.data[1] = 1;
  assert.equal(matchesReview(original, tx), false);
});

test("multi-token claims use the original assets, preserve balances and reject an underpayment", async () => {
  const { connection, add } = fixture();
  const owner = key();
  const specs = [
    { mint: usd, program: TOKEN_PROGRAM_ID, raw: 1_000_001n, fee: 35_000n, decimals: 6 },
    { mint: key(), program: TOKEN_2022_PROGRAM_ID, raw: 123_456n, fee: 4_320n, decimals: 5 },
  ];
  const items = specs.map(({ mint, raw, decimals }) => ({ mint: mint.toBase58(), raw, decimals, label: "Fees", amount: "gross" }));
  const credits = specs.map(({ mint, program, raw }) => {
    const address = getAssociatedTokenAddressSync(mint, owner, false, program);
    add(address, token(mint, owner, 9_000_000n), program);
    add(getAssociatedTokenAddressSync(mint, wallet, false, program), token(mint, wallet, 0n), program);
    return { mint, address, minimum: raw };
  });
  const action = await applyRewardFees(connection, owner, {
    title: "Harvest", credits, instructions: [], details: [], recheck: async () => {},
  }, items);
  assert.equal(action.instructions.length, 2);
  for (const [i, { mint, program, raw, fee }] of specs.entries()) {
    const { keys, data } = decodeTransferCheckedInstruction(action.instructions[i]!, program);
    assert.equal(data.amount, fee);
    assert.ok(keys.owner.pubkey.equals(owner) && keys.source.pubkey.equals(credits[i]!.address));
    assert.ok(keys.destination.pubkey.equals(getAssociatedTokenAddressSync(mint, wallet, false, program)));
    assert.equal(credits[i]!.minimum, raw);
    assert.equal(action.credits![i]!.minimum, raw - fee);
  }
  let short = 0n;
  add(owner, Buffer.alloc(0), SystemProgram.programId);
  const simulated = { ...connection, simulateTransaction: async () => ({ value: { err: null, accounts: [
    { lamports: 4995000 }, ...specs.map(({ mint, raw, fee }) => ({
      data: [token(mint, owner, 9_000_000n + raw - fee - short).toString("base64"), "base64"],
    })),
  ] } }) } as unknown as Connection;
  await simulate(simulated, owner, action);
  short = 1n;
  await assert.rejects(simulate(simulated, owner, action), /decreased/);
});

test("missing or misdirected fee accounts pause only the affected claim without charging users for setup", async () => {
  const { connection, add } = fixture();
  const items = await tokenBalances(connection, [usd, wsol].map((mint) => ({
    mint: mint.toBase58(), raw: 100_000n, account: key().toBase58(), label: "Reward",
  })));
  add(getAssociatedTokenAddressSync(wsol, wallet), token(wsol, wallet, 0n));
  const recipient = getAssociatedTokenAddressSync(usd, wallet);
  const owner = key();
  const claim = { title: "Claim", instructions: [], details: [], recheck: async () => {},
    credits: [{ mint: usd, address: getAssociatedTokenAddressSync(usd, owner) }] };
  for (const state of ["missing", "wrong owner"]) {
    if (state === "wrong owner") add(recipient, token(usd, key(), 0n));
    const result = await checkRewardDestinations(connection, { items });
    assert.equal(result.items.length, 2);
    assert.deepEqual(rewardRows({ launchLab: result }).map((r) => r.items[0]!.mint), [WSOL_MINT]);
    await assert.rejects(applyRewardFees(connection, owner, claim, [items[0]!]), /cannot receive/);
  }
  add(recipient, token(usd, wallet, 0n));
  assert.equal(rewardRows({ launchLab: await checkRewardDestinations(connection, { items }) }).length, 2);
});

test("Raydium CLMM collects multiple payouts once and never removes liquidity", async () => {
  const { connection, add, simulated } = fixture();
  const mint = key(), proof = key(), pool = key(), pos = pda(clmm, "position", mint);
  const bytes = data(281, "466f967ee60f1975", { 9: mint, 41: pool });
  bytes.writeInt32LE(-60, 73);
  bytes.writeInt32LE(60, 77);
  const state = data(1544, "f7ede3f5d7c3de46", { 73: usd, 105: wsol, 137: key(), 169: key(), 454: usd, 486: key() });
  state.writeUInt16LE(1, 235);
  add(pos, bytes, clmm);
  add(pool, state, clmm);
  add(proof, token(mint, wallet, 1n));
  add(getAssociatedTokenAddressSync(usd, wallet), token(usd, wallet, 3n));
  const nft = { mint: mint.toBase58(), address: proof.toBase58(), decimals: 0, amountRaw: "1", kind: "nft" } as ScannedAccount;
  const found = await positions(connection, wallet, "raydium", [nft, nft]);
  assert.equal(found.plans.length, 1);
  const result = await quoteHarvests(connection, wallet, found);
  assert.deepEqual(result.items.map((b) => b.raw), [7n, 10n]);
  assert.equal(new Set(result.items.map((b) => b.harvestId)).size, 1);
  const claim = await reviewHarvest(found, result.items);
  const ix = claim.instructions.at(-1)!;
  assert.ok(ix.programId.equals(clmm));
  assert.equal(ix.data.toString("hex"), "3a7fbc3e4f52c460" + "00".repeat(32));
  assert.ok(ix.keys[9]!.pubkey.equals(getAssociatedTokenAddressSync(usd, wallet)));
  assert.ok(ix.keys[17]!.pubkey.equals(ix.keys[9]!.pubkey));
  await simulate(connection, wallet, claim);
  simulated.amount = 9n;
  await assert.rejects(simulate(connection, wallet, claim), /decreased/);
  simulated.recipient = key();
  await assert.rejects(simulate(connection, wallet, claim), /does not belong/);
  add(proof, token(mint, key(), 1n));
  await assert.rejects(claim.recheck());
});

test("Raydium V3, V5 and V6 use zero-amount harvests and reject a changed ledger", async () => {
  for (const spec of farms) {
    const { connection, add, rows } = fixture();
    const program = new PublicKey(spec.program);
    const pool = key(), lp = key(), reward = key(), v6 = spec.version === 6;
    const ledger = pda(program, pool, wallet, v6 ? "farmer_info_associated_seed" : "staker_info_v2_associated_seed");
    const bytes = data(spec.size, "", { [spec.offset - 32]: pool, [spec.offset]: wallet });
    bytes.writeBigUInt64LE(1000n, spec.offset + 32);
    add(ledger, bytes, program);
    rows.push({ pubkey: ledger, account: info(bytes, program) });
    const state = data(v6 ? 1976 : 224, "", { [v6 ? 104 : 16]: lp, [v6 ? 216 : 48]: reward });
    if (v6) state[136] = 1;
    add(pool, state, program);
    add(lp, token(wsol, pda(program, pool), 50000n));
    add(reward, token(usd, pda(program, pool), 500n));
    const discovery = await positions(connection, wallet, "farm", []);
    const quote = await quoteHarvests(connection, wallet, discovery);
    assert.equal(quote.items[0]?.mint, USDC);
    const action = await reviewHarvest(discovery, quote.items);
    assert.equal(action.instructions.at(-1)!.data.toString("hex"), (v6 ? "02" : spec.version === 5 ? "0c" : "0b") + "00".repeat(8));
    bytes.set(key().toBytes(), spec.offset);
    await assert.rejects(action.recheck());
  }
});

test("DAMM v2 separates fees and incentives and ignores foreign positions", async () => {
  const { connection, add } = fixture();
  const mint = key(), proof = key(), pool = key(), pos = pda(damm, "position", mint);
  const bytes = data(408, "aabc8fe47a40f7d0", { 8: pool, 40: mint });
  const state = data(1112, "f19a6d0411b16dbc", { 168: usd, 200: wsol, 232: key(), 264: key(), 744: wsol, 776: key() });
  state[728] = 1;
  add(pos, bytes, damm);
  add(pool, state, damm);
  add(proof, token(mint, wallet, 1n));
  const nft = { mint: mint.toBase58(), address: proof.toBase58(), decimals: 0, amountRaw: "1", kind: "token" } as ScannedAccount;
  const found = await positions(connection, wallet, "damm", [nft]);
  assert.deepEqual(found.positionMints, [mint.toBase58()]);
  const [fees, rewards] = await Promise.all(found.plans.map((p) => p.build()));
  assert.equal(fees?.instructions.at(-1)?.data.toString("hex"), "b4269a118521a2d3");
  assert.equal(rewards?.instructions.at(-1)?.data.toString("hex"), "955fb5f25e5a9ea20000");
  assert.ok(rewards?.credits?.[0]?.address.equals(getAssociatedTokenAddressSync(wsol, wallet)));
  bytes.set(key().toBytes(), 40);
  assert.deepEqual(await positions(connection, wallet, "damm", [nft]), { plans: [], incomplete: true });
});

test("DLMM partitions bins across zero and excludes third-party fee recipients", async () => {
  const { connection, rows, add } = fixture();
  const program = new PublicKey(dlmmId);
  const pool = key(), pos = key();
  const bytes = data(8120, "75b0d4c7f5b485b6", { 8: pool, 40: wallet });
  bytes.writeInt32LE(-2, 7912);
  bytes.writeInt32LE(69, 7916);
  const state = data(904, "210b3162b565b10d", { 88: usd, 120: wsol, 152: key(), 184: key(), 264: usd, 296: key() });
  add(pool, state, program);
  rows.push({ pubkey: pos, account: info(bytes, program) });
  const { plans } = await positions(connection, wallet, "dlmm", []);
  assert.equal(plans.length, 4);
  const actions = await Promise.all(plans.map((p) => p.build()));
  const fees = actions.filter((_, i) => i % 2 === 0).map((a) => a.instructions.at(-1)!);
  assert.deepEqual(fees.map((ix) => [ix.data.readInt32LE(8), ix.data.readInt32LE(12)]), [[-2, 67], [68, 69]]);
  assert.ok(fees[0]!.keys[14]!.pubkey.equals(pda(program, "bin_array", pool, Buffer.alloc(8, 255))));
  bytes.set(key().toBytes(), 8001);
  assert.equal((await positions(connection, wallet, "dlmm", [])).plans.length, 2);
});

test("Kamino harvest binds farm, mint, user state and the owner's token account", async () => {
  const { connection, rows, add } = fixture();
  const program = new PublicKey(kaminoId);
  const farm = key(), user = key();
  const bytes = data(920, "48b155f94ca7ba7e", { 16: farm, 48: wallet });
  bytes[248] = 7;
  rows.push({ pubkey: user, account: info(bytes, program) });
  add(user, bytes, program);
  const state = data(8336, "c666d84a3f42a3be", { 40: key(), 192: usd, 312: pda(program, "rvault", farm, usd), 7288: key() });
  state[7232] = 1;
  add(farm, state, program);
  const found = await positions(connection, wallet, "kamino", []);
  const quote = await quoteHarvests(connection, wallet, found);
  const action = await reviewHarvest(found, quote.items);
  const ix = action.instructions.at(-1)!;
  assert.equal(ix.data.toString("hex"), "44c8e4e9b820e2bc0000000000000000");
  assert.ok(ix.keys[5]!.pubkey.equals(getAssociatedTokenAddressSync(usd, wallet)));
  assert.ok(ix.keys[9]!.pubkey.equals(program));
  bytes.set(key().toBytes(), 48);
  await assert.rejects(action.recheck());
});

test("Creator vaults separate rent, reject mismatched wallets and pay the creator only", async () => {
  const { connection, add, accounts } = fixture();
  const vaults = creatorVaults(wallet);
  for (const v of vaults) {
    if (v.mint) add(v.address, token(v.mint, v.authority, 300n));
    else accounts.set(v.address.toBase58(), info(Buffer.alloc(0), SystemProgram.programId, 891880));
  }
  const found = await creatorBalances(connection, wallet);
  assert.equal(found.pumpCreator.items[0]?.lamports, 1000n);
  assert.equal(found.swapCreator.items.length, 2);
  assert.equal(found.launchLab.items.length, 4);
  for (const source of ["pumpCreator", "swapCreator", "launchLab"] as const) {
    for (const item of found[source].items) {
      const claim = await creatorClaim(connection, wallet, source, item);
      const ix = claim.instructions.at(-1)!;
      if (item.mint) {
        const dest = getAssociatedTokenAddressSync(new PublicKey(item.mint), wallet);
        assert.ok(ix.keys.some((k) => k.pubkey.equals(dest) && k.isWritable));
        assert.equal(claim.credits![0]!.minimum, 300n);
      } else assert.equal(claim.minimumGain, 1000n);
      if (source === "launchLab") assert.ok(ix.programId.equals(launchLab) && ix.keys[0]!.isSigner);
      await assert.rejects(creatorClaim(connection, key(), source, item));
    }
  }
  const first = vaults[2]!;
  add(first.address, token(wsol, key(), 300n));
  assert.ok((await creatorBalances(connection, wallet)).swapCreator.warning);
});

test("A zero harvest stays empty and a failed simulation stays incomplete", async () => {
  const { connection, simulated, rows, add } = fixture();
  const program = new PublicKey(dlmmId);
  const pool = key(), pos = key();
  const bytes = data(8120, "75b0d4c7f5b485b6", { 8: pool, 40: wallet });
  add(pool, data(904, "210b3162b565b10d", { 88: usd, 120: wsol, 152: key(), 184: key() }), program);
  rows.push({ pubkey: pos, account: info(bytes, program) });
  const found = await positions(connection, wallet, "dlmm", []);
  simulated.amount = 0n;
  assert.deepEqual(await quoteHarvests(connection, wallet, found), { items: [] });
  await assert.rejects(simulate(connection, wallet, await found.plans[0]!.build()), /No reward/);
  simulated.recipient = key();
  assert.ok((await quoteHarvests(connection, wallet, found)).warning);
});

test("Only discovery shares a blockhash and skips the fee lookup", async () => {
  const { connection, rows, add } = fixture();
  const pool = key(), program = new PublicKey(dlmmId);
  add(pool, data(904, "210b3162b565b10d", { 88: usd, 120: wsol, 152: key(), 184: key() }), program);
  for (let i = 0; i < 3; i++) {
    const pubkey = key(), bytes = data(8120, "75b0d4c7f5b485b6", { 8: pool, 40: wallet });
    add(pubkey, bytes, program);
    rows.push({ pubkey, account: info(bytes, program) });
  }
  let hashes = 0, fees = 0;
  const block = connection.getLatestBlockhash.bind(connection);
  connection.getLatestBlockhash = () => { hashes++; return block(); };
  connection.getFeeForMessage = async () => ({ value: ++fees === 1 ? 5000 : null, context: { slot: 1 } });
  const found = await positions(connection, wallet, "dlmm", []);
  const quote = await quoteHarvests(connection, wallet, found);
  assert.equal(quote.items.length, 6);
  assert.deepEqual([hashes, fees], [1, 0]);
  const claim = await reviewHarvest(found, quote.items.slice(0, 2));
  assert.equal((await simulate(connection, wallet, claim)).fee, 5000);
  await assert.rejects(simulate(connection, wallet, claim), /network fee/);
  assert.deepEqual([hashes, fees], [3, 2]);
});

test("Raydium payouts show RAY for the canonical mint in details and totals", async () => {
  const { rewardTotals } = await import("../lib/discover/totals");
  const { connection } = fixture();
  const items = await tokenBalances(connection, [{ mint: RAY, account: key().toBase58(), label: "Reward", raw: 55990n }]);
  assert.equal(items[0]?.amount, "0.05599 RAY");
  assert.deepEqual(rewardTotals({ raydium: { items } }).amounts, ["0.05599 RAY"]);
});

test("token referrals split in-kind only to an existing matching, unfrozen ATA", async () => {
  const owner = key(), ref = key();
  const { connection, add } = fixture();
  for (const program of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const ata = (user: PublicKey) => getAssociatedTokenAddressSync(usd, user, false, program);
    add(ata(wallet), token(usd, wallet, 0n), program);
    const build = () => applyRewardFees(connection, owner, {
      title: "Harvest", details: [], instructions: [], recheck: async () => {},
      credits: [{ address: ata(owner), mint: usd, minimum: 1_000_000n }],
    }, [{ label: "Reward", amount: "1 USDC", raw: 1_000_000n, decimals: 6, mint: USDC }],
    { wallet: ref.toBase58(), code: "test", minimumLamports: 0n, shareBps: 4000 });
    const frozen = token(usd, ref, 0n);
    frozen[108] = 2;
    for (const invalid of [null, frozen, token(usd, key(), 0n), token(wsol, ref, 0n)]) {
      if (invalid) add(ata(ref), invalid, program);
      const single = await build();
      assert.equal(single.instructions.length, 1);
      assert.equal(decodeTransferCheckedInstruction(single.instructions[0]!, program).data.amount, 35000n);
    }
    add(ata(ref), token(usd, ref, 0n), program);
    const split = await build();
    assert.equal(split.credits![0]!.minimum, 965000n);
    assert.equal(split.referralCode, undefined);
    const payments = split.instructions.map(ix => decodeTransferCheckedInstruction(ix, program));
    assert.deepEqual(payments.map(p => p.data.amount), [21000n, 14000n]);
    assert.ok(payments[1]!.keys.destination.pubkey.equals(ata(ref)));
  }
});
