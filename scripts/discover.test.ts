import assert from "node:assert/strict";
import test from "node:test";
import { type Connection, Keypair, PublicKey, StakeProgram, SystemInstruction, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { buildRecovery, directAuthority, inspectAddress } from "../lib/discover/stranded";
import { excessTotals, findExcess, recoveryQuote } from "../lib/excess";
import { FEE_WALLET, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT } from "../lib/config";
import { scanRewards, type Results } from "../lib/discover";
import { units, USDC } from "../lib/discover/balances";
import { mintCopy, summarizeMint } from "../lib/mintPreview";
import { orcaBalances, growthOwed } from "../lib/discover/orca";
import { pumpBalances } from "../lib/discover/pump";
import { stakeBalances } from "../lib/discover/stake";
import { accumulatorAddress, PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID } from "../lib/pump";

const wallet = new PublicKey(FEE_WALLET);
const partner = { wallet: Keypair.generate().publicKey.toBase58(), code: "partner", shareBps: 2500, minimumLamports: 0n };

test("SOL referrals use exact amounts, capped rates and funded destinations", async () => {
  const { solFeeTransfers, referralKey } = await import("../lib/feeSplit");
  const owner = Keypair.generate().publicKey;
  const fee = 9_007_199_254_740_999n;
  const split = solFeeTransfers(owner, fee, { ...partner, shareBps: 10000 });
  assert.equal(split.referralCode, partner.code);
  const amounts = split.transfers.map(ix => SystemInstruction.decodeTransfer(ix).lamports);
  assert.deepEqual(amounts, [fee - fee / 2n, fee / 2n]);
  assert.equal(referralKey(owner, partner, new PublicKey(partner.wallet)), null);
  for (const ref of [undefined, { ...partner, shareBps: 0 }, { ...partner, wallet: owner.toBase58() },
    { ...partner, wallet: FEE_WALLET }, { ...partner, wallet: "invalid" }, { ...partner, minimumLamports: 329600n }]) {
    const skipped = solFeeTransfers(owner, 4000n, ref);
    assert.equal(skipped.referralCode, undefined);
    assert.equal(skipped.transfers.length, 1);
    const only = SystemInstruction.decodeTransfer(skipped.transfers[0]!);
    assert.ok(only.toPubkey.equals(wallet) && only.lamports === 4000n);
  }
  assert.equal(solFeeTransfers(owner, 0n, partner).transfers.length, 0);
  assert.equal(solFeeTransfers(owner, 3n, partner).referralCode, undefined);
  assert.equal(solFeeTransfers(owner, 4000n, { ...partner, minimumLamports: 1000n }).transfers.length, 2);
});

function dataFor(size: number, hex: string) {
  const data = Buffer.alloc(size);
  data.set(Buffer.from(hex, "hex"));
  return data;
}
function info(data: Buffer, owner: PublicKey, lamports = 1_000_000) {
  return { data, owner, lamports, executable: false, rentEpoch: 0 };
}
const rpc = (methods: Record<string, unknown>) => methods as unknown as Connection;

test("mint previews show exact excess and omit authority addresses and signer lists", () => {
  const item = {
    address: USDC, kind: "Mint" as const, program: TOKEN_PROGRAM_ID, authority: FEE_WALLET,
    excess: 1, reserve: 1_461_600, balance: 1_461_601,
    multisig: { required: 1, signers: [WSOL_MINT] },
  };
  const mint = summarizeMint(item, "FAKE");
  assert.deepEqual(mint, { address: USDC, program: "SPL Token", symbol: "USDC", excess: 1, authority: "multisig" });
  assert.equal(mintCopy(mint).title, "0.000000001 SOL stranded on the USDC mint");
  assert.equal(mintCopy(mint).status, "Multisig approval required");
  assert.throws(() => summarizeMint({ ...item, kind: "Token account" }));
  assert.throws(() => summarizeMint({ ...item, excess: Number.MAX_SAFE_INTEGER + 1 }));
});

test("Token-2022 mint cards distinguish empty and revoked mints and reject unsafe tickers", () => {
  const item = {
    address: wallet.toBase58(), program: TOKEN_2022_PROGRAM_ID, kind: "Mint" as const, authority: null,
    excess: 500_000_000, reserve: 1_000_000, balance: 501_000_000,
  };
  const mint = summarizeMint(item, "USDC");
  assert.equal(mint.program, "Token-2022");
  assert.equal(mint.symbol, null);
  assert.equal(summarizeMint(item, "<b>Mint</b>").symbol, null);
  assert.equal(mintCopy(mint).status, "Mint authority revoked");
  assert.match(mintCopy(mint).description, /cannot be withdrawn/);
  assert.equal(mintCopy(summarizeMint({ ...item, authority: USDC })).status, "Mint authority required");
  const empty = mintCopy(summarizeMint({ ...item, excess: 0, balance: item.reserve }, "BONK"));
  assert.equal(empty.title, "No stranded SOL on the BONK mint");
  assert.equal(empty.amount, "0");
  assert.equal(empty.status, "No SOL above the rent minimum");
});

test("exact units retain lamports and large token amounts", () => {
  assert.equal(units(1n, 9), "0.000000001");
  assert.equal(units(10000n, 0), "10000");
  assert.equal(units(18446744073709551615n, 6), "18446744073709.551615");
});

test("Pump and PumpSwap count only held cashback, above reserve, for the correct authority", async () => {
  for (const swap of [false, true]) {
    const id = swap ? PUMP_AMM_PROGRAM_ID : PUMP_PROGRAM_ID;
    const data = dataFor(106, "56ff700e66359afa");
    data.set(wallet.toBytes(), 8);
    data.writeBigUInt64LE(90_000_000n, 57); // trading volume
    data.writeBigUInt64LE(40_000n, 74); // historical earnings
    const token = Buffer.alloc(165);
    token.set(new PublicKey(swap ? WSOL_MINT : USDC).toBytes());
    token.set(accumulatorAddress(wallet, id).toBytes(), 32);
    token.writeBigUInt64LE(500_000n, 64);
    token[108] = 1;
    const connection = rpc({
      getMultipleAccountsInfo: async () => [info(data, new PublicKey(id)), info(token, new PublicKey(TOKEN_PROGRAM_ID)), null],
      getMinimumBalanceForRentExemption: async () => 999_999,
    });
    const amounts = (await pumpBalances(connection, wallet, swap)).items.map((i) => i.amount);
    assert.deepEqual(amounts, swap ? ["0.0005 wSOL"] : ["0.000000001 SOL", "0.5 USDC"]);
    await assert.rejects(pumpBalances(connection, PublicKey.default, swap));
    token[32] = token[32]! ^ 1;
    await assert.rejects(pumpBalances(connection, wallet, swap));
  }
});

test("Scan verifies blank Pump.fun cashback by unsigned simulation and keeps the reserve protected", async () => {
  const { fetchPumpRewards, nativeCashbackInstruction } = await import("../lib/pump");
  const { TransactionMessage } = await import("@solana/web3.js");
  const owner = Keypair.generate().publicKey;
  const account = accumulatorAddress(owner, PUMP_PROGRAM_ID);
  const data = dataFor(137, "56ff700e66359afa");
  const source = info(data, new PublicKey(PUMP_PROGRAM_ID), 1_844_400);
  const recipient = { lamports: 395_865_850 };
  const reserve = { owner: PUMP_PROGRAM_ID, lamports: 682_375 };
  let simulations = 0;
  const connection = rpc({
    getMultipleAccountsInfo: async (addresses: PublicKey[]) => {
      assert.ok(addresses[0]!.equals(account));
      return [source, null, null, null];
    },
    getMinimumBalanceForRentExemption: async () => 682_375,
    getBalance: async () => 394_708_825,
    getLatestBlockhash: async () => ({ blockhash: PublicKey.default.toBase58() }),
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async (tx: import("@solana/web3.js").VersionedTransaction, options: { sigVerify: boolean; accounts: { addresses: string[] } }) => {
      simulations++;
      assert.equal(options.sigVerify, false);
      assert.deepEqual(options.accounts.addresses, [owner.toBase58(), account.toBase58()]);
      assert.ok(tx.signatures.every(sig => sig.every(byte => byte === 0)));
      const expected = new TransactionMessage({ payerKey: owner, recentBlockhash: PublicKey.default.toBase58(),
        instructions: [nativeCashbackInstruction(owner)] }).compileToV0Message();
      assert.deepEqual(tx.message.serialize(), expected.serialize());
      return { value: { err: null, accounts: [recipient, reserve] } };
    },
  });
  const result = await pumpBalances(connection, owner, false);
  assert.equal(result.warning, undefined);
  assert.deepEqual(result.items.map(item => item.lamports), [1_162_025n]);
  const [rent] = await fetchPumpRewards(connection, owner);
  assert.ok(rent?.reasons.length);
  assert.equal(rent?.info.cashbackLamports, undefined);

  recipient.lamports--;
  await assert.rejects(pumpBalances(connection, owner, false), /Unverified/);
  recipient.lamports++;
  reserve.lamports--;
  await assert.rejects(pumpBalances(connection, owner, false), /Unverified/);
  reserve.lamports++;
  data[136] = 1;
  await assert.rejects(pumpBalances(connection, owner, false), /Invalid accumulator/);
  data[136] = 0;
  source.owner = new PublicKey(PUMP_AMM_PROGRAM_ID);
  await assert.rejects(pumpBalances(connection, owner, false), /Invalid accumulator/);
  source.owner = new PublicKey(PUMP_PROGRAM_ID);
  data.set(wallet.toBytes(), 8);
  await assert.rejects(pumpBalances(connection, owner, false), /Invalid accumulator/);
  assert.equal(simulations, 3);
});

test("stake must be unlocked, inactive and under this wallet’s withdrawal authority", async () => {
  const clock = Buffer.alloc(40);
  clock.writeBigUInt64LE(10n, 16);
  clock.writeBigUInt64LE(1000n, 32);
  const history = Buffer.alloc(40);
  history.writeBigUInt64LE(1n);
  history.writeBigUInt64LE(9n, 8);
  history.writeBigUInt64LE(1_000_000n, 16);
  history.writeBigUInt64LE(10_000n, 32);
  const stake = (deactivation?: bigint, lock = 0n, owner = wallet) => {
    const data = Buffer.alloc(200);
    data.writeUInt32LE(deactivation === undefined ? 1 : 2);
    data.set(owner.toBytes(), 44);
    data.writeBigUInt64LE(lock, 76);
    data.writeBigUInt64LE(deactivation ?? 0n, 172);
    return { pubkey: wallet, account: info(data, StakeProgram.programId) };
  };
  const connection = rpc({
    getProgramAccounts: async () => [stake(), stake(9n), stake(10n), stake(2n ** 64n - 1n), stake(9n, 1001n), stake(9n, 0n, PublicKey.default)],
    getMultipleAccountsInfo: async () => [{ data: clock }, { data: history }],
  });
  assert.equal((await stakeBalances(connection, wallet)).items.length, 2);
  history.writeBigUInt64LE(100_000n, 32);
  const partial = await stakeBalances(connection, wallet);
  assert.equal(partial.items.length, 1);
  assert.ok(partial.warning);
});

test("Orca combines checkpoints, fixed and dynamic ticks, and rewards without counting principal", async () => {
  const orca = new PublicKey("whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc");
  const poolKey = new PublicKey(USDC);
  const pos = dataFor(216, "aabc8fe47a40f7d0");
  pos.set(poolKey.toBytes(), 8);
  pos.set(wallet.toBytes(), 40);
  pos.writeBigUInt64LE(5n, 72);
  pos.writeInt32LE(-1, 88);
  pos.writeInt32LE(1, 92);
  pos.writeBigUInt64LE(2n, 104); // checkpoint 2 in Q64.64
  pos.writeBigUInt64LE(1n, 112);
  pos.writeBigUInt64LE(20n, 160);
  const pool = dataFor(653, "3f95d10ce1806309");
  pool.writeUInt16LE(1, 41);
  pool.set(poolKey.toBytes(), 101);
  pool.set(new PublicKey(WSOL_MINT).toBytes(), 181);
  pool.set(poolKey.toBytes(), 269);
  pool.writeBigUInt64LE(10n, 173);
  pool.writeBigUInt64LE(2n, 389);
  const low = dataFor(9988, "4561bdbe6e0742bb");
  low.writeInt32LE(-88, 8);
  low.set(poolKey.toBytes(), 9956);
  low[12 + 87 * 113] = 1;
  low.writeBigUInt64LE(1n, 12 + 87 * 113 + 41);
  const high = dataFor(260, "11d8f68ee1c7da38");
  high.set(poolKey.toBytes(), 12);
  high[61] = 1;
  high.writeBigUInt64LE(3n, 61 + 41);
  const clock = Buffer.alloc(40);
  let missing = false;
  const connection = rpc({
    getMultipleAccountsInfo: async (keys: PublicKey[]) => {
      if (keys[0]?.equals(SYSVAR_CLOCK_PUBKEY)) return [
        { data: clock }, info(pos, orca), info(pool, orca), info(low, orca), missing ? null : info(high, orca),
      ];
      return [info(keys[0]?.equals(poolKey) ? pool : pos, orca)];
    },
  });
  const results = await orcaBalances(connection, [FEE_WALLET]);
  assert.equal(results.fees.items[0]?.amount, "0.000021 USDC");
  assert.equal(results.lp.items[0]?.amount, "0.00003 USDC");
  assert.equal(results.lp.warning, undefined);
  missing = true;
  const partial = await orcaBalances(connection, [FEE_WALLET]);
  assert.ok(partial.fees.warning);
  assert.equal(partial.fees.items[0]?.amount, "0.000001 USDC");
  assert.equal(growthOwed(0n, 0n, 0n, (1n << 128n) - (1n << 64n), 1n), 1n);
});

test("manual-only hSOL and cNFT selections have a dashboard action even with no Ready or Burn tab rows", async (t) => {
  const { scanWallet, computeTotals } = await import("../lib/scan");
  const { defaultSelection, hasTableActions } = await import("../lib/discover/selection");
  const { splitCleanup } = await import("../lib/cleanup");
  const { makeBatches, buildInstructions } = await import("../lib/close");
  const { TokenInstruction } = await import("@solana/spl-token");
  t.mock.method(globalThis, "fetch", async () => Response.json([]));
  const owner = Keypair.generate().publicKey;
  const mint = "he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A";
  const connection = rpc({
    getParsedTokenAccountsByOwner: async (_owner: PublicKey, { programId }: { programId: PublicKey }) => ({
      value: programId.toBase58() !== TOKEN_PROGRAM_ID ? [] : [0, 1].map(amount => ({
        pubkey: Keypair.generate().publicKey, account: { lamports: 750000, data: { parsed: { info: {
          owner: owner.toBase58(), mint, state: "initialized", tokenAmount: { amount: String(amount), decimals: 9, uiAmount: amount / 1e9 },
        } } } },
      })),
    }),
    getMultipleParsedAccounts: async () => ({ value: [{ data: { parsed: { info: { decimals: 9, supply: "1000000000" } } } }] }),
    getMultipleAccountsInfo: async () => [null, null, null, null],
  });
  const { accounts } = await scanWallet(connection, owner, undefined, "scan");
  const empty = accounts.find(a => a.amountRaw === "0")!;
  const funded = accounts.find(a => a.amountRaw === "1")!;
  assert.equal(defaultSelection(accounts, []).size, 0);
  assert.equal(hasTableActions([funded], []), false);
  assert.equal(hasTableActions([empty], []), true);
  assert.equal(empty.status, "protected");
  assert.equal(empty.burn, false);
  const { closes } = splitCleanup([empty]);
  const totals = computeTotals(closes, new Set([empty.address]));
  assert.equal(totals.closable, 1);
  assert.equal(totals.burns, 0);
  const tokenOps = buildInstructions(owner, makeBatches(closes)[0]!, 100000, 0)
    .filter(ix => ix.programId.toBase58() === TOKEN_PROGRAM_ID);
  assert.deepEqual(tokenOps.map(ix => ix.data[0]), [TokenInstruction.CloseAccount]);
  assert.equal(hasTableActions([{ ...empty, kind: "cnft", burn: true, amountRaw: "1", lamports: 0 }], []), true);
});

test("a failed source leaves the other results intact and rent excludes frozen accounts", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json([]));
  const token = (state: string) => ({
    pubkey: wallet, account: { lamports: 2_039_280, data: { parsed: { info: {
      owner: FEE_WALLET, mint: USDC, state, tokenAmount: { amount: "0", decimals: 6, uiAmount: 0 },
    } } } },
  });
  let reads = 0;
  const connection = rpc({
    getParsedTokenAccountsByOwner: async () => ({ value: reads++ ? [] : [token("frozen"), token("initialized")] }),
    getMultipleParsedAccounts: async () => ({ value: [{ data: { parsed: { info: { decimals: 6, supply: "2000000" } } } }] }),
    getMultipleAccountsInfo: async () => [null, null, null],
    getProgramAccounts: async (key: PublicKey) => { if (key.equals(StakeProgram.programId)) throw new Error("Disabled"); return []; },
  });
  const results: Results = {};
  await scanRewards(connection, wallet, (id, value) => { results[id] = value; });
  assert.equal(reads, 2);
  assert.equal(Object.keys(results).length, 14);
  assert.equal(results.stake?.unavailable, true);
  assert.equal(Object.values(results).filter((r) => r.unavailable).length, 1);
  assert.equal(results.rent?.items[0]?.amount, "0.00203928 SOL");
});

test("cashback builders use Pump IDL accounts and pay only the connected wallet", async () => {
  const { pumpClaim } = await import("../lib/discover/claims");
  const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
  for (const swap of [false, true]) {
    const id = swap ? PUMP_AMM_PROGRAM_ID : PUMP_PROGRAM_ID;
    const data = dataFor(106, "56ff700e66359afa");
    data.set(wallet.toBytes(), 8);
    const mint = new PublicKey(swap ? WSOL_MINT : USDC);
    const vault = Buffer.alloc(165);
    vault.set(mint.toBytes());
    vault.set(accumulatorAddress(wallet, id).toBytes(), 32);
    vault.writeBigUInt64LE(500_000n, 64);
    vault[108] = 1;
    const connection = rpc({
      getMultipleAccountsInfo: async () => [info(data, new PublicKey(id)), info(vault, new PublicKey(TOKEN_PROGRAM_ID)), null],
      getMinimumBalanceForRentExemption: async () => 900_000,
      getAccountInfo: async () => info(Buffer.alloc(82), new PublicKey(TOKEN_PROGRAM_ID)),
    });
    const { items } = await pumpBalances(connection, wallet, swap);
    for (const item of items) {
      const action = await pumpClaim(connection, wallet, swap, item);
      const instruction = action.instructions.at(-1)!;
      assert.equal(instruction.programId.toBase58(), id);
      assert.ok(instruction.keys[0]!.pubkey.equals(wallet));
      assert.ok(instruction.keys[1]!.pubkey.equals(accumulatorAddress(wallet, id)));
      assert.equal(instruction.data.toString("hex"), item.mint && !swap ? "7af3cc415e741d37" : "253a237ebe35e4c5");
      if (item.mint) assert.ok(instruction.keys[swap ? 5 : 6]!.pubkey.equals(getAssociatedTokenAddressSync(mint, wallet)));
      else assert.equal(action.minimumGain, 100_000n);
      await assert.rejects(pumpClaim(connection, wallet, swap, { ...item, amount: "123 SOL" }));
    }
  }
});

test("stake withdrawal returns principal only to the withdrawer and rechecks authority", async () => {
  const { withdrawStake } = await import("../lib/discover/claims");
  const data = Buffer.alloc(200);
  data.writeUInt32LE(1);
  data.set(wallet.toBytes(), 44);
  const account = info(data, StakeProgram.programId);
  const pubkey = new PublicKey(USDC);
  const connection = rpc({
    getProgramAccounts: async () => [{ pubkey, account }],
    getMultipleAccountsInfo: async () => [{ data: Buffer.alloc(40) }, null],
    getAccountInfo: async () => account,
  });
  const balance = (await stakeBalances(connection, wallet)).items[0]!;
  const action = await withdrawStake(connection, wallet, balance);
  const instruction = action.instructions.at(-1)!;
  assert.ok(instruction.programId.equals(StakeProgram.programId));
  assert.ok(instruction.keys[0]?.pubkey.equals(pubkey) && instruction.keys[1]?.pubkey.equals(wallet));
  assert.equal(action.minimumGain, 1_000_000n);
  const { rewardJobs } = await import("../lib/discover/review");
  const withdrawal = await rewardJobs(connection, wallet, "stake", [balance])[0]!.build();
  assert.equal(withdrawal.rewardFees, undefined);
  assert.equal(withdrawal.minimumGain, 1_000_000n);
  data.fill(0, 44, 76);
  await assert.rejects(action.recheck());
});

test("Sweep excludes unpriced and protected assets and rejects routes requesting the user's signer", async () => {
  const { eligible } = await import("../lib/cleanup");
  const { validateRoute } = await import("../lib/discover/sweep");
  const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
  const { Keypair } = await import("@solana/web3.js");
  const trader = Keypair.generate().publicKey;
  const mint = new PublicKey(USDC);
  const output = new PublicKey(WSOL_MINT);
  const program = new PublicKey(TOKEN_PROGRAM_ID);
  const userToken = getAssociatedTokenAddressSync(mint, wallet);
  const a = { address: userToken.toBase58(), mint: USDC, decimals: 6, amountRaw: "1000000", kind: "token",
    valueUsd: 1, programId: TOKEN_PROGRAM_ID, closable: true, swapCandidate: true } as import("../lib/scan").ScannedAccount;
  assert.ok(eligible(a));
  for (const change of [{ frozen: true }, { valueUsd: null }, { valueUsd: 0.049 },
    { swapCandidate: false }, { harvest: true }, { mint: WSOL_MINT }]) assert.equal(eligible({ ...a, ...change }), false);
  const jup = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
  const keys = [trader, getAssociatedTokenAddressSync(mint, trader), getAssociatedTokenAddressSync(output, trader),
    mint, output, program, program, jup, PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], jup)[0], jup];
  const data = dataFor(38, "bb64facc31c4af14");
  data.writeBigUInt64LE(1_000_000n, 8);
  data.writeBigUInt64LE(100_000n, 16);
  data.writeUInt16LE(50, 24);
  const route = {
    inputMint: USDC, outputMint: WSOL_MINT, inAmount: a.amountRaw, outAmount: "100000", otherAmountThreshold: "99500",
    swapMode: "ExactIn", slippageBps: 50, priceImpactPct: "0", addressesByLookupTableAddress: {},
    swapInstruction: { programId: jup.toBase58(), data: data.toString("base64"),
      accounts: keys.map((k, i) => ({ pubkey: k.toBase58(), isSigner: i === 0, isWritable: i === 1 || i === 2 })) },
  };
  const validate = () => validateRoute(route, a, wallet, trader, true);
  assert.equal(validate().minimum, 99500n);
  route.swapInstruction.accounts.push({ pubkey: FEE_WALLET, isSigner: true, isWritable: true });
  assert.throws(validate);
  route.swapInstruction.accounts.pop();
  route.swapInstruction.accounts[2]!.pubkey = userToken.toBase58();
  assert.throws(validate);
  route.swapInstruction.accounts[2]!.pubkey = keys[2]!.toBase58();
  data.writeUInt16LE(100, 26);
  route.swapInstruction.data = data.toString("base64");
  assert.throws(validate);
  route.swapInstruction.accounts.push({ pubkey: getAssociatedTokenAddressSync(output, wallet).toBase58(), isSigner: false, isWritable: true });
  assert.throws(() => validateRoute(route, a, wallet, trader, false)); // stale 1% quote
  data.writeUInt16LE(300, 26);
  route.swapInstruction.data = data.toString("base64");
  assert.throws(validate); // never collect in both paths
  assert.equal(validateRoute(route, a, wallet, trader, false).minimum, 99500n);
});

test("failed simulation, stale wallets and altered signed messages cannot broadcast", async () => {
  const { approve, simulate } = await import("../lib/discover/transaction");
  const { SystemProgram, VersionedTransaction } = await import("@solana/web3.js");
  let broadcasts = 0, prompts = 0, failed = true;
  const connection = rpc({
    getLatestBlockhash: async () => ({ blockhash: USDC, lastValidBlockHeight: 1 }),
    getMultipleAccountsInfo: async () => [{ lamports: 100000 }],
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async () => ({ value: { err: failed, accounts: [{ lamports: 96000 }] } }),
    sendRawTransaction: async () => { broadcasts++; throw new Error("unexpected send"); },
  });
  const action = { title: "Test", details: [], recheck: async () => {}, minimumGain: 1000n,
    instructions: [SystemProgram.transfer({ fromPubkey: wallet, toPubkey: new PublicKey(USDC), lamports: 1 })] };
  await assert.rejects(simulate(connection, wallet, action));
  failed = false;
  await assert.rejects(simulate(connection, wallet, { ...action, requirePositiveNet: true }), /network fee/);
  const preview = await simulate(connection, wallet, action);
  const signer = { publicKey: wallet, signTransaction: async <T extends InstanceType<typeof VersionedTransaction>>(tx: T) => {
    prompts++;
    tx.message.recentBlockhash = FEE_WALLET;
    tx.signatures[0]![0] = 1;
    return tx;
  } };
  const phases: string[] = [];
  const onPhase = (phase: string) => phases.push(phase);
  await assert.rejects(approve(connection, signer, preview, () => false, () => {}, onPhase));
  assert.equal(prompts, 0);
  assert.deepEqual(phases, []);
  await assert.rejects(approve(connection, signer, preview, () => true, () => {}, onPhase));
  assert.equal(prompts, 1);
  assert.deepEqual(phases, ["signing"]);
  assert.equal(broadcasts, 0);
});

test("Whirlpool collections pay canonical wallet accounts and stop if the position NFT moves", async () => {
  const { harvest } = await import("../lib/discover/claims");
  const { ORCA } = await import("../lib/discover/orca");
  const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
  const positionKey = PublicKey.findProgramAddressSync([Buffer.from("position"), wallet.toBuffer()], ORCA)[0];
  const proofKey = getAssociatedTokenAddressSync(wallet, wallet);
  const pool = dataFor(653, "3f95d10ce1806309");
  const pos = dataFor(216, "aabc8fe47a40f7d0");
  const proof = Buffer.alloc(165);
  const mint = new PublicKey(USDC);
  const wrapped = new PublicKey(WSOL_MINT);
  const spl = new PublicKey(TOKEN_PROGRAM_ID);
  proof.set(wallet.toBytes(), 0);
  proof.set(wallet.toBytes(), 32);
  proof.writeBigUInt64LE(1n, 64);
  proof[108] = 1;
  pos.set(ORCA.toBytes(), 8);
  pos.set(wallet.toBytes(), 40);
  pos.writeBigUInt64LE(10n, 72);
  pos.writeInt32LE(-1, 88);
  pos.writeInt32LE(2, 92);
  pool.writeUInt16LE(1, 41);
  pool.set(mint.toBytes(), 101);
  pool.set(wrapped.toBytes(), 181);
  pool.set(mint.toBytes(), 397);
  const connection = rpc({
    getMultipleAccountsInfo: async () => [info(pos, ORCA), info(proof, spl)],
    getAccountInfo: async (k: PublicKey) => k.equals(ORCA) ? info(pool, ORCA) : info(Buffer.alloc(82), spl),
  });
  const item = { label: "Orca", account: positionKey.toBase58(), mint: USDC, amount: "1 USDC" };
  const feeAction = await harvest(connection, wallet, item, proofKey);
  assert.equal(feeAction.instructions[1]?.data.toString("hex"), "9ae6fa0decd14bdf");
  const fees = feeAction.instructions.at(-1)!;
  assert.equal(fees.data.toString("hex"), "cf755fbfe5b4e20f00");
  assert.ok(fees.keys[6]!.pubkey.equals(getAssociatedTokenAddressSync(mint, wallet)));
  assert.ok(fees.keys[8]!.pubkey.equals(getAssociatedTokenAddressSync(wrapped, wallet)));
  const reward = await harvest(connection, wallet, { ...item, rewardIndex: 1 }, proofKey);
  assert.equal(reward.instructions.at(-1)?.data.toString("hex"), "b16b25b4a01331d10100");
  assert.ok(reward.instructions.at(-1)?.keys[4]?.pubkey.equals(getAssociatedTokenAddressSync(mint, wallet)));
  proof.writeBigUInt64LE(0n, 64);
  await assert.rejects(reward.recheck());
});

test("Scan rent uses only verified empty accounts and never constructs a burn", async () => {
  const { rewardJobs } = await import("../lib/discover/review");
  const { computeTotals } = await import("../lib/scan");
  const token = { address: USDC, mint: WSOL_MINT, amountRaw: "0", uiAmount: 0, lamports: 2_039_280, programId: TOKEN_PROGRAM_ID,
    status: "empty", closable: true, burn: false, kind: "token", program: "spl" } as import("../lib/scan").ScannedAccount;
  const accounts = [token, { ...token, amountRaw: "1", burn: true, status: "dust" as const }];
  const scan = { accounts, totals: computeTotals(accounts), owner: FEE_WALLET, solPriceUsd: null, scannedAt: 1 };
  let balance = "0";
  const connection = rpc({
    getMultipleParsedAccounts: async () => ({ value: [{
      data: { parsed: { info: { owner: FEE_WALLET, mint: WSOL_MINT, tokenAmount: { amount: balance, uiAmount: Number(balance) } } } },
    }] }),
    getBalance: async () => 10000000,
    getMinimumBalanceForRentExemption: async () => 890880,
    getLatestBlockhash: async () => ({ blockhash: USDC }),
    getRecentPrioritizationFees: async () => [],
    simulateTransaction: async () => ({ value: { err: null, accounts: [null], unitsConsumed: 8000 } }),
  });
  const jobs = rewardJobs(connection, wallet, "rent", [{ label: "Rent", amount: "0.00203928 SOL" }], scan);
  const action = await jobs[0]!.build();
  const closes = action.instructions.filter((ix) => ix.programId.toBase58() === TOKEN_PROGRAM_ID);
  assert.equal(closes.length, 1);
  assert.equal(closes[0]?.data[0], 9);
  assert.ok(closes[0]?.keys[1]?.pubkey.equals(wallet));
  balance = "1";
  await assert.rejects(action.recheck());
});

test("Burn routes selected balances from eight cents into swaps and skips unsupported balances", async () => {
  const { splitCleanup } = await import("../lib/cleanup");
  const { buildInstructions, makeBatches } = await import("../lib/close");
  const { computeTotals } = await import("../lib/scan");
  // Even a stale account with the burn bit set must be rejected by the builder.
  const boundary = { kind: "token", mint: USDC, address: USDC, closable: true, burn: true,
    amountRaw: "80000", decimals: 6, uiAmount: 0.08, priceUsd: 1, valueUsd: 0.08,
    programId: TOKEN_PROGRAM_ID, status: "dust", lamports: 2039280, swapCandidate: true,
  } as import("../lib/scan").ScannedAccount;
  const small = { ...boundary, valueUsd: 0.049, amountRaw: "49000" };
  const large = { ...boundary, valueUsd: 51, amountRaw: "51000000", status: "protected" as const };
  const empty = { ...boundary, amountRaw: "0", burn: false, status: "empty" as const, valueUsd: 0 };
  const blocked = [{ ...boundary, swapCandidate: false }, { ...boundary, frozen: true }, { ...boundary, harvest: true }];
  const five = { ...boundary, address: "five", valueUsd: 0.05, amountRaw: "50000" };
  const seven = { ...boundary, address: "seven", valueUsd: 0.079, amountRaw: "79000" };
  assert.deepEqual(splitCleanup([boundary]), {swaps: [boundary], closes: [], skipped: []});
  assert.deepEqual(splitCleanup([five, empty, small]), {swaps: [], closes: [empty, small], skipped: [five]});
  assert.deepEqual(splitCleanup([seven, ...blocked]), {swaps: [], closes: [], skipped: [...blocked, seven]});
  assert.deepEqual(splitCleanup([five, seven]), {swaps: [five, seven], closes: [], skipped: []});
  assert.deepEqual(splitCleanup([five, boundary]), {swaps: [five, boundary], closes: [], skipped: []});
  assert.deepEqual(splitCleanup([empty, small, boundary, large, ...blocked]), {
    swaps: [boundary, large], closes: [empty, small], skipped: blocked,
  });
  assert.equal(computeTotals([boundary], new Set([USDC])).burns, 0);
  for (const token of [five, seven, boundary, large, ...blocked]) {
    assert.throws(() => buildInstructions(wallet, makeBatches([token])[0]!, 100000, 0), /cannot be burned/);
  }
});

test("Scan groups rewards by mint without mixing in rent or inactive stake", async () => {
  const { rewardTotals, incompleteRewards } = await import("../lib/discover/totals");
  const usd = { label: "Cashback", mint: USDC, amount: "1 USDC", decimals: 6, raw: 1000000n };
  const principal = { items: [{ label: "Deposit", amount: "1 SOL", lamports: 1000000000n }] };
  const results = {
    pump: { items: [{ label: "Cashback", amount: "0.01 SOL", lamports: 10000000n }, usd] },
    swap: { items: [] },
    fees: { items: [{ ...usd, amount: "0.000001 USDC", raw: 1n }] },
    lp: { items: [] }, stake: principal, rent: principal,
    kamino: { items: [] }, raydium: { items: [] }, farm: { items: [] }, damm: { items: [] }, dlmm: { items: [] },
    pumpCreator: { items: [] }, swapCreator: { items: [] }, launchLab: { items: [] },
  };
  const amounts = ["0.01 SOL", "1.000001 USDC"];
  assert.deepEqual(rewardTotals(results), { amounts, partial: false });
  assert.deepEqual(rewardTotals({ ...results, lp: { items: [], unavailable: true } }), { amounts, partial: true });
  assert.deepEqual(incompleteRewards({ ...results, lp: { items: [], unavailable: true },
    swap: { items: [], warning: "Check again" }, farm: undefined }), ["swap", "lp", "farm"]);
});

test("Pump rent excludes an account holding cashback even with zero accrued counters", async () => {
  const { fetchPumpRewards } = await import("../lib/pump");
  const data = dataFor(106, "56ff700e66359afa");
  data.set(wallet.toBytes(), 8);
  const reserve = 1350000;
  let balance = reserve + 1;
  const connection = rpc({
    getMultipleAccountsInfo: async () => [info(data, new PublicKey(PUMP_PROGRAM_ID), balance), null, null, null],
    getMinimumBalanceForRentExemption: async () => reserve,
  });
  assert.match((await fetchPumpRewards(connection, wallet))[0]!.reasons.join(" "), /Unclaimed cashback/);
  balance = reserve;
  assert.deepEqual((await fetchPumpRewards(connection, wallet))[0]!.reasons, []);
});

test("Pump rent appears once, separate from earnings, and only when safe to close", async () => {
  const { rentResult } = await import("../lib/discover");
  const { rewardRows, defaultSelection } = await import("../lib/discover/selection");
  const pump = { kind: "pump", status: "empty", closable: true, amountRaw: "0", burn: false,
    programId: PUMP_PROGRAM_ID, address: accumulatorAddress(wallet, PUMP_PROGRAM_ID).toBase58(),
    pump: { label: "pump.fun", programId: PUMP_PROGRAM_ID }, lamports: 680000, reasons: [] as string[] } as import("../lib/scan").ScannedAccount;
  const rent = rentResult([pump]);
  assert.equal(rent.items[0]?.amount, "0.00068 SOL");
  assert.deepEqual(rewardRows({ rent }), []);
  assert.deepEqual([...defaultSelection([pump], [])], [pump.address]);
  assert.equal(rentResult([{ ...pump, reasons: ["Pending cashback"] }]).items.length, 0);
});

test("Combined review groups multi-token claims, excludes stake and burns, and reserves payout accounts", async () => {
  const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
  const { defaultSelection, protectDestinations, rewardRows, rewardUsd } = await import("../lib/discover/selection");
  const { selectedJobs } = await import("../lib/discover/review");
  const { computeTotals } = await import("../lib/scan");
  const token = { address: getAssociatedTokenAddressSync(new PublicKey(USDC), wallet).toBase58(), mint: USDC, amountRaw: "0",
    lamports: 2039280, programId: TOKEN_PROGRAM_ID, status: "empty", closable: true, burn: false, reasons: [] as string[], kind: "token" } as import("../lib/scan").ScannedAccount;
  const other = { ...token, address: WSOL_MINT };
  const dust = { ...token, status: "dust" as const, amountRaw: "1", address: USDC, burn: true };
  const accounts = [token, other, dust];
  const usd = { label: "Raydium", amount: "1 USDC", account: USDC, mint: USDC, raw: 1000000n, decimals: 6, harvestId: "position" };
  const wrapped = { ...usd, amount: "0.1 wSOL", raw: 100000000n, mint: WSOL_MINT, decimals: 9 };
  const rows = rewardRows({ raydium: { items: [usd, wrapped] }, dlmm: { items: [{ ...usd, label: "Meteora" }] },
    stake: { items: [{ label: "Stake", amount: "5 SOL" }] }, farm: { unavailable: true, items: [usd] } });
  assert.deepEqual(rows.map((r) => r.items.length), [2, 1]);
  const selection = defaultSelection(accounts, rows);
  assert.ok(rows.every((r) => selection.has(r.id)));
  assert.ok(!selection.has(dust.address));
  const safe = protectDestinations(wallet, accounts, rows);
  assert.equal(safe[0]?.closable, false);
  assert.equal(safe[1]?.closable, true);
  assert.equal(computeTotals(safe, selection).reclaimableLamports, other.lamports);
  assert.equal(rewardUsd([usd, wrapped], new Map([[USDC, 1], [WSOL_MINT, 50]])), 6);
  assert.equal(rewardUsd([usd, wrapped], new Map([[USDC, 1]])), null);
  const scan = { owner: FEE_WALLET, accounts, scannedAt: 10, solPriceUsd: null, totals: computeTotals(accounts) };
  assert.deepEqual(selectedJobs(rpc({}), wallet, scan, rows, accounts).map((j) => j.label), ["Raydium", "Meteora", "Reclaim rent"]);
  assert.deepEqual(selectedJobs(rpc({}), wallet, scan, rows.slice(0, 1), [token]).map((j) => j.label), ["Raydium"]);
  assert.throws(() => selectedJobs(rpc({}), PublicKey.default, scan, rows, accounts));
});

test("stranded SOL uses the actual allocation, groups rent reads and flags incomplete data", async () => {
  const reads: number[] = [];
  const connection = rpc({ getMinimumBalanceForRentExemption: async (size: number) => {
    reads.push(size);
    if (size === 200) throw new Error("RPC unavailable");
    return size === 201 ? 0 : size * 10;
  } });
  const result = await findExcess(connection, [165, 165, 182, 200, 201, 202].map((space, index) => ({
    kind: "Token account", address: String(index), space, balance: 2000, inRent: index === 1,
  })));
  assert.equal(reads.length, 5);
  assert.equal(result.partial, true);
  assert.deepEqual(result.items.map((i) => i.excess), [350, 350, 180]);
  assert.deepEqual(excessTotals(result), { total: 880n, included: 350n, additionalNet: 512n });
});

test("standalone recovery charges 3.5% of excess rounded down per account", () => {
  assert.deepEqual(recoveryQuote(28), { fee: 0n, net: 28n });
  assert.deepEqual(recoveryQuote(29), { fee: 1n, net: 28n });
  assert.deepEqual(recoveryQuote(1_284_805), { fee: 44_968n, net: 1_239_837n });
  assert.deepEqual(recoveryQuote(1_000_000_000), { fee: 35_000_000n, net: 965_000_000n });
});

test("SPL and Token-2022 recover only to the token owner and recheck the live source", async () => {
  const owner = Keypair.generate().publicKey;
  const source = Keypair.generate().publicKey;
  const other = Keypair.generate().publicKey;
  for (const id of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const program = new PublicKey(id);
    const token = Buffer.alloc(id === TOKEN_PROGRAM_ID ? 165 : 182);
    if (token.length > 165) token[165] = 2;
    token.set(new PublicKey(USDC).toBytes());
    token.set(owner.toBytes(), 32);
    token.writeBigUInt64LE(5n, 64);
    token[108] = 1;
    token[129] = 1;
    token.set(other.toBytes(), 133);
    const account = info(token, program);
    const connection = rpc({
      getAccountInfo: async (key: PublicKey) => key.equals(source) ? account : null,
      getMinimumBalanceForRentExemption: async (size: number) => { assert.equal(size, token.length); return 900000; },
    });
    const item = await inspectAddress(connection, source);
    assert.ok(item && directAuthority(item));
    assert.equal(item.excess, 100000);
    await assert.rejects(buildRecovery(connection, other, item));
    const action = await buildRecovery(connection, owner, item);
    assert.equal(action.kind, "stranded");
    assert.equal(action.minimumGain, 96500n);
    const scanned = { kind: "Token account" as const, address: item.address, balance: item.balance,
      excess: item.excess, space: token.length, inRent: false };
    const fromTable = await buildRecovery(connection, owner, scanned);
    assert.deepEqual(fromTable.instructions, action.instructions);
    const referred = await buildRecovery(connection, owner, scanned, partner);
    assert.equal(referred.minimumGain, action.minimumGain);
    assert.equal(referred.referralCode, partner.code);
    assert.deepEqual(referred.instructions.slice(1).map(ix => SystemInstruction.decodeTransfer(ix).lamports), [2625n, 875n]);
    await assert.rejects(buildRecovery(connection, owner, { ...scanned, excess: scanned.excess + 1 }));
    assert.equal(action.instructions.length, 2);
    const transfer = SystemInstruction.decodeTransfer(action.instructions[1]!);
    assert.equal(transfer.lamports, 3500n);
    assert.ok(transfer.fromPubkey.equals(owner));
    assert.equal(transfer.toPubkey.toBase58(), FEE_WALLET);
    assert.ok(action.feeDetails?.some(([name, value]) => name.includes("3.5%") && value === "0.0000035 SOL"));
    assert.ok(!action.details.some(([name]) => name.includes("3.5%")));
    const ix = action.instructions[0]!;
    assert.equal(ix.programId.toBase58(), id);
    assert.deepEqual([...ix.data], [38]);
    assert.deepEqual(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
      [[source.toBase58(), false, true], [owner.toBase58(), false, true], [owner.toBase58(), true, false]]);
    account.lamports--;
    await assert.rejects(action.recheck());
    account.lamports++;
    token.set(other.toBytes(), 32);
    await assert.rejects(action.recheck());
    token.set(owner.toBytes(), 32);
    token.set(new PublicKey(WSOL_MINT).toBytes());
    token[109] = 1;
    assert.equal((await inspectAddress(connection, source))?.excess, 0);
    await assert.rejects(action.recheck());
    account.owner = PublicKey.default;
    assert.equal(await inspectAddress(connection, source), null);
    await assert.rejects(action.recheck());
  }
});

test("recovery verifies net proceeds and stops if excess changes during wallet approval", async () => {
  const { approve, simulate } = await import("../lib/discover/transaction");
  const owner = Keypair.generate();
  const source = Keypair.generate().publicKey;
  const data = Buffer.alloc(82);
  data[0] = 1;
  data.set(owner.publicKey.toBytes(), 4);
  data[45] = 1;
  const account = info(data, new PublicKey(TOKEN_PROGRAM_ID));
  let change = 91_500, sends = 0;
  const connection = rpc({
    getAccountInfo: async (key: PublicKey) => key.equals(source) ? account : null,
    getMinimumBalanceForRentExemption: async () => 900_000,
    getLatestBlockhash: async () => ({ blockhash: USDC, lastValidBlockHeight: 1 }),
    getMultipleAccountsInfo: async () => [{ lamports: 100_000 }],
    getFeeForMessage: async () => ({ value: 5_000 }),
    simulateTransaction: async () => ({ value: { err: null, accounts: [{ lamports: 100_000 + change }] } }),
    sendRawTransaction: async () => { sends++; throw new Error("unexpected send"); },
  });
  const item = await inspectAddress(connection, source);
  assert.ok(item);
  const action = await buildRecovery(connection, owner.publicKey, item);
  const preview = await simulate(connection, owner.publicKey, action);
  assert.equal(preview.change, 100_000 - 3_500 - 5_000);
  change--;
  await assert.rejects(simulate(connection, owner.publicKey, action), /below the reviewed minimum/);
  change++;
  await assert.rejects(approve(connection, {
    publicKey: owner.publicKey,
    signTransaction: async (tx) => {
      tx.sign([owner]);
      account.lamports--;
      return tx;
    },
  }, preview, () => true, () => {}), /account changed/);
  assert.equal(sends, 0);
});

test("mint authority, revoked authority and multisig thresholds are distinguished", async () => {
  const mint = Keypair.generate().publicKey;
  const owner = Keypair.generate().publicKey;
  const program = new PublicKey(TOKEN_PROGRAM_ID);
  const data = Buffer.alloc(82);
  data[0] = 1;
  data.set(owner.toBytes(), 4);
  data.writeBigUInt64LE(18446744073709551615n, 36);
  data[44] = 6;
  data[45] = 1;
  const group = Buffer.alloc(355);
  group.set([2, 2, 1]);
  group.set(wallet.toBytes(), 3);
  group.set(mint.toBytes(), 35);
  let multi = false;
  const connection = rpc({
    getAccountInfo: async (key: PublicKey) => key.equals(mint) ? info(data, program) : multi ? info(group, program) : null,
    getMinimumBalanceForRentExemption: async () => 500000,
  });
  const item = await inspectAddress(connection, mint);
  assert.ok(item && directAuthority(item));
  assert.equal(item.supply, "18446744073709551615");
  const action = await buildRecovery(connection, owner, item);
  assert.equal(action.minimumGain, 482500n);
  assert.equal(SystemInstruction.decodeTransfer(action.instructions[1]!).lamports, 17500n);
  data[0] = 0;
  const revoked = await inspectAddress(connection, mint);
  assert.ok(revoked && !directAuthority(revoked));
  await assert.rejects(action.recheck());
  data[0] = 1;
  multi = true;
  for (const key of [mint, owner]) {
    const entry = await inspectAddress(connection, key);
    assert.ok(entry && !directAuthority(entry));
    assert.equal(entry.multisig?.required, 2);
    assert.deepEqual(entry.multisig?.signers, [wallet.toBase58(), mint.toBase58()]);
  }
  await assert.rejects(action.recheck());
});

test("Scan estimate adds redeemable value once and only prices known amounts", async () => {
  const { scanEstimate } = await import("../lib/discover/scanEstimate");
  const { computeTotals } = await import("../lib/scan");
  const accounts = [{ address: "empty", mint: WSOL_MINT, kind: "token", programId: TOKEN_PROGRAM_ID,
    lamports: 40_820_400, status: "empty", closable: true }] as import("../lib/scan").ScannedAccount[];
  const scan = { owner: FEE_WALLET, accounts, totals: computeTotals(accounts), scannedAt: 1, solPriceUsd: 60,
    stranded: { partial: false, items: ["empty", "held"].map((address, i) => ({
      kind: "Token account" as const, address, balance: 50000000, space: 165, inRent: !i, excess: i ? 42683590 : 25718025,
    })) } };
  const usd = { label: "Fees", mint: USDC, amount: "35.450495 USDC", raw: 35450495n, decimals: 6 };
  const unpriced = { ...usd, mint: FEE_WALLET };
  const rewards = {
    rent: { items: [{ label: "Empty", lamports: 40820400n, amount: "0.0408204 SOL" }] },
    fees: { items: [usd, unpriced] }, farm: { unavailable: true, items: [usd] },
    pump: { items: [{ label: "Cashback", lamports: 1000000n, amount: "0.001 SOL" }] },
    stake: { items: [{ label: "Stake", lamports: 10000000n, amount: "0.01 SOL" }] },
  };
  const estimate = await scanEstimate(scan, rewards, async () => new Map([[USDC, 1]]));
  const standaloneNet = 42683590 - 1493925;
  const expected = (scan.totals.netLamports + standaloneNet + 965000 + 10000000) / 1e9 + 34.209728 / 60;
  assert.equal(estimate.solValue, expected);
  assert.ok(Math.abs(estimate.usdValue! - expected * 60) < 1e-10);
  assert.equal(estimate.partial, true);
  assert.equal(estimate.excluded.length, 1);
  const offline = await scanEstimate({ ...scan, solPriceUsd: null }, rewards, async () => { throw new Error("offline"); });
  assert.equal(offline.usdValue, null);
  assert.equal(offline.excluded.length, 2);
  assert.equal(offline.solValue, (scan.totals.netLamports + standaloneNet + 10965000) / 1e9);
});

test("Scan keeps reward destinations open and counts their excess, even without a SOL price", async () => {
  const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
  const { scanEstimate } = await import("../lib/discover/scanEstimate");
  const { computeTotals } = await import("../lib/scan");
  const address = getAssociatedTokenAddressSync(new PublicKey(USDC), wallet).toBase58();
  const accounts = [{ address, kind: "token", mint: USDC, programId: TOKEN_PROGRAM_ID,
    status: "empty", closable: true, lamports: 2000000 }] as import("../lib/scan").ScannedAccount[];
  const scan = { owner: FEE_WALLET, accounts, totals: computeTotals(accounts), scannedAt: 1, solPriceUsd: null,
    stranded: { partial: false, items: [{ kind: "Token account" as const, address, balance: 2000000, space: 165, inRent: true, excess: 500000 }] } };
  const rewards = {
    swap: { items: [{ label: "Cashback", amount: "0.1 wSOL", mint: WSOL_MINT, decimals: 9, raw: 100000000n }] },
    fees: { items: [{ label: "Fees", amount: "1 USDC", mint: USDC, decimals: 6, raw: 1000000n }] },
  };
  const estimate = await scanEstimate(scan, rewards, async () => new Map());
  assert.equal(estimate.summary.totals.netLamports, 0);
  assert.equal(estimate.stranded?.items[0]?.inRent, false);
  assert.equal(estimate.solValue, 0.0969825);
  assert.deepEqual(estimate.excluded, ["0.965 USDC"]);
  assert.equal(estimate.tokenEquivalent, true);
});

test("one slider review includes native cashback, six empty accounts and two explicit burns", async () => {
  const { selectedJobs } = await import("../lib/discover/review");
  const { prepareReview } = await import("../lib/discover/prepareReview");
  const { computeTotals } = await import("../lib/scan");
  const { rewardRows } = await import("../lib/discover/selection");
  const owner = Keypair.generate().publicKey;
  const accounts: import("../lib/scan").ScannedAccount[] = Array.from({ length: 8 }, (_, i) => ({
    address: Keypair.generate().publicKey.toBase58(), mint: Keypair.generate().publicKey.toBase58(),
    programId: TOKEN_PROGRAM_ID, kind: "token", status: i < 6 ? "empty" : "protected",
    lamports: 2000000, decimals: 6, uiAmount: i < 6 ? 0 : 1, amountRaw: i < 6 ? "0" : "1000000",
    valueUsd: null, priceUsd: null, closable: true, burn: i >= 6, reasons: [],
    program: "spl", frozen: false, closeAuthority: null, symbol: "", name: "", logo: null, harvest: false,
  }));
  const scan = { owner: owner.toBase58(), accounts, totals: computeTotals(accounts), solPriceUsd: null, scannedAt: 1 };
  const data = dataFor(106, "56ff700e66359afa");
  data.set(owner.toBytes(), 8);
  let changed = false;
  const connection = rpc({
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys[0]!.equals(owner) ? [{lamports: 10000000}]
      : [info(data, new PublicKey(PUMP_PROGRAM_ID), 1663825), null, null],
    getMultipleParsedAccounts: async (keys: PublicKey[]) => ({ value: keys.map((key) => {
      const a = accounts.find((a) => key.toBase58() === a.address)!;
      return { data: { parsed: { info: { owner: scan.owner, mint: a.mint,
        tokenAmount: { amount: changed && a.burn ? "2000000" : a.amountRaw, uiAmount: a.uiAmount } } } } };
    }) }),
    getMinimumBalanceForRentExemption: async () => 1000000,
    getBalance: async () => 10000000,
    getRecentPrioritizationFees: async () => [],
    getLatestBlockhash: async () => ({ blockhash: USDC }),
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async (_tx: unknown, options: { replaceRecentBlockhash?: boolean }) =>
      ({ value: { err: null, unitsConsumed: 80000, accounts: options.replaceRecentBlockhash ?
        accounts.map(() => null) : [{lamports: 10000000 + 16080592 - 5000}] } }),
  });
  const rows = rewardRows({ pump: await pumpBalances(connection, owner, false) });
  const jobs = selectedJobs(connection, owner, scan, rows, accounts, true);
  assert.equal(jobs.reduce((n,j) => n + (j.accounts?.length ?? 1), 0), 9);
  const fetchBefore = global.fetch;
  global.fetch = async () => new Response("{}", { status: 200 });
  try {
    const { steps } = await prepareReview(connection, owner, jobs);
    assert.equal(steps.length, 1);
    const { action, change } = steps[0]!.preview;
    assert.equal(action.minimumGain, 16080592n);
    assert.equal(change, 16080592 - 5000);
    assert.equal(action.rewardFees?.[0]?.lamports, 23233n);
    assert.equal(SystemInstruction.decodeTransfer(action.instructions[3]!).lamports, 23233n);
    const subset = (program: string, code: number) => action.instructions.filter((i) => i.programId.toBase58() === program && i.data[0] === code);
    assert.equal(subset(PUMP_PROGRAM_ID, 0x25).length, 1);
    assert.equal(subset(TOKEN_PROGRAM_ID, 9).length, 8);
    assert.equal(subset(TOKEN_PROGRAM_ID, 15).length, 2);
    changed = true;
    await assert.rejects(action.recheck(), /Balance changed/);
    await assert.rejects(prepareReview(connection, owner, jobs), /Balance changed/);
  } finally {
    global.fetch = fetchBefore;
  }
});

test("a missing G route leaves seven Token-2022 burns in review without touching G or counting its rent", async (t) => {
  const { splitCleanup } = await import("../lib/cleanup");
  const { computeTotals } = await import("../lib/scan");
  const { selectedJobs } = await import("../lib/discover/review");
  const { swapJobs } = await import("../lib/discover/sweep");
  const { prepareReview, reviewChange } = await import("../lib/discover/prepareReview");
  const owner = Keypair.generate().publicKey;
  const program = new PublicKey(TOKEN_2022_PROGRAM_ID);
  const accounts: import("../lib/scan").ScannedAccount[] = [
    "G", "TURBOFRO", "FRIES", "BetOnBlak", "FOMOCAT", "ONLYDEGEN", "EVIL", "INUX",
  ].map((symbol, i) => ({
    address: Keypair.generate().publicKey.toBase58(), mint: Keypair.generate().publicKey.toBase58(),
    programId: TOKEN_2022_PROGRAM_ID, kind: "token", status: i ? "dust" : "protected",
    lamports: 770000, decimals: 6, uiAmount: i ? 0.01 : 304494.02, amountRaw: i ? "10000" : "304494020000",
    valueUsd: i ? 0.001 : 0.25, priceUsd: i ? 0.1 : 0.25 / 304494.02, closable: true,
    burn: !!i, swapCandidate: true, reasons: [], program: "token2022", frozen: false,
    closeAuthority: null, symbol, name: "", logo: null, harvest: false,
  }));
  const g = accounts[0]!;
  const scan = { owner: owner.toBase58(), accounts, totals: computeTotals(accounts), solPriceUsd: 60, scannedAt: 1 };
  const { swaps, closes } = splitCleanup(accounts);
  assert.deepEqual(swaps, [g]);
  assert.equal(closes.length, 7);
  const token = Buffer.alloc(165), mint = Buffer.alloc(82);
  token.set(new PublicKey(g.mint).toBytes());
  token.set(owner.toBytes(), 32);
  token.writeBigUInt64LE(BigInt(g.amountRaw), 64);
  token[108] = 1;
  mint[44] = g.decimals;
  mint[45] = 1;
  const netRent = computeTotals(closes, new Set(closes.map(a => a.address))).netLamports;
  const connection = rpc({
    getMultipleAccountsInfo: async (keys: PublicKey[]) => keys[0]!.equals(owner) ? [{ lamports: 10000000 }]
      : [info(token, program, g.lamports), info(mint, program), null],
    getMultipleParsedAccounts: async (keys: PublicKey[]) => ({ value: keys.map((key) => {
      const a = closes.find(a => key.toBase58() === a.address)!;
      return { data: { parsed: { info: { owner: scan.owner, mint: a.mint,
        tokenAmount: { amount: a.amountRaw, uiAmount: a.uiAmount } } } } };
    }) }),
    getMinimumBalanceForRentExemption: async () => 1000000,
    getBalance: async () => 10000000,
    getRecentPrioritizationFees: async () => [],
    getLatestBlockhash: async () => ({ blockhash: USDC }),
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async (tx: import("@solana/web3.js").VersionedTransaction, options: { replaceRecentBlockhash?: boolean }) => {
      const batch = closes.filter(a => tx.message.staticAccountKeys.some(k => k.toBase58() === a.address));
      const rent = computeTotals(batch, new Set(batch.map(a => a.address))).netLamports;
      return { value: { err: null, unitsConsumed: 80000, accounts: options.replaceRecentBlockhash ?
        batch.map(() => null) : [{ lamports: 10000000 + rent - 5000 }] } };
    },
  });
  const quotes: URLSearchParams[] = [];
  let status = 400;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.includes("/price/")) return Response.json(Object.fromEntries(closes.map(a => [a.mint, { usdPrice: a.priceUsd }])));
    quotes.push(new URL(url).searchParams);
    return Response.json({ error: "No routes found" }, { status });
  });
  const swapsOnly = swapJobs(connection, owner, swaps, 60);
  const jobs = [...selectedJobs(connection, owner, scan, [], closes, true), ...swapsOnly];
  const { steps, skipped } = await prepareReview(connection, owner, jobs);
  assert.equal(quotes.length, 2);
  assert.equal(quotes[0]!.get("maxBytes"), "850");
  assert.equal(quotes[1]!.has("maxBytes"), false);
  for (const quote of quotes) {
    assert.equal(quote.get("amount"), g.amountRaw);
    assert.equal(quote.get("inputMint"), g.mint);
    assert.equal(quote.get("slippageBps"), "50");
  }
  assert.deepEqual(skipped.map(s => s.account), [g]);
  assert.match(skipped[0]!.reason, /no route/);
  assert.equal(reviewChange(steps), BigInt(netRent - 5000 * steps.length));
  const ixs = steps.flatMap(step => step.preview.action.instructions);
  assert.equal(ixs.filter(ix => ix.programId.equals(program) && ix.data[0] === 15).length, 7);
  assert.equal(ixs.filter(ix => ix.programId.equals(program) && ix.data[0] === 9).length, 7);
  assert.ok(ixs.every(ix => ix.keys.every(k => ![g.address, g.mint].includes(k.pubkey.toBase58()))));
  status = 429;
  const retry = await prepareReview(connection, owner, swapsOnly);
  assert.equal(quotes.length, 3);
  assert.deepEqual(retry.steps, []);
  assert.match(retry.skipped[0]!.reason, /busy/);
  status = 200;
  // A malformed success is not a quote outage. Never sign around a bad route.
  await assert.rejects(prepareReview(connection, owner, jobs), /unsupported route/);
});

test("an unavailable swap cannot qualify another small swap, and retry rebuilds the original selection", async () => {
  const { prepareReview } = await import("../lib/discover/prepareReview");
  const { SwapUnavailable } = await import("../lib/discover/sweep");
  const { SystemProgram } = await import("@solana/web3.js");
  let unavailable = true;
  const jobs = ["A", "B"].map(label => ({
    label, swap: { address: label, valueUsd: 0.06 } as import("../lib/scan").ScannedAccount,
    build: async () => {
      if (label === "A" && unavailable) throw new SwapUnavailable("No route.");
      return { title: label, details: [], recheck: async () => {}, expires: Date.now() + 90000,
        instructions: [SystemProgram.transfer({ fromPubkey: wallet, toPubkey: new PublicKey(USDC), lamports: 1 })] };
    },
  }));
  const first = await prepareReview(rpc({}), wallet, jobs);
  assert.deepEqual(first.steps, []);
  assert.match(first.skipped[1]!.reason, /another available swap/);
  const connection = rpc({
    getLatestBlockhash: async () => ({ blockhash: USDC }),
    getMultipleAccountsInfo: async () => [{lamports: 100000}],
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async () => ({ value: { err: null, accounts: [{lamports: 110000}] } }),
  });
  jobs[1]!.swap.valueUsd = 0.08;
  const partial = await prepareReview(connection, wallet, jobs);
  assert.deepEqual(partial.steps.map(s => s.preview.action.title), ["B"]);
  unavailable = false;
  const retry = await prepareReview(connection, wallet, jobs);
  assert.deepEqual(retry.steps.map(s => s.preview.action.title), ["A", "B"]);
  assert.deepEqual(retry.skipped, []);
});

test("independent approvals share one review and a failed job blocks the whole preview", async () => {
  const { prepareReview } = await import("../lib/discover/prepareReview");
  const { SystemProgram } = await import("@solana/web3.js");
  const connection = rpc({
    getLatestBlockhash: async () => ({ blockhash: USDC }),
    getMultipleAccountsInfo: async () => [{lamports: 100000}],
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async () => ({ value: { err: null, accounts: [{lamports: 110000}] } }),
  });
  const jobs = ["Reward", "Rent"].map((label) => ({ label, build: async () => ({
    title: label, details: [], recheck: async () => {},
    instructions: [SystemProgram.transfer({fromPubkey: wallet, toPubkey: new PublicKey(USDC), lamports: 1})],
  }) }));
  const { steps } = await prepareReview(connection, wallet, jobs);
  assert.deepEqual(steps.map((s) => s.preview.action.title), ["Reward", "Rent"]);
  await assert.rejects(prepareReview(connection, wallet, [...jobs, {
    label: "Changed", build: async () => { throw new Error("balance changed"); },
  }]), /balance changed/);
});

test("eight independent previews use one blockhash and two workers without reordering approvals", async () => {
  const { prepareReview } = await import("../lib/discover/prepareReview");
  const { SystemProgram } = await import("@solana/web3.js");
  let hashes = 0, running = 0, peak = 0, calls = 0;
  const connection = rpc({
    getLatestBlockhash: async () => { hashes++; return { blockhash: USDC }; },
    getMultipleAccountsInfo: async () => [{ lamports: 100000 }],
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async () => {
      const i = calls++;
      peak = Math.max(peak, ++running);
      if (i === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      running--;
      return { value: { err: null, accounts: [{ lamports: 110000 + i }] } };
    },
  });
  const jobs = Array.from({ length: 8 }, (_, i) => ({
    label: String(i),
    build: async () => {
      if (i === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      return {
        title: String(i), details: [], recheck: async () => {},
        instructions: [SystemProgram.transfer({ fromPubkey: wallet, toPubkey: new PublicKey(USDC), lamports: 1 })],
      };
    },
  }));
  const progress: number[] = [];
  const { steps } = await prepareReview(connection, wallet, jobs, () => true, (n) => progress.push(n));
  assert.equal(hashes, 1);
  assert.equal(peak, 2);
  assert.equal(calls, 8);
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(steps.map((s) => s.preview.action.title), jobs.map((j) => j.label));
  assert.deepEqual(steps.map((s) => s.preview.change), jobs.map((_, i) => 10000 + i));

  calls = 0;
  progress.length = 0;
  await assert.rejects(prepareReview(connection, wallet, jobs, () => !progress.length, (n) => progress.push(n)));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.deepEqual(progress, [1]);
});

test("Pump cashback releases only its own reserve, once, with the matching claim", async () => {
  const { fetchPumpRewards, recheckPumpRewards } = await import("../lib/pump");
  const { defaultSelection, protectDestinations, rewardRows } = await import("../lib/discover/selection");
  const { selectedJobs, rewardJobs } = await import("../lib/discover/review");
  const { computeTotals } = await import("../lib/scan");
  const { buildInstructions, makeBatches } = await import("../lib/close");
  const owner = Keypair.generate().publicKey;
  const data = dataFor(137, "56ff700e66359afa");
  data.set(owner.toBytes(), 8);
  const reserve = 682375;
  const balance = 1346200;
  let stable: ReturnType<typeof info> | null = null;
  const connection = rpc({
    getMultipleAccountsInfo: async () => [info(data, new PublicKey(PUMP_PROGRAM_ID), balance), null, null, stable],
    getMinimumBalanceForRentExemption: async () => reserve,
  });
  const [source] = await fetchPumpRewards(connection, owner);
  assert.equal(source!.info.cashbackLamports, 663825);
  const account = { kind: "pump", status: "protected", closable: false, amountRaw: "0", burn: false,
    programId: PUMP_PROGRAM_ID, address: source!.address, pump: source!.info, lamports: reserve,
    reasons: source!.reasons } as import("../lib/scan").ScannedAccount;
  const rows = rewardRows({pump: await pumpBalances(connection, owner, false)});
  const accounts = protectDestinations(owner, [account], rows);
  assert.deepEqual([...defaultSelection([account], rows)], [account.address, rows[0]!.id]);
  assert.equal(computeTotals(accounts).reclaimableLamports, reserve);
  assert.equal(computeTotals(protectDestinations(owner, accounts, [])).closable, 0);
  assert.equal(defaultSelection([account], []).size, 0);
  const scan = { owner: owner.toBase58(), accounts, totals: computeTotals(accounts), scannedAt: 1, solPriceUsd: null };
  assert.equal(rewardJobs(connection, owner, "rent", rows[0]!.items, scan).length, 0);
  const jobs = selectedJobs(connection, owner, scan, rows, accounts, true);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.includesCashback, true);
  assert.equal(selectedJobs(connection, owner, scan, rows, [], true)[0]!.nativeCashback, true);
  const separate = await rewardJobs(connection, owner, "pump", rows[0]!.items, scan)[0]!.build();
  assert.equal(separate.minimumGain, 640592n);
  const payment = SystemInstruction.decodeTransfer(separate.instructions.at(-1)!);
  assert.equal(payment.lamports, 23233n);
  const referred = await rewardJobs(connection, owner, "pump", rows[0]!.items, scan)[0]!.build(partner);
  assert.equal(referred.minimumGain, separate.minimumGain);
  assert.equal(referred.referralCode, partner.code);
  assert.deepEqual(referred.instructions.slice(-2).map(ix => SystemInstruction.decodeTransfer(ix).lamports), [17425n, 5808n]);
  const [withRef] = makeBatches(accounts, owner, partner);
  const totalFee = BigInt(withRef!.feeLamports) + 23233n;
  const transfers = buildInstructions(owner, withRef!, 100000, 0).slice(-2).map(ix => SystemInstruction.decodeTransfer(ix));
  assert.equal(transfers[0]!.lamports + transfers[1]!.lamports, totalFee);
  assert.equal(transfers[1]!.lamports, totalFee / 4n);
  assert.equal(transfers[1]!.toPubkey.toBase58(), partner.wallet);
  assert.equal(withRef!.referralLamports, Number(totalFee / 4n));
  assert.equal(payment.toPubkey.toBase58(), FEE_WALLET);
  assert.throws(() => selectedJobs(connection, owner, scan, [], accounts, true));
  const [batch] = makeBatches(accounts, owner);
  assert.equal(batch!.feeLamports, Math.floor(reserve * 0.035));
  const paired = buildInstructions(owner, batch!, 100000, 0);
  assert.equal(SystemInstruction.decodeTransfer(paired.at(-1)!).lamports, BigInt(batch!.feeLamports) + 23233n);
  const ixs = paired.filter(i => i.programId.toBase58() === PUMP_PROGRAM_ID);
  assert.deepEqual(ixs.map(i => i.data[0]), [0x25, 249]);
  assert.ok(ixs.every(i => i.keys[1]?.pubkey.toBase58() === account.address));
  assert.equal((await recheckPumpRewards(connection, owner, accounts)).size, 0);
  for (const offset of [40, 41, 57, 90]) {
    data[offset] = 1;
    assert.equal((await recheckPumpRewards(connection, owner, accounts)).size, 1);
    data[offset] = 0;
  }
  stable = info(Buffer.alloc(165), new PublicKey(TOKEN_PROGRAM_ID));
  stable.data[64] = 1;
  assert.equal((await recheckPumpRewards(connection, owner, accounts)).size, 1);
});

test("nine closes with burns and cashback split without dropping budget or separating cashback from close", async () => {
  const { buildInstructions, makeBatches, txByteBudget } = await import("../lib/close");
  const { TransactionMessage, VersionedTransaction } = await import("@solana/web3.js");
  const owner = Keypair.generate().publicKey;
  const accounts = Array.from({ length: 7 }, (_, i) => ({
    kind: "token", address: Keypair.generate().publicKey.toBase58(), mint: Keypair.generate().publicKey.toBase58(),
    programId: i < 3 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID, burn: i >= 5, amountRaw: i >= 5 ? "123" : "0",
    closable: true, lamports: 2039280, decimals: 6,
  } as import("../lib/scan").ScannedAccount));
  for (const id of [PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID]) {
    accounts.push({kind: "pump", programId: id, address: accumulatorAddress(owner, id).toBase58(),
      pump: {programId: id, label: "Pump", cashbackLamports: id === PUMP_PROGRAM_ID ? 663825 : undefined},
      lamports: 682375, closable: true} as import("../lib/scan").ScannedAccount);
  }
  const batches = makeBatches(accounts, owner);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches.flatMap(b => b.accounts), accounts);
  for (const batch of batches) {
    const instructions = buildInstructions(owner, batch, 200000, 500);
    assert.deepEqual(instructions.slice(0, 2).map(ix => ix.data[0]), [2, 3]);
    if (batch.accounts.some(a => a.pump?.cashbackLamports)) {
      assert.deepEqual(instructions.filter(ix => ix.programId.toBase58() === PUMP_PROGRAM_ID).map(ix => ix.data[0]), [0x25, 249]);
    }
    const message = new TransactionMessage({payerKey: owner, recentBlockhash: USDC, instructions}).compileToV0Message();
    assert.ok(new VersionedTransaction(message).serialize().length <= txByteBudget(batch.accounts));
  }
  assert.equal(makeBatches(accounts, owner, undefined, 49).length, 2);
});

test("wallet progress follows recheck, approval, submission and confirmation in order", async () => {
  const payer = Keypair.generate();
  const { approve } = await import("../lib/discover/transaction");
  const { ComputeBudgetProgram, VersionedTransaction } = await import("@solana/web3.js");
  const events: string[] = [];
  const connection = rpc({
    getLatestBlockhash: async () => ({ blockhash: USDC, lastValidBlockHeight: 1 }),
    getMultipleAccountsInfo: async () => [{ lamports: 100000 }],
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async () => ({ value: { err: null, accounts: [{ lamports: 101000 }] } }),
    sendRawTransaction: async () => { events.push("submitted"); return "mock"; },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed" }] }),
  });
  const action = {
    title: "Test", details: [], instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 10000 })],
    recheck: async () => { events.push("recheck"); },
  };
  const signer = { publicKey: payer.publicKey, signTransaction: async <T extends InstanceType<typeof VersionedTransaction>>(tx: T) => {
    events.push("wallet");
    tx.sign([payer]);
    return tx;
  } };
  const signature = await approve(connection, signer, { action, change: 1000, fee: 5000 }, () => true,
    () => events.push("waiting"), (phase) => events.push(phase));
  assert.equal(signature, "mock");
  assert.deepEqual(events, ["recheck", "signing", "wallet", "sending", "submitted", "waiting"]);
});

test("progress and review share one net estimate across separate approvals", async () => {
  const { reviewChange } = await import("../lib/discover/prepareReview");
  const action = { title: "Rent and cashback", details: [], instructions: [], recheck: async () => {} };
  const first = {jobs: [], preview: {action, fee: 5000, change: 13340000}};
  const second = {jobs: [], preview: {action, fee: 5000, change: 1988616}};
  assert.equal(reviewChange([first, second]), 15328616n);
  const swap = {jobs: [], preview: {action: {...action, expires: Date.now() + 10000, minimumGain: 12000n}, fee: 5000, change: 10000}};
  assert.equal(reviewChange([first, swap]), 13347000n);
});

test("combined claim counts account closes once and shares the confirmed wallet change", async () => {
  const { claimReceipt, verifyReceipt } = await import("../lib/discover/receipts");
  const accounts = Array.from({ length: 9 }, () => ({} as import("../lib/scan").ScannedAccount));
  const action = { title: "Pump.fun cashback and rent", instructions: [], details: [], recheck: async () => {} };
  const receipt = claimReceipt({
    jobs: [{ label: "Rent", accounts, includesCashback: true, build: async () => action }],
    preview: { action, change: 15_328_616, fee: 5000 },
  }, 0, "sig");
  assert.equal(receipt.accounts, 9);
  assert.equal(receipt.netLamports, 15_328_616);
  assert.equal(receipt.estimated, true);
  assert.ok(!("preview" in receipt) && !("jobs" in receipt));
  const owner = wallet.toBase58();
  const delayed = await verifyReceipt(rpc({ getParsedTransaction: async () => null }), owner, receipt);
  assert.equal(delayed.estimated, true);
  const connection = rpc({ getParsedTransaction: async () => ({
    transaction: { signatures: ["sig"], message: { accountKeys: [{ pubkey: wallet }] } },
    meta: { err: null, preBalances: [100_000_000], postBalances: [115_328_123] },
  }) });
  const verified = await verifyReceipt(connection, owner, delayed);
  assert.equal(verified.netLamports, 15_328_123);
  assert.equal(verified.estimated, false);
});

test("claim receipts reject mismatched or failed transactions and preserve signed SOL changes", async () => {
  const { confirmedChange } = await import("../lib/discover/receipts");
  const tx = {
    transaction: { signatures: ["sig"], message: { accountKeys: [{ pubkey: wallet }] } },
    meta: { err: null, preBalances: [100_000], postBalances: [95_000] },
  } as unknown as import("@solana/web3.js").ParsedTransactionWithMeta;
  assert.equal(confirmedChange(tx, wallet.toBase58(), "sig"), -5000);
  assert.equal(confirmedChange(tx, wallet.toBase58(), "other"), null);
  assert.equal(confirmedChange(tx, PublicKey.default.toBase58(), "sig"), null);
  tx.meta!.err = "AccountInUse";
  assert.equal(confirmedChange(tx, wallet.toBase58(), "sig"), null);
});

test("demo preserves the original claim and sends priced balances only to simulated swaps", async () => {
  const { sampleScan, sampleSteps } = await import("../app/claim-demo/sample");
  const { splitCleanup } = await import("../lib/cleanup");
  const { rewardRows } = await import("../lib/discover/selection");
  const { reviewChange } = await import("../lib/discover/prepareReview");
  const { claimReceipt } = await import("../lib/discover/receipts");
  const { selected, result, rewards } = sampleScan;
  const { swaps, closes, skipped } = splitCleanup(result.accounts);
  const claims = rewardRows(rewards);
  assert.equal(skipped.length, 0);
  assert.equal(swaps.length, 5);
  assert.ok(swaps.every((a) => !a.burn && !selected.has(a.address)));
  const original = sampleSteps(closes.filter((a) => selected.has(a.address)), [], claims.filter((r) => selected.has(r.id)));
  assert.equal(reviewChange(original), 15_305_383n);
  const mixed = sampleSteps(closes, swaps.filter((a) => a.valueUsd === 0.08),
    claims.filter((r) => r.source === "pump" || r.source === "raydium"));
  assert.equal(mixed.length, 3);
  assert.equal(reviewChange(mixed), 22_742_906n);
  const receipts = mixed.map((step, i) => claimReceipt(step, i, ""));
  assert.equal(receipts.reduce((n, r) => n + r.accounts, 0), 10);
  assert.equal(receipts.reduce((n, r) => n + BigInt(r.netLamports), 0n), reviewChange(mixed));
  for (const step of mixed) {
    assert.deepEqual(step.preview.action.instructions, []);
    await assert.rejects(step.preview.action.recheck(), /cannot be submitted/);
    for (const job of step.jobs) await assert.rejects(job.build(), /cannot be submitted/);
  }
});

test("small selected balances share a review with 3% deducted once per swap and one rent refund each", async () => {
  const { sampleScan, sampleSteps } = await import("../app/claim-demo/sample");
  const { splitCleanup, swapFeeFor, estimatedSwapProceeds } = await import("../lib/cleanup");
  const { claimReceipt } = await import("../lib/discover/receipts");
  const { reviewChange } = await import("../lib/discover/prepareReview");
  const { swaps } = splitCleanup(sampleScan.result.accounts.filter(a => a.valueUsd === 0.05 || a.valueUsd === 0.06));
  assert.equal(swaps.length, 2);
  assert.equal(swapFeeFor(1_000_000n), 30_000n);
  assert.equal(estimatedSwapProceeds(swaps, 100), 1_067_000);
  assert.equal(estimatedSwapProceeds(swaps, null), null);
  const steps = sampleSteps([], swaps, []);
  const receipts = steps.map((s, i) => claimReceipt(s, i, ""));
  assert.equal(receipts.reduce((total, r) => total + r.swapRentLamports!, 0), 3_935_812);
  const net = [833333n, 1000000n].reduce((sum, gross) => {
    const minimum = gross * 9950n / 10000n;
    return sum + minimum - minimum * 3n / 100n - 10000n;
  }, 3935812n);
  assert.equal(reviewChange(steps), net);
  assert.ok(steps.every(s => s.preview.action.feeDetails?.some(([label]) => label === "Swap fee · 3%")));
  assert.ok(steps.every(s => !s.preview.action.details.some(([label]) => /^(Swap|Rent) fee/.test(label))));
});

test("rent cannot mask an uneconomic swap", async () => {
  const { simulate } = await import("../lib/discover/transaction");
  const connection = rpc({
    getLatestBlockhash: async () => ({ blockhash: USDC, lastValidBlockHeight: 1 }),
    getMultipleAccountsInfo: async () => [{ lamports: 5000000 }],
    getFeeForMessage: async () => ({ value: 10000 }),
    simulateTransaction: async () => ({ value: { err: null, accounts: [{ lamports: 7000000 }] } }),
  });
  const action = { title: "Swap", details: [], instructions: [], recheck: async () => {},
    swapRentLamports: 1967906, minimumGain: 1977906n };
  await assert.rejects(simulate(connection, wallet, action), /minimum swap proceeds/);
  await simulate(connection, wallet, { ...action, minimumGain: 1977907n });
});

test("Sweep builds exactly one 3% fee and returns all three accounts to the owner", async (t) => {
  const { sweep, SwapUnavailable } = await import("../lib/discover/sweep");
  const { getAssociatedTokenAddressSync } = await import("@solana/spl-token");
  const owner = Keypair.generate().publicKey;
  const input = new PublicKey(USDC), output = new PublicKey(WSOL_MINT);
  const program = new PublicKey(TOKEN_PROGRAM_ID);
  const jup = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
  const account = getAssociatedTokenAddressSync(input, owner);
  const feeAta = getAssociatedTokenAddressSync(output, wallet);
  const a = { address: account.toBase58(), mint: USDC, decimals: 6, amountRaw: "80000", kind: "token",
    valueUsd: 0.08, lamports: 1000000, programId: TOKEN_PROGRAM_ID, closable: true, swapCandidate: true } as import("../lib/scan").ScannedAccount;
  const token = (mint: PublicKey, authority: PublicKey) => {
    const data = Buffer.alloc(165);
    data.set(mint.toBytes());
    data.set(authority.toBytes(), 32);
    data.writeBigUInt64LE(80000n, 64);
    data[108] = 1;
    return info(data, program);
  };
  const mint = Buffer.alloc(82);
  mint[44] = 6;
  mint[45] = 1;
  let platform = false, hasFeeAta = false;
  let fallback = false, oversize = false, needsCompact = false;
  const requests: URLSearchParams[] = [];
  let compactTaker: string | null = null;
  const connection = rpc({
    getMultipleAccountsInfo: async () => [token(input, owner), info(mint, program), hasFeeAta ? token(output, wallet) : null],
    getMinimumBalanceForRentExemption: async () => 1000000,
  });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const params = new URL(url).searchParams;
    requests.push(params);
    assert.equal(params.get("platformFeeBps"), platform ? "300" : null);
    assert.equal(params.get("feeAccount"), platform ? feeAta.toBase58() : null);
    if (fallback && params.has("maxBytes")) {
      compactTaker = params.get("taker");
      return Response.json({ error: "No routes found" }, { status: 400 });
    }
    if (fallback) {
      assert.ok(compactTaker);
      assert.equal(params.get("taker"), compactTaker);
      assert.equal(params.has("maxAccounts"), false);
      compactTaker = null;
    }
    const trader = new PublicKey(params.get("taker")!);
    const keys = [trader, getAssociatedTokenAddressSync(input, trader), getAssociatedTokenAddressSync(output, trader),
      input, output, program, program, jup, PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], jup)[0], jup];
    if (platform) keys.push(feeAta);
    if (oversize || (needsCompact && params.get("maxAccounts") !== "20")) {
      keys.push(...Array.from({ length: 24 }, () => Keypair.generate().publicKey));
    }
    const data = dataFor(38, "bb64facc31c4af14");
    data.writeBigUInt64LE(80000n, 8);
    data.writeBigUInt64LE(1000000n, 16);
    data.writeUInt16LE(50, 24);
    data.writeUInt16LE(platform ? 300 : 0, 26);
    return Response.json({
      inputMint: USDC, outputMint: WSOL_MINT, inAmount: a.amountRaw, outAmount: "1000000", otherAmountThreshold: "995000",
      swapMode: "ExactIn", slippageBps: 50, priceImpactPct: "0", addressesByLookupTableAddress: {},
      swapInstruction: { programId: jup.toBase58(), data: data.toString("base64"),
        accounts: keys.map((k, i) => ({ pubkey: k.toBase58(), isSigner: i === 0, isWritable: [1,2,10].includes(i) })) },
    });
  });
  for (hasFeeAta of [false, true]) {
    platform = false;
    const referred = await sweep(connection, owner, a, 80, partner);
    const payments = referred.instructions.slice(-2).map(ix => SystemInstruction.decodeTransfer(ix));
    assert.equal(referred.referralCode, partner.code);
    assert.equal(referred.minimumGain, 965000n + 995000n - 29850n);
    assert.equal(payments[0]!.lamports + payments[1]!.lamports, 35000n + 29850n);
    assert.equal(payments[1]!.lamports, 64850n / 4n);
    assert.equal(payments[1]!.toPubkey.toBase58(), partner.wallet);
    await referred.recheck();
    platform = hasFeeAta;
    const action = await sweep(connection, owner, a, 80);
    assert.equal(action.swapRentLamports, 965000);
    const fee = SystemInstruction.decodeTransfer(action.instructions.at(-1)!);
    assert.ok(fee.fromPubkey.equals(owner) && fee.toPubkey.equals(wallet));
    assert.equal(fee.lamports, 35000n + (platform ? 0n : 29850n));
    assert.equal(action.minimumGain, 965000n + 995000n - (platform ? 0n : 29850n));
    const closes = action.instructions.filter(ix => ix.programId.equals(program) && ix.data[0] === 9);
    assert.equal(closes.length, 3);
    assert.ok(closes.every(ix => ix.keys[1]!.pubkey.equals(owner)));
    assert.ok(closes.some(ix => ix.keys[0]!.pubkey.equals(account)));
  }
  requests.length = 0;
  needsCompact = true;
  const smaller = await sweep(connection, owner, a, 80);
  assert.equal(smaller.minimumGain, 965000n + 995000n);
  assert.deepEqual(requests.map(p => p.get("maxBytes")), ["850", "760"]);
  assert.ok(requests.every(p => p.get("taker") === smaller.signer!.publicKey.toBase58() && p.get("amount") === a.amountRaw));
  oversize = true;
  requests.length = 0;
  await assert.rejects(sweep(connection, owner, a, 80), /too large/);
  assert.equal(requests.length, 2);
  needsCompact = oversize = false;
  fallback = true;
  const retried = await sweep(connection, owner, a, 80);
  assert.equal(retried.minimumGain, 965000n + 995000n);
  oversize = true;
  await assert.rejects(sweep(connection, owner, a, 80), (e: Error) =>
    e instanceof SwapUnavailable && /too large/.test(e.message));
});

test("balance labels never round up to either swap threshold", async () => {
  const { formatBalanceUsd } = await import("../lib/format");
  assert.equal(formatBalanceUsd(0.04999), "<$0.05");
  assert.equal(formatBalanceUsd(0.05), "$0.05");
  assert.equal(formatBalanceUsd(0.07999), "<$0.08");
  assert.equal(formatBalanceUsd(0.08), "$0.08");
});

test("a combined cashback and rent review resolves one partner and records one SOL payout code", async t => {
  const { ComputeBudgetProgram, SystemProgram } = await import("@solana/web3.js");
  const { nativeCashbackInstruction } = await import("../lib/pump");
  const { applyRewardFees } = await import("../lib/discover/rewardFees");
  const { prepareReview } = await import("../lib/discover/prepareReview");
  const { makeBatches, buildInstructions } = await import("../lib/close");
  const owner = Keypair.generate().publicKey;
  const stored = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: () => JSON.stringify({ code: partner.code, at: Date.now() }),
  } });
  t.after(() => {
    if (stored) Object.defineProperty(globalThis, "localStorage", stored);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const lookup = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ code: partner.code, wallet: partner.wallet, shareBps: partner.shareBps }));
  const connection = rpc({
    getAccountInfo: async () => info(Buffer.alloc(0), SystemProgram.programId),
    getLatestBlockhash: async () => ({ blockhash: USDC }),
    getMultipleAccountsInfo: async () => [{ lamports: 1000000 }],
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async () => ({ value: { err: null, accounts: [{ lamports: 2925000 }] } }),
  });
  const accounts = [{ address: Keypair.generate().publicKey.toBase58(), mint: USDC, kind: "token",
    closable: true, lamports: 1000000, programId: TOKEN_PROGRAM_ID } as import("../lib/scan").ScannedAccount];
  const { steps } = await prepareReview(connection, owner, [
    { label: "Cashback", nativeCashback: true, build: async ref => applyRewardFees(connection, owner, {
      title: "Cashback", details: [["Cashback", "0.001 SOL"]], minimumGain: 1000000n, recheck: async () => {},
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }), nativeCashbackInstruction(owner)],
    }, [{ label: "Cashback", amount: "0.001 SOL", lamports: 1000000n }], ref) },
    { label: "Rent", accounts, build: async ref => ({
      title: "Rent", details: [], minimumGain: 965000n, recheck: async () => {}, referralCode: ref?.code,
      instructions: buildInstructions(owner, makeBatches(accounts, owner, ref)[0]!, 100000, 10000),
    }) },
  ]);
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(steps.length, 1);
  const { action } = steps[0]!.preview;
  assert.equal(action.referralCode, partner.code);
  assert.equal(action.minimumGain, 1930000n);
  const sent = action.instructions.filter(ix => ix.programId.equals(SystemProgram.programId))
    .map(ix => SystemInstruction.decodeTransfer(ix));
  const total = (dest: string) => sent.reduce((sum, t) => sum + (t.toPubkey.toBase58() === dest ? t.lamports : 0n), 0n);
  assert.equal(total(partner.wallet), 17500n);
  assert.equal(total(FEE_WALLET), 52500n);
});
