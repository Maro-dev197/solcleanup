import assert from "node:assert/strict";
import test from "node:test";
import { AddressLookupTableAccount, ComputeBudgetProgram, type Connection, Keypair, type MessageV0, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { executePlan, makeBatches, type Plan, type SigningWallet } from "../lib/close";
import { approveSelection, type Preview } from "../lib/discover/transaction";
import { vaultBalanceGuard } from "../lib/walletClose";
import { creatorBalances, creatorClaim } from "../lib/discover/creators";
import { applyRewardFees } from "../lib/discover/rewardFees";
import { rewardJobs } from "../lib/discover/review";
import { prepareReview } from "../lib/discover/prepareReview";
import { sampleScan } from "../app/claim-demo/sample";
import { claimMethods, claimSigningMethods, lighthouse, matchesReview, networkFeeLimit, reviewedNetworkFees,
  WalletBlockedError, WalletSubmissionUnknownError } from "../lib/walletBatch";
import { CoinbaseWalletAdapter } from "@solana/wallet-adapter-coinbase";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import type { Adapter } from "@solana/wallet-adapter-base";
import { accumulatorAddress, PUMP_PROGRAMS } from "../lib/pump";

// All keys are ephemeral and all RPC methods are local stubs.
function fixture(count = 15) {
  const payer = Keypair.generate();
  const log: string[] = [];
  const confirmed: number[] = [];
  let height = 10;
  let active = true;
  let sent = 0;
  const previews: Preview[] = Array.from({ length: count }, (_, i) => ({
    fee: 5000, change: 1000,
    action: {
      title: "Sample " + i, details: [],
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 10000 + i })],
      recheck: async () => { log.push("check"); },
    },
  }));
  const connection = {
    getLatestBlockhash: async () => ({ blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 100 }),
    getBlockHeight: async () => height,
    isBlockhashValid: async () => ({ context: { slot: 1 }, value: false }),
    getMultipleAccountsInfo: async () => [{ lamports: 100000 }],
    getMultipleParsedAccounts: async (keys: PublicKey[]) => ({ value: keys.map(() => ({
      data: { parsed: { info: { owner: payer.publicKey.toBase58(), tokenAmount: { amount: "0" } } } },
    })) }),
    getFeeForMessage: async () => ({ value: 5000 }),
    simulateTransaction: async (_tx: unknown, options: {sigVerify: boolean}) => {
      assert.equal(options.sigVerify, false);
      log.push("simulate");
      return { value: { err: null, accounts: [{ lamports: 101000 }] } };
    },
    sendRawTransaction: async (raw: Uint8Array, options: { skipPreflight: boolean; preflightCommitment: string }) => {
      assert.equal(options.skipPreflight, false);
      assert.equal(options.preflightCommitment, "confirmed");
      const tx = VersionedTransaction.deserialize(raw);
      assert.ok(tx.signatures.every((sig) => sig.some(Boolean)));
      log.push("send");
      return "mock-" + sent++;
    },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed" }] }),
  } as unknown as Connection;
  const wallet: SigningWallet = {
    publicKey: payer.publicKey,
    signTransaction: async (tx) => { log.push("single"); tx.sign([payer]); return tx; },
    signAllTransactions: async (txs) => {
      log.push("group-" + txs.length);
      for (const tx of txs) tx.sign([payer]);
      return txs;
    },
  };
  const events = {
    current: () => active,
    phase: (phase: string) => { log.push(phase); },
    broadcast: (sig: string) => { log.push(sig); },
    confirmed: (i: number) => { confirmed.push(i); },
  };
  return {
    wallet, connection, previews, log, events, confirmed,
    run: () => approveSelection(connection, wallet, previews, events),
    expire: () => { height = 101; },
    disconnect: () => { active = false; },
  };
}

test("Phantom handles a multi-item claim with one simulation and signature per transaction", async () => {
  const f = fixture(3);
  Object.assign(f.wallet, claimSigningMethods("Phantom", f.wallet));
  await f.run();
  assert.deepEqual(f.confirmed, [0, 1, 2]);
  assert.deepEqual(f.log.filter(x => ["simulate", "single", "send"].includes(x)),
    Array(3).fill(["simulate", "single", "send"]).flat());
  assert.ok(!f.log.some(x => x.startsWith("group-")));
});

test("Phantom block after a confirmed item stops the selection without another request", async () => {
  const f = fixture(3);
  Object.assign(f.wallet, claimSigningMethods("Phantom", f.wallet));
  const sign = f.wallet.signTransaction!;
  let prompts = 0;
  f.wallet.signTransaction = async tx => {
    if (++prompts === 2) throw new Error("Request blocked");
    return sign(tx);
  };
  await assert.rejects(f.run(), WalletBlockedError);
  assert.equal(prompts, 2);
  assert.deepEqual(f.confirmed, [0]);
  assert.equal(f.log.filter(x => x === "send").length, 1);
});

test("a single wallet returning an invalid signature cannot submit", async () => {
  const f = fixture(1);
  f.wallet.signTransaction = async tx => { tx.signatures[0]!.fill(1); return tx; };
  await assert.rejects(f.run(), /signature could not be verified/);
  assert.ok(!f.log.includes("send"));
});

test("reserve wallet space and compute before asking to sign a selection", async () => {
  for (const mode of ["bytes", "units", "failed"]) {
    const f = fixture(2);
    if (mode === "bytes") {
      const ix = f.previews[1]!.action.instructions[0]!;
      f.previews[1]!.action.instructions.push({ ...ix, data: Buffer.alloc(840) });
    } else {
      f.connection.simulateTransaction = (async () => ({ value: {
        err: mode === "failed" ? "InstructionError" : null, unitsConsumed: 9800, accounts: [{lamports: 101000}],
      }})) as unknown as Connection["simulateTransaction"];
    }
    await assert.rejects(f.run(), mode === "bytes" ? /Too large for wallet checks/ :
      mode === "units" ? /Insufficient compute/ : /Simulation failed/);
    assert.ok(!f.log.includes("signing") && !f.log.includes("send"));
  }
});

test("15 reviewed transactions use one wallet request, then confirm in order", async () => {
  const f = fixture();
  await f.run();
  const prompt = f.log.indexOf("group-15");
  assert.equal(f.log.slice(0, prompt).filter((e) => e === "simulate").length, 15);
  assert.equal(f.log.filter((e) => e === "signing").length, 1);
  assert.ok(!f.log.includes("single") && prompt < f.log.indexOf("send"));
  assert.deepEqual(f.confirmed, Array.from({ length: 15 }, (_, i) => i));
});

test("a wallet without batch support keeps individual prompts", async () => {
  const f = fixture(2);
  delete f.wallet.signAllTransactions;
  await f.run();
  assert.equal(f.log.filter((e) => e === "single").length, 2);
  assert.deepEqual(f.confirmed, [0, 1]);
});

test("wallet refusal, invalid response, changed wallet or expiry sends nothing and never retries", async () => {
  for (const mode of ["decline", "block", "short", "reordered", "bad signature", "modified", "disconnect", "expired", "quote"]) {
    const f = fixture(3);
    const sign = f.wallet.signAllTransactions!;
    f.wallet.signAllTransactions = async (txs) => {
      if (mode === "decline") throw new Error("User rejected");
      if (mode === "block") throw new Error("Wallet blocked this request");
      const signed = await sign(txs);
      if (mode === "short") return signed.slice(0, -1);
      if (mode === "reordered") return signed.reverse();
      if (mode === "bad signature") signed[2]!.signatures[0]!.fill(1);
      if (mode === "modified") signed[2]!.message.recentBlockhash = f.wallet.publicKey.toBase58();
      if (mode === "disconnect") f.disconnect();
      if (mode === "expired") f.expire();
      if (mode === "quote") f.previews[2]!.action.expires = Date.now() - 1;
      return signed;
    };
    await assert.rejects(f.run(), mode);
    assert.equal(f.log.filter((e) => e === "signing").length, 1, mode);
    assert.ok(!f.log.includes("send") && !f.log.includes("single"), mode);
  }
});

test("a lower simulated return stops the entire group before signing", async () => {
  const f = fixture(2);
  f.previews[1]!.change++;
  await assert.rejects(f.run(), /cost went up/);
  assert.ok(!f.log.includes("signing") && !f.log.includes("send"));
});

test("expiry after one confirmation preserves the receipt and stops later sends", async () => {
  const f = fixture(3);
  f.events.confirmed = (i) => { f.confirmed.push(i); f.expire(); };
  await assert.rejects(f.run(), /expired/);
  assert.deepEqual(f.confirmed, [0]);
  assert.equal(f.log.filter((e) => e === "send").length, 1);
});

test("Phantom rent-only batches stop on a block or confirmation error and keep earlier receipts", async () => {
  for (const mode of ["blocked", "failed", "success"]) {
    const f = fixture();
    Object.assign(f.wallet, claimSigningMethods("Phantom", f.wallet));
    const ready = sampleScan.result.accounts.slice(0, 2).map((a, i) => ({
      ...makeBatches([a], f.wallet.publicKey)[0]!, index: i, computeUnitLimit: 60000, priorityMicroLamports: 10000,
      simulationError: null, networkFeeLamports: 5000, instructionCount: 4,
    }));
    const sign = f.wallet.signTransaction!;
    let prompts = 0;
    f.wallet.signTransaction = async tx => {
      if (++prompts === 2 && mode === "blocked") throw new Error("Request blocked");
      return sign(tx);
    };
    if (mode === "failed") f.connection.getSignatureStatuses = async () => ({
      context: {slot: 1}, value: [{slot: 1, confirmations: 1, err: "InstructionError", confirmationStatus: "confirmed"}],
    });
    const results = await executePlan(f.connection, f.wallet, { ready } as Plan, () => {});
    assert.equal(prompts, mode === "failed" ? 1 : 2);
    assert.equal(results[0]?.signature, "mock-0");
    assert.deepEqual(results.map(r => r.ok), [mode !== "failed", mode === "success"]);
    assert.equal(f.log.filter(v => v === "send").length, mode === "success" ? 2 : 1);
    assert.ok(!f.log.some(v => v.startsWith("group-")));
  }
});

// The program key appears BETWEEN other read-only keys in confirmed Phantom
// claims. Both the writable and read-only groups can change order.
function phantomLayout(message: MessageV0) {
  const keys = message.staticAccountKeys;
  const writable = keys.slice(1).filter((_, i) => message.isAccountWritable(i + 1)).reverse();
  const readonly = keys.slice(1).filter((_, i) => !message.isAccountWritable(i + 1)).reverse();
  const program = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
  readonly.splice(1, 0, program);
  const next = [keys[0]!, ...writable, ...readonly];
  const index = (i: number) => next.findIndex(k => k.equals(keys[i]!));
  for (const ix of message.compiledInstructions) {
    ix.programIdIndex = index(ix.programIdIndex);
    ix.accountKeyIndexes = ix.accountKeyIndexes.map(index);
  }
  message.header.numReadonlyUnsignedAccounts++;
  message.staticAccountKeys = next;
  const programIdIndex = next.indexOf(program);
  for (const target of [1, 2, 3, 4, 0]) {
    message.compiledInstructions.push({
      programIdIndex, accountKeyIndexes: [index(target)],
      data: Buffer.from(target ? "06040203000001000000000000000000" : "0604030018311a00000000000403000001000000000000000000", "hex"),
    });
  }
}

function standardAdapter(publicKey: PublicKey, features: string[], name = "Example Wallet") {
  const versions = { supportedTransactionVersions: [0] };
  return {
    standard: true, name, publicKey,
    wallet: {
      accounts: [{ address: publicKey.toBase58(), chains: ["solana:mainnet"], features }],
      features: { "solana:signTransaction": versions, "solana:signAndSendTransaction": { ...versions } },
    },
  } as unknown as Adapter;
}

test("routes by connected account and v0 support, preserving Phantom and sign-only methods", () => {
  const { wallet } = fixture();
  const sendTransaction = async () => "mock";
  const methods = { ...wallet, sendTransaction };
  const sign = "solana:signTransaction";
  const send = "solana:signAndSendTransaction";
  const standard = (...features: string[]) => standardAdapter(wallet.publicKey, features);
  const native = claimMethods(standard(send), methods);
  assert.equal(native.sendCreator, undefined);
  assert.equal(claimMethods(standardAdapter(wallet.publicKey, [sign], "Solflare"), methods).sendCreator, undefined);
  assert.equal(native.signTransaction, undefined);
  assert.equal(native.signAllTransactions, undefined);
  assert.equal(native.sendClose, sendTransaction);
  assert.equal(claimMethods(standard(sign), methods).sendClose, undefined);
  assert.equal(claimMethods(standard(sign), methods).signTransaction, wallet.signTransaction);
  assert.equal(claimMethods(standard(), methods).signTransaction, undefined);
  assert.equal(claimMethods(standard(), methods).sendClose, undefined);
  const different = standard(sign, send);
  Object.assign(different, { publicKey: Keypair.generate().publicKey });
  assert.equal(claimMethods(different, methods).sendClose, undefined);
  const legacy = standard(sign, send);
  if ("wallet" in legacy && send in legacy.wallet.features) {
    Object.assign(legacy.wallet.features[send], { supportedTransactionVersions: ["legacy"] });
  }
  assert.equal(claimMethods(legacy, methods).sendClose, undefined);
  assert.equal(claimMethods(legacy, methods).signTransaction, wallet.signTransaction);
  for (const adapter of [new PhantomWalletAdapter(), standardAdapter(wallet.publicKey, [sign, send], "Phantom")]) {
    const result = claimMethods(adapter, methods);
    assert.equal(result.sendClose, undefined);
    assert.equal(result.sendCreator, undefined);
    assert.equal(result.signTransaction, wallet.signTransaction);
    assert.equal(result.signAllTransactions, undefined);
  }
});

test("wallet key reordering alone preserves the selection, but changing instructions or permissions still stops it", () => {
  const payerKey = Keypair.generate().publicKey;
  const instructions = [1, 2].map(lamports => SystemProgram.transfer({
    fromPubkey: payerKey, toPubkey: Keypair.generate().publicKey, lamports,
  }));
  const m = new TransactionMessage({ payerKey, recentBlockhash: PublicKey.default.toBase58(), instructions }).compileToV0Message();
  const original = Buffer.from(m.serialize());
  const tx = new VersionedTransaction(m);
  [m.staticAccountKeys[1], m.staticAccountKeys[2]] = [m.staticAccountKeys[2]!, m.staticAccountKeys[1]!];
  assert.equal(matchesReview(original, tx), false);
  m.compiledInstructions[0]!.accountKeyIndexes[1] = 2;
  m.compiledInstructions[1]!.accountKeyIndexes[1] = 1;
  assert.ok(matchesReview(original, tx));
  m.header.numReadonlyUnsignedAccounts++;
  assert.ok(!matchesReview(original, tx));
  m.header.numReadonlyUnsignedAccounts--;
  m.compiledInstructions[0]!.data[4] = 3;
  assert.ok(!matchesReview(original, tx));
});

test("send-only wallets never broadcast a burn or mixed selection via the rent route", async () => {
  const f = fixture();
  const send = async () => { f.log.push("unexpected"); return "mock"; };
  const methods = claimMethods(standardAdapter(f.wallet.publicKey, ["solana:signAndSendTransaction"]),
    { ...f.wallet, sendTransaction: send });
  const wallet = { publicKey: f.wallet.publicKey, ...methods };
  const ready = [0, 7].map((index, i) => ({
    ...makeBatches([sampleScan.result.accounts[index]!], wallet.publicKey)[0]!, index: i, computeUnitLimit: 60000,
    priorityMicroLamports: 10000, simulationError: null, networkFeeLamports: 5000, instructionCount: 4,
  }));
  await assert.rejects(executePlan(f.connection, wallet, { ready } as Plan, () => {}), /v0 transactions/);
  await assert.rejects(approveSelection(f.connection, wallet, [f.previews[0]!], f.events), /supports signing/);
  assert.ok(!f.log.includes("unexpected"));
});

test("seven-account closes use one request and verify the receipt across supported broadcast adapters", async () => {
  for (const scenario of ["valid", "coinbase", "standard", "send-only", "declined", "blocked", "timeout", "wrong-id", "old",
    "fee", "recipient", "owner", "missing-close", "shortfall", "failed", "simulation"]) {
    const mode = ["coinbase", "standard", "send-only"].includes(scenario) ? "valid" : scenario;
    const f = fixture();
    const owner = f.wallet.publicKey;
    const accounts = sampleScan.result.accounts.slice(0, 7).map(a => a.kind === "pump"
      ? { ...a, address: accumulatorAddress(owner, a.programId).toBase58(), pump: { ...a.pump!, cashbackLamports: undefined } }
      : a);
    const ready = makeBatches(accounts, owner).map(batch => ({
      ...batch, computeUnitLimit: 90000, priorityMicroLamports: 10000,
      simulationError: null, networkFeeLamports: 5900, instructionCount: 10,
    }));
    assert.equal(ready.length, 1);
    const batch = ready[0]!;
    const signature = "3".repeat(87);
    const net = batch.rentLamports - batch.feeLamports - 11000;
    f.connection.getLatestBlockhashAndContext = async () => ({ context: { slot: 20 }, value: await f.connection.getLatestBlockhash() });
    f.connection.getMultipleAccountsInfo = async () => PUMP_PROGRAMS.map((program, i) => {
      const data = Buffer.alloc(128);
      data.set([86, 255, 112, 14, 102, 53, 154, 250]);
      data.set(owner.toBytes(), 8);
      return { data, executable: false, owner: new PublicKey(program.id), lamports: accounts[i + 5]!.lamports };
    });
    f.connection.getMinimumBalanceForRentExemption = async () => accounts[5]!.lamports;
    if (mode === "simulation") f.connection.simulateTransaction = async () => ({
      context: { slot: 20 }, value: { err: "AccountNotFound", logs: [] },
    });
    let landed: VersionedTransaction | undefined;
    let options: unknown;
    const send = async (tx: VersionedTransaction, _connection: Connection, opts: unknown) => {
      f.log.push("native");
      options = opts;
      if (mode === "declined") throw new Error("User rejected");
      if (mode === "blocked") throw new Error("Request blocked");
      if (mode === "timeout") throw new Error("No response");
      const m = tx.message;
      if (m.version !== 0) throw new Error("Expected v0");
      const transfer = m.compiledInstructions.at(-1)!;
      phantomLayout(m);
      // Wallet adjusts priority pricing and includes its own safety checks.
      m.compiledInstructions[1]!.data[1] = 22;
      if (mode === "fee") transfer.data[4] = transfer.data[4]! ^ 1;
      if (mode === "recipient") m.staticAccountKeys[transfer.accountKeyIndexes[1]!] = Keypair.generate().publicKey;
      if (mode === "owner") m.staticAccountKeys[0] = Keypair.generate().publicKey;
      landed = tx;
      return signature;
    };
    const adapter = scenario === "coinbase" ? new CoinbaseWalletAdapter() :
      scenario === "standard" ? standardAdapter(owner, ["solana:signAndSendTransaction", "solana:signTransaction"], "Backpack") :
      scenario === "send-only" ? standardAdapter(owner, ["solana:signAndSendTransaction"]) : new SolflareWalletAdapter();
    Object.assign(f.wallet, claimMethods(adapter, { ...f.wallet, sendTransaction: send }));
    let reads = 0;
    f.connection.getTransaction = (async () => {
      if (++reads === 1 && mode === "valid") return null;
      const message = landed!.message;
      const preBalances = message.staticAccountKeys.map((key, i) => i === 0 ? 1000000 :
        accounts.find(a => a.address === key.toBase58())?.lamports ?? 0);
      const postBalances = preBalances.map((_, i) => i === 0 ? 1000000 + net : 0);
      if (mode === "shortfall") postBalances[0] = 1000000 + net - 1;
      if (mode === "missing-close") postBalances[preBalances.findIndex((v, i) => i > 0 && v > 0)] = 1;
      return {
        slot: mode === "old" ? 19 : 21, transaction: { message, signatures: [mode === "wrong-id" ? "other" : signature] },
        meta: { err: mode === "failed" ? "InstructionError" : null, fee: 11000, preBalances, postBalances },
      };
    }) as Connection["getTransaction"];
    const run = executePlan(f.connection, f.wallet, { ready } as Plan, () => {});
    if (mode === "declined") await assert.rejects(run, /User rejected/);
    else if (mode === "blocked") await assert.rejects(run, WalletBlockedError);
    else if (mode === "simulation") await assert.rejects(run, /simulation/);
    else {
      const [result] = await run;
      assert.equal(result?.ok, mode === "valid", scenario);
      if (result?.ok) {
        assert.equal(result.netLamports, net);
        assert.equal(result.accounts, 7);
        assert.equal(result.signature, signature);
        assert.equal(reads, 2);
      } else if (mode !== "failed") assert.ok(result?.unverified);
    }
    assert.deepEqual(f.log, mode === "simulation" ? [] : ["simulate", "native"]);
    if (mode !== "simulation") assert.deepEqual(options, { skipPreflight: false, preflightCommitment: "confirmed", minContextSlot: 20 });
  }
});

test("a send-only wallet keeps the first confirmed receipt and stops after a later refusal or uncertain response", async () => {
  for (const mode of ["rejected", "unknown"]) {
    const f = fixture();
    const publicKey = f.wallet.publicKey;
    const ready = sampleScan.result.accounts.slice(0, 3).map((a, i) => ({
      ...makeBatches([a], publicKey)[0]!, index: i, computeUnitLimit: 60000, priorityMicroLamports: 10000,
      simulationError: null, networkFeeLamports: 5600, instructionCount: 4,
    }));
    f.connection.getLatestBlockhashAndContext = async () => ({ context: { slot: 20 }, value: await f.connection.getLatestBlockhash() });
    const id = "4".repeat(87);
    let calls = 0;
    const methods = claimMethods(standardAdapter(publicKey, ["solana:signAndSendTransaction"]), {
      sendTransaction: async tx => {
        if (++calls > 1) throw new Error(mode === "rejected" ? "User rejected" : "Timeout");
        const batch = ready[0]!;
        const preBalances = tx.message.staticAccountKeys.map(k => k.toBase58() === batch.accounts[0]!.address ? batch.rentLamports : 0);
        const postBalances = preBalances.map(() => 0);
        postBalances[0] = batch.rentLamports - batch.feeLamports - 5600;
        f.connection.getTransaction = (async () => ({
          slot: 21, transaction: { message: tx.message, signatures: [id] }, meta: { preBalances, postBalances, err: null, fee: 5600 },
        })) as Connection["getTransaction"];
        return id;
      },
    });
    const outcomes = await executePlan(f.connection, { publicKey, ...methods }, { ready } as Plan, () => {});
    assert.equal(calls, 2);
    assert.deepEqual(outcomes.map(o => o.ok), [true, false, false]);
    assert.equal(outcomes[0]?.signature, id);
    assert.equal(!outcomes[1]?.ok && !!outcomes[1]?.unverified, mode === "unknown");
    assert.deepEqual(f.log, ["simulate", "simulate"]);
  }
});

test("four-account Phantom close preserves signed assertions and rejects changed recipients, privileges and instructions", async () => {
  for (const mode of ["valid", "recipient", "privilege", "duplicate", "signer", "amount", "program", "blockhash", "extra"]) {
    const f = fixture();
    Object.assign(f.wallet, claimSigningMethods("Phantom", f.wallet));
    const accounts = sampleScan.result.accounts.slice(0, 4);
    const ready = makeBatches(accounts, f.wallet.publicKey).map(batch => ({
      ...batch, computeUnitLimit: 60000, priorityMicroLamports: 10000, simulationError: null,
      networkFeeLamports: 5000, instructionCount: 7,
    }));
    assert.equal(ready.length, 1);
    const sign = f.wallet.signTransaction!;
    let approved: Uint8Array | undefined;
    f.wallet.signTransaction = async tx => {
      const m = tx.message;
      assert.equal(m.version, 0);
      const transfer = m.compiledInstructions.at(-1)!;
      phantomLayout(m);
      if (mode === "recipient") transfer.accountKeyIndexes[1] = transfer.accountKeyIndexes[1] === 1 ? 2 : 1;
      if (mode === "privilege") m.header.numReadonlyUnsignedAccounts--;
      if (mode === "duplicate") m.staticAccountKeys[2] = m.staticAccountKeys[1]!;
      if (mode === "signer") m.header.numReadonlySignedAccounts++;
      if (mode === "amount") transfer.data[4] = transfer.data[4]! ^ 1;
      if (mode === "program") transfer.programIdIndex = m.compiledInstructions[0]!.programIdIndex;
      if (mode === "blockhash") m.recentBlockhash = f.wallet.publicKey.toBase58();
      if (mode === "extra") m.compiledInstructions.push(transfer);
      const signed = await sign(tx);
      approved = signed.serialize();
      return signed;
    };
    const send = f.connection.sendRawTransaction;
    f.connection.sendRawTransaction = async (raw, options) => {
      assert.deepEqual(raw, approved);
      return send(raw, options);
    };
    const run = executePlan(f.connection, f.wallet, { ready } as Plan, () => {});
    if (mode === "valid") {
      const results = await run;
      assert.equal(results[0]?.ok, true);
      assert.equal(results[0]?.accounts, 4);
      assert.equal(f.log.filter(v => v === "send").length, 1);
    } else {
      await assert.rejects(run, mode === "blockhash" ? /refreshed blockhash/ : /changed selection/, mode);
      assert.ok(!f.log.includes("send"), mode);
    }
    assert.equal(f.log.filter(v => v === "single").length, 1);
  }
});

test("a guarded v0 lookup keeps the same table, index and destination", () => {
  const payerKey = Keypair.generate().publicKey;
  const destination = Keypair.generate().publicKey;
  const table = new AddressLookupTableAccount({
    key: Keypair.generate().publicKey,
    state: {
      deactivationSlot: 0xffffffffffffffffn, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0,
      addresses: [destination, Keypair.generate().publicKey],
    },
  });
  const message = new TransactionMessage({
    payerKey, recentBlockhash: PublicKey.default.toBase58(),
    instructions: [SystemProgram.transfer({ fromPubkey: payerKey, toPubkey: destination, lamports: 10 })],
  }).compileToV0Message([table]);
  const original = Buffer.from(message.serialize());
  const tx = new VersionedTransaction(message);
  message.staticAccountKeys.splice(1, 0, new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"));
  message.header.numReadonlyUnsignedAccounts++;
  const transfer = message.compiledInstructions[0]!;
  transfer.programIdIndex = 2;
  transfer.accountKeyIndexes = [0, 3];
  message.compiledInstructions.push({programIdIndex: 1, accountKeyIndexes: [3], data: Uint8Array.of(6, 4, 0)});
  assert.ok(matchesReview(original, tx));
  transfer.accountKeyIndexes = [0, 2];
  assert.ok(!matchesReview(original, tx));
  transfer.accountKeyIndexes = [0, 3];
  message.addressTableLookups[0]!.writableIndexes[0] = 1;
  assert.ok(!matchesReview(original, tx));
  message.addressTableLookups[0]!.writableIndexes[0] = 0;
  message.addressTableLookups[0]!.accountKey = Keypair.generate().publicKey;
  assert.ok(!matchesReview(original, tx));
});

test("a wallet can recompile a USDC swap with reordered lookups and safety checks only", async () => {
  for (const mode of ["equivalent", "amount", "recipient", "index", "permissions", "duplicate", "low return"]) {
    const f = fixture(1);
    const signer = Keypair.generate();
    const tables = [0, 1].map(() => new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: { deactivationSlot: 0xffffffffffffffffn, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0,
        addresses: Array.from({ length: 5 }, () => Keypair.generate().publicKey) },
    }));
    const data = Buffer.alloc(8);
    data.writeBigUInt64LE(680202n);
    const action = f.previews[0]!.action;
    Object.assign(action, { signer, tables, expires: Date.now() + 30000, swapRentLamports: 100, minimumGain: 6000n });
    action.instructions.push({
      programId: new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"), data,
      keys: [{ pubkey: signer.publicKey, isSigner: true, isWritable: false },
        ...tables.flatMap(t => t.state.addresses.slice(0, 4).map((pubkey, i) =>
          ({ pubkey, isSigner: false, isWritable: i < 2 })))],
    });
    const sign = f.wallet.signTransaction!;
    let approved: Uint8Array | undefined;
    f.wallet.signTransaction = async tx => {
      const review = TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: tables });
      // A guard before the swap changes which account is encountered first in each group.
      review.instructions.unshift(...[1, 3].map(i => vaultBalanceGuard(tables[0]!.state.addresses[i]!, 0n)));
      const m = review.compileToV0Message([...tables].reverse());
      const route = m.compiledInstructions.at(-1)!;
      const lookup = m.addressTableLookups[0]!;
      if (mode === "amount") route.data[0] = 0;
      if (mode === "recipient") route.accountKeyIndexes[1] = route.accountKeyIndexes[2]!;
      if (mode === "index") lookup.writableIndexes[0] = 4;
      if (mode === "permissions") lookup.readonlyIndexes.push(lookup.writableIndexes.pop()!);
      if (mode === "duplicate") lookup.writableIndexes[0] = lookup.writableIndexes[1]!;
      approved = m.serialize();
      tx.message = m;
      return sign(tx);
    };
    const simulate = f.connection.simulateTransaction;
    f.connection.simulateTransaction = (async (tx: VersionedTransaction, opts: { sigVerify: boolean }) => {
      if (approved) {
        assert.deepEqual(tx.message.serialize(), approved);
        assert.ok(tx.signatures.every(s => s.every(b => b === 0)));
        if (mode === "low return") return { value: { err: null, accounts: [{ lamports: 100999 }] } };
      }
      return simulate(tx, opts);
    }) as Connection["simulateTransaction"];
    if (mode === "equivalent") {
      await f.run();
      assert.deepEqual(f.confirmed, [0]);
      assert.equal(f.log.filter(x => x === "simulate").length, 2);
    } else {
      await assert.rejects(f.run(), mode === "low return" ? /below the reviewed minimum/ : /changed selection/, mode);
      assert.ok(!f.log.includes("send"), mode);
    }
  }
});

test("multiple rent-only batches also use a single request on other batch wallets", async () => {
  const f = fixture();
  const ready = sampleScan.result.accounts.slice(0, 2).map((a, i) => ({
    ...makeBatches([a], f.wallet.publicKey)[0]!, index: i, computeUnitLimit: 60000, priorityMicroLamports: 10000,
    simulationError: null, networkFeeLamports: 5000, instructionCount: 4,
  }));
  const results = await executePlan(f.connection, f.wallet, { ready } as Plan, () => {});
  assert.deepEqual(results.map((o) => o.ok), [true, true]);
  assert.equal(f.log.filter((v) => v === "group-2").length, 1);
  assert.ok(!f.log.includes("single"));
});

test("temporary accounts co-sign only after the wallet signs the reviewed batch", async () => {
  const f = fixture(2);
  const temp = Keypair.generate();
  const action = f.previews[1]!.action;
  action.signer = temp;
  action.expires = Date.now() + 30_000;
  action.instructions.push(SystemProgram.transfer({
    fromPubkey: temp.publicKey, toPubkey: f.wallet.publicKey, lamports: 1,
  }));
  const sign = f.wallet.signAllTransactions!;
  let unsigned = false;
  f.wallet.signAllTransactions = async (txs) => {
    unsigned = txs[1]!.signatures[1]!.every((b) => b === 0);
    return sign(txs);
  };
  await f.run();
  assert.equal(unsigned, true);
  assert.deepEqual(f.confirmed, [0, 1]);
});

test("wallet assertions stay signed and intact, other wallet edits stop the full batch", async () => {
  for (const mode of ["assert", "memory", "transfer", "unverified limit", "changed key"]) {
    const f = fixture(2);
    const program = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
    const sign = f.wallet.signAllTransactions!;
    f.wallet.signAllTransactions = async (txs) => {
      const message = txs[1]!.message;
      assert.equal(message.version, 0);
      const programIdIndex = message.staticAccountKeys.length;
      message.staticAccountKeys.push(mode === "transfer" ? SystemProgram.programId : program);
      message.header.numReadonlyUnsignedAccounts++;
      message.compiledInstructions.push({
        programIdIndex, accountKeyIndexes: [0], data: Uint8Array.of(mode === "memory" ? 1 : 5, 0, 0, 0),
      });
      if (mode === "unverified limit") message.compiledInstructions[0]!.data[1] = 99;
      if (mode === "changed key") message.staticAccountKeys[1] = SystemProgram.programId;
      return sign(txs);
    };
    if (mode === "assert") {
      const send = f.connection.sendRawTransaction;
      f.connection.sendRawTransaction = async (raw, opts) => {
        if (f.confirmed.length === 1) {
          const message = VersionedTransaction.deserialize(new Uint8Array(raw)).message;
          assert.deepEqual(message.compiledInstructions.map(ix => ix.data[0]), [2, 3, 5]);
          assert.ok(message.staticAccountKeys.at(-1)?.equals(program));
        }
        return send(raw, opts);
      };
      await f.run();
      assert.deepEqual(f.confirmed, [0, 1]);
    } else {
      await assert.rejects(f.run(), mode === "unverified limit" ? /compute limit/ : /changed selection/);
      assert.ok(!f.log.includes("send"));
    }
  }
});

test("Pump.fun creator claim quotes the budget up front and reviews only a verified wallet fee increase", async () => {
  for (const mode of ["same", "approve", "cancel", "expired", "recipient", "bad quote", "failed simulation"]) {
    const f = fixture(1);
    const owner = f.wallet.publicKey;
    const rpc = f.connection;
    rpc.getMinimumBalanceForRentExemption = async () => 890880;
    rpc.getMultipleAccountsInfo = async keys => keys.map((key, i) => i ? null : {
      executable: false, owner: SystemProgram.programId, data: Buffer.alloc(0),
      lamports: key.equals(owner) ? 1000000 : 890880 + 713461,
    });
    const item = (await creatorBalances(rpc, owner)).pumpCreator.items[0]!;
    const action = await applyRewardFees(rpc, owner, await creatorClaim(rpc, owner, "pumpCreator", item), [item]);
    assert.equal(action.rewardFees![0]!.lamports, 24971n);
    f.previews[0] = { action, change: 683490, fee: 5000 };
    const repriced = (tx: VersionedTransaction) => tx.message.compiledInstructions.some(ix =>
      ix.data.length === 9 && ix.data[0] === 3 && ix.data[1] !== 0);
    rpc.getFeeForMessage = async message => ({ context: { slot: 1 },
      value: mode !== "bad quote" && repriced(new VersionedTransaction(message)) ? 45000 : 5000 });
    rpc.simulateTransaction = (async (tx: VersionedTransaction) => {
      assert.ok(tx.signatures.every(sig => sig.every(byte => byte === 0)));
      const higher = repriced(tx);
      return { value: { err: higher && mode === "failed simulation" ? "failed" : null,
        accounts: [{ lamports: higher ? 1643490 : 1683490 }] } };
    }) as unknown as Connection["simulateTransaction"];
    const sign = f.wallet.signTransaction!;
    let approved: Uint8Array | undefined;
    f.wallet.signTransaction = async tx => {
      const m = tx.message;
      assert.equal(m.version, 0);
      assert.deepEqual(m.compiledInstructions.slice(0, 2).map(ix => ix.data[0]), [2, 3]);
      const price = m.compiledInstructions[1]!;
      if (mode !== "same") price.data = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100000 }).data;
      if (mode === "recipient") m.compiledInstructions.at(-1)!.accountKeyIndexes[1] = 0;
      phantomLayout(m);
      const signed = await sign(tx);
      approved = signed.serialize();
      return signed;
    };
    const send = rpc.sendRawTransaction;
    rpc.sendRawTransaction = async (raw, options) => {
      assert.deepEqual(raw, approved);
      return send(raw, options);
    };
    let reviews = 0;
    f.wallet.confirmNetworkFee = async changes => {
      reviews++;
      assert.deepEqual(changes, [{ index: 0, before: 5000, after: 45000, net: 643490 }]);
      if (mode === "expired") f.expire();
      return mode !== "cancel";
    };
    const success = mode === "same" || mode === "approve";
    if (success) await f.run();
    else await assert.rejects(f.run(), /changed selection|wasn’t approved|expired|verify the wallet/);
    assert.equal(reviews, Number(["approve", "cancel", "expired"].includes(mode)));
    assert.equal(f.log.filter(x => x === "send").length, Number(success), mode);
    assert.equal(f.log.filter(x => x === "single").length, 1);
  }
});

test("Solflare creator SOL uses one guarded wallet send and verifies the actual net before success", async () => {
  for (const mode of ["adapter", "standard", "stale", "simulation", "declined", "blocked", "uncertain",
    "wrong fee", "missing guard", "short debit", "short credit", "failed"]) {
    const f = fixture(1);
    const owner = f.wallet.publicKey;
    const rpc = f.connection;
    const signature = "4".repeat(87);
    let stale = false;
    rpc.getLatestBlockhashAndContext = async () => ({ context: { slot: 10 }, value: await rpc.getLatestBlockhash() });
    rpc.getMinimumBalanceForRentExemption = async () => 890880;
    rpc.getMultipleAccountsInfo = async keys => keys.map((key, i) => i ? null : {
      executable: false, owner: SystemProgram.programId, data: Buffer.alloc(0),
      lamports: key.equals(owner) ? 1000000 : 890880 + (stale ? 0 : 713461),
    });
    let simulated: Uint8Array | undefined;
    rpc.simulateTransaction = (async (tx: VersionedTransaction) => {
      const guarded = tx.message.staticAccountKeys.some(k => k.toBase58() === lighthouse);
      if (guarded) simulated = tx.serialize();
      return { value: { err: guarded && mode === "simulation" ? "failed" : null, accounts: [{ lamports: 1683490 }] } };
    }) as unknown as Connection["simulateTransaction"];
    const items = (await creatorBalances(rpc, owner)).pumpCreator.items;
    const { steps: [step] } = await prepareReview(rpc, owner, rewardJobs(rpc, owner, "pumpCreator", items));
    f.previews[0] = step!.preview;
    stale = mode === "stale";
    let landed: VersionedTransaction | undefined;
    let options: unknown;
    let submitted: Uint8Array | undefined;
    const signAndSendTransaction = async (tx: VersionedTransaction, opts: unknown) => {
      f.log.push("native");
      options = opts;
      submitted = tx.serialize();
      if (mode === "declined") throw new Error("User rejected");
      if (mode === "blocked") throw new Error("Request blocked");
      if (mode === "uncertain") throw new Error("No response");
      const m = tx.message;
      if (m.version !== 0) throw new Error("Expected v0");
      m.recentBlockhash = Keypair.generate().publicKey.toBase58();
      m.compiledInstructions[1]!.data = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100000 }).data;
      if (mode === "wrong fee") m.compiledInstructions.at(-1)!.data[4] = 0;
      if (mode === "missing guard") m.compiledInstructions.splice(2, 1);
      landed = tx;
      return signature;
    };
    const adapter = new SolflareWalletAdapter();
    Object.assign(adapter, { _wallet: { signAndSendTransaction } });
    const standard = standardAdapter(owner, ["solana:signTransaction", "solana:signAndSendTransaction"], "Solflare");
    Object.assign(f.wallet, claimMethods(mode === "standard" ? standard : adapter, {
      ...f.wallet, sendTransaction: adapter.sendTransaction.bind(adapter),
    }));
    rpc.getTransaction = (async () => {
      const message = landed!.message;
      const preBalances = message.staticAccountKeys.map((k, i) => i === 0 ? 1000000 :
        k.toBase58() === items[0]!.account ? 890880 + 713461 : 0);
      const postBalances = preBalances.map((v, i) => i === 0 ? 1643490 - Number(mode === "short credit") :
        v ? 890880 + Number(mode === "short debit") : 0);
      return { slot: 11, transaction: { message, signatures: [signature] },
        meta: { err: mode === "failed" ? "InstructionError" : null, fee: 45000, preBalances, postBalances } };
    }) as Connection["getTransaction"];
    const confirmations: unknown[][] = [];
    const run = approveSelection(rpc, f.wallet, f.previews, { ...f.events, confirmed: (...args) => confirmations.push(args) });
    const ok = mode === "adapter" || mode === "standard";
    if (ok) await run;
    else if (mode === "blocked") await assert.rejects(run, WalletBlockedError);
    else if (mode === "declined") await assert.rejects(run, /User rejected/);
    else if (mode === "stale" || mode === "simulation") await assert.rejects(run, /account changed|Simulation failed/);
    else if (mode === "failed") await assert.rejects(run, /failed on-chain/);
    else await assert.rejects(run, WalletSubmissionUnknownError);
    assert.deepEqual(confirmations, ok ? [[0, signature, undefined, 643490]] : [], mode);
    assert.equal(f.log.some(x => x === "single" || x.startsWith("group-") || x === "send"), false);
    const requested = mode !== "stale" && mode !== "simulation";
    assert.equal(f.log.filter(x => x === "native").length, Number(requested), mode);
    if (!requested) continue;
    assert.deepEqual(options, { skipPreflight: false, preflightCommitment: "confirmed", minContextSlot: 10 });
    assert.deepEqual(submitted, simulated);
    const { instructions } = TransactionMessage.decompile(VersionedTransaction.deserialize(submitted!).message);
    const guard = instructions[2]!;
    assert.equal(guard.programId.toBase58(), lighthouse);
    assert.deepEqual(guard.keys.map(k => k.pubkey.toBase58()), [items[0]!.account]);
    assert.deepEqual([...guard.data], [5, 0, 0, ...Buffer.from("f57a180000000000", "hex"), 4]);
    assert.equal(instructions[3]!.data.toString("hex"), "1416567bc61cdb84");
    assert.equal(instructions[4]!.data.readBigUInt64LE(4), 24971n);
  }
});

test("a grouped swap still needs the temporary signer and adequate proceeds after wallet pricing", async () => {
  for (const mode of ["approve", "below minimum", "changed transfer", "no consent"]) {
    const f = fixture(2);
    const temp = Keypair.generate();
    const preview = f.previews[1]!;
    const owner = f.wallet.publicKey;
    preview.action = { ...preview.action, signer: temp, expires: Date.now() + 30000, swapRentLamports: 100,
      minimumGain: mode === "below minimum" ? 5500n : 6000n,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 800000 }),
        SystemProgram.transfer({ fromPubkey: temp.publicKey, toPubkey: owner, lamports: 1 })] };
    const sign = f.wallet.signAllTransactions!;
    f.wallet.signAllTransactions = async items => {
      const msg = items[1]!.message;
      msg.compiledInstructions[1]!.data = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }).data;
      if (mode === "changed transfer") msg.compiledInstructions[2]!.data[4] = 2;
      return sign(items);
    };
    f.connection.getFeeForMessage = async m => ({ context: { slot: 1 }, value: m.compiledInstructions[1]!.data[1] ? 5800 : 5000 });
    if (mode !== "no consent") f.wallet.confirmNetworkFee = async changes => {
      assert.deepEqual(changes, [{ index: 1, before: 5000, after: 5800, net: 200 }]);
      return true;
    };
    if (mode === "approve") {
      await f.run();
      assert.deepEqual(f.confirmed, [0, 1]);
    } else {
      await assert.rejects(f.run(), /proceeds|changed selection|wasn’t approved/);
      assert.ok(!f.log.includes("send"));
    }
  }
});

test("network allowance covers one reviewed selection, including separate wallet prompts", async () => {
  const change = { index: 0, before: 7931, after: 11087, net: 6878086 };
  const next = { ...change, index: 1, after: 9775 };
  let asked = 0;
  const ask = async () => { asked++; return false; };
  let extra = 0;
  const apply = (delta: number) => { extra += delta; };
  assert.equal(networkFeeLimit(change.before), 12931);
  const review = reviewedNetworkFees(change.before + next.before, ask, apply);
  assert.equal(await review([change]), true);
  assert.equal(extra, 3156);
  assert.equal(await review([next]), true);
  assert.equal(extra, 5000);
  assert.equal(asked, 0);
  assert.equal(await review([change]), false);
  assert.equal(await reviewedNetworkFees(undefined, ask, apply)([change]), false);
  assert.equal(await reviewedNetworkFees(15862, ask, apply)([change, { ...next, after: 9776 }]), false);
  assert.equal(asked, 3);
  assert.equal(extra, 5000);
  assert.ok(await reviewedNetworkFees(15862, async () => true, apply)([change, { ...change, index: 1 }]));
  assert.equal(extra, 11312);
});

test("reviewed rent claim applies the wallet's verified fee once without a second prompt", async () => {
  const f = fixture(1);
  const owner = f.wallet.publicKey;
  const batch = makeBatches(sampleScan.result.accounts.slice(0, 5), owner)[0]!;
  const ready = [{ ...batch, computeUnitLimit: 100000, priorityMicroLamports: 29310,
    networkFeeLamports: 7931, instructionCount: 8, simulationError: null }];
  const sign = f.wallet.signTransaction!;
  f.wallet.signTransaction = async tx => {
    tx.message.compiledInstructions[1]!.data = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 60870 }).data;
    return sign(tx);
  };
  f.connection.getFeeForMessage = async () => ({ context: { slot: 1 }, value: 11087 });
  let extra = 0;
  f.wallet.confirmNetworkFee = reviewedNetworkFees(7931, async () => assert.fail("unexpected prompt"), n => { extra += n; });
  const [result] = await executePlan(f.connection, f.wallet, { ready } as Plan, () => {});
  assert.ok(result?.ok);
  assert.equal(result.netLamports, batch.rentLamports - batch.feeLamports - 11087);
  assert.equal(extra, 3156);
  assert.equal(f.log.filter(item => item === "send").length, 1);
});

test("the same verified network price change works on rent and stranded SOL, with a fresh authority check", async () => {
  for (const mode of ["rent", "stranded", "authority changed"]) {
    const f = fixture(1);
    const owner = f.wallet.publicKey;
    const sign = f.wallet.signTransaction!;
    f.wallet.signTransaction = async tx => {
      tx.message.compiledInstructions[1]!.data = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20000 }).data;
      return sign(tx);
    };
    const fee = mode === "rent" ? 6200 : 13000;
    f.connection.getFeeForMessage = async m => ({ context: { slot: 1 }, value: m.compiledInstructions[1]!.data[1] ? fee : 5000 });
    let accepted = 0;
    f.wallet.confirmNetworkFee = async changes => {
      assert.equal(changes[0]!.after, fee);
      accepted++;
      return true;
    };
    if (mode === "rent") {
      const batch = makeBatches(sampleScan.result.accounts.slice(0, 2), owner)[0]!;
      const ready = [{ ...batch, computeUnitLimit: 60000, priorityMicroLamports: 10000,
        networkFeeLamports: 5600, instructionCount: 5, simulationError: null }];
      const [result] = await executePlan(f.connection, f.wallet, { ready } as Plan, () => {});
      assert.ok(result?.ok);
      assert.equal(result.netLamports, batch.rentLamports - batch.feeLamports - fee);
    } else {
      let reads = 0;
      f.previews[0]!.change = 15000;
      f.previews[0]!.action = {
        kind: "stranded", title: "Recover stranded SOL", details: [], minimumGain: 20000n,
        requirePositiveNet: true, instructions: [SystemProgram.transfer({ fromPubkey: owner, toPubkey: Keypair.generate().publicKey, lamports: 10 })],
        recheck: async () => { if (++reads > 1 && mode === "authority changed") throw new Error("Authority changed"); },
      };
      f.connection.simulateTransaction = (async () => ({ value: { err: null, accounts: [{ lamports: 115000 }] } })) as unknown as Connection["simulateTransaction"];
      if (mode === "authority changed") await assert.rejects(f.run(), /Authority changed/);
      else await f.run();
      assert.equal(reads, 2);
    }
    assert.equal(accepted, 1);
    assert.equal(f.log.filter(x => x === "send").length, Number(mode !== "authority changed"));
  }
});

test("a mixed wallet batch keeps the reviewed claim, reward, swap and recovery through a verified refresh", async () => {
  for (const mode of ["valid", "stale hash", "expired quote", "recipient", "lookup", "over budget",
    "duplicate limit", "fee declined", "lower reward", "wrong authority"]) {
    const f = fixture(4);
    const owner = f.wallet.publicKey;
    const temp = Keypair.generate();
    const hash = Keypair.generate().publicKey.toBase58();
    const destination = Keypair.generate().publicKey;
    const table = new AddressLookupTableAccount({ key: Keypair.generate().publicKey, state: {
      deactivationSlot: 0xffffffffffffffffn, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0,
      addresses: [destination, Keypair.generate().publicKey],
    } });
    // Put the reward first so a stale payout is detected before any send.
    const [reward, rent, swap, recovery] = f.previews.map(p => p.action);
    for (const [i, { action }] of f.previews.entries()) {
      action.instructions = [SystemProgram.transfer({
        fromPubkey: i === 2 ? temp.publicKey : owner, toPubkey: destination, lamports: 10 + i,
      })];
      action.minimumGain = 6000n;
    }
    reward!.rewardFees = [{ label: "Reward", amount: "10 lamports", lamports: 10n }];
    rent!.closeCount = 1;
    Object.assign(swap!, { signer: temp, tables: [table], expires: Date.now() + 30000, swapRentLamports: 100 });
    recovery!.kind = "stranded";
    let authorityChecks = 0;
    recovery!.recheck = async () => {
      if (++authorityChecks === 2 && mode === "wrong authority") throw new Error("Authority changed");
    };
    const sign = f.wallet.signAllTransactions!;
    const approved: Uint8Array[] = [];
    f.wallet.signAllTransactions = async txs => {
      for (const [index, tx] of txs.entries()) {
        const m = tx.message;
        assert.equal(m.version, 0);
        m.recentBlockhash = hash;
        const [limit, price, transfer] = m.compiledInstructions;
        limit!.data = ComputeBudgetProgram.setComputeUnitLimit({ units: 100000 }).data;
        price!.data = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }).data;
        if (index === 2 && mode === "lookup") m.addressTableLookups[0]!.writableIndexes[0] = 1;
        if (index === 3 && mode === "recipient") transfer!.accountKeyIndexes[1] = 0;
        if (index === 1) {
          const guard = m.staticAccountKeys.push(new PublicKey(lighthouse)) - 1;
          m.header.numReadonlyUnsignedAccounts++;
          m.compiledInstructions.unshift({ programIdIndex: guard, accountKeyIndexes: [0], data: Uint8Array.of(5, 0, 0, 0) });
        }
        if (index === 3 && mode === "duplicate limit") m.compiledInstructions.push(limit!);
        approved.push(m.serialize());
      }
      return sign(txs);
    };
    f.connection.isBlockhashValid = async key => ({ context: { slot: 2 }, value: key === hash && mode !== "stale hash" });
    f.connection.getFeeForMessage = async m => ({ context: { slot: 2 }, value: m.recentBlockhash === hash ? 5100 : 5000 });
    f.connection.simulateTransaction = (async (tx: VersionedTransaction, opts: { accounts?: unknown }) => {
      assert.ok(tx.signatures.every(sig => sig.every(byte => byte === 0)));
      const refreshed = tx.message.recentBlockhash === hash;
      const short = refreshed && opts.accounts && mode === "lower reward";
      return { value: { err: null, unitsConsumed: refreshed && mode === "over budget" ? 100001 : 5000,
        accounts: [{ lamports: short ? 100899 : refreshed ? 100900 : 101000 }] } };
    }) as Connection["simulateTransaction"];
    let reviews = 0;
    f.wallet.confirmNetworkFee = async changes => {
      reviews++;
      assert.deepEqual(changes, [0, 1, 2, 3].map(index => ({ index, before: 5000, after: 5100, net: 900 })));
      if (mode === "expired quote") swap!.expires = Date.now() - 1;
      return mode !== "fee declined";
    };
    const send = f.connection.sendRawTransaction;
    f.connection.sendRawTransaction = async (raw, options) => {
      const tx = VersionedTransaction.deserialize(new Uint8Array(raw));
      assert.deepEqual(tx.message.serialize(), approved[f.confirmed.length]);
      if (f.confirmed.length === 2) assert.equal(tx.signatures.length, 2);
      return send(raw, options);
    };
    if (mode === "valid") {
      await f.run();
      assert.equal(reviews, 1);
      assert.equal(authorityChecks, 2);
      assert.deepEqual(f.confirmed, [0, 1, 2, 3]);
    } else {
      await assert.rejects(f.run(), /blockhash|expired|changed selection|compute limit|wasn’t approved|below the reviewed minimum|Authority changed/);
      assert.deepEqual(f.confirmed, mode === "wrong authority" ? [0, 1, 2] : [], mode);
    }
    assert.equal(f.log.filter(x => x === "send").length, f.confirmed.length);
    assert.equal(f.log.filter(x => x === "group-4").length, 1);
    assert.ok(!f.log.includes("single"));
  }
});

test("single wallet refresh verifies the signed blockhash after approval and accepts omitted zero pricing", async () => {
  for (const mode of ["valid", "rpc down", "expired before send", "original expired", "excessive limit"]) {
    const f = fixture(1);
    const sign = f.wallet.signTransaction!;
    const hash = Keypair.generate().publicKey.toBase58();
    let checks = 0;
    f.connection.isBlockhashValid = async key => {
      if (mode === "rpc down") throw new Error("RPC unavailable");
      checks++;
      return { context: { slot: 3 }, value: key === hash && !(mode === "expired before send" && checks > 1) };
    };
    f.wallet.signTransaction = async tx => {
      const m = tx.message;
      m.recentBlockhash = hash;
      m.compiledInstructions.splice(1, 1);
      if (mode === "excessive limit") m.compiledInstructions[0]!.data =
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1400001 }).data;
      if (mode === "original expired") f.expire();
      return sign(tx);
    };
    if (mode === "valid") await f.run();
    else await assert.rejects(f.run(), /blockhash|expired|changed selection/);
    assert.equal(f.log.filter(x => x === "send").length, Number(mode === "valid"));
    assert.equal(f.log.filter(x => x === "single").length, 1);
  }
});

test("token reward credits must reach the reviewed owner after the wallet changes its compute limit", async () => {
  for (const mode of ["valid", "short", "wrong owner"]) {
    const f = fixture(1);
    const owner = f.wallet.publicKey;
    const mint = Keypair.generate().publicKey;
    const address = Keypair.generate().publicKey;
    const preview = f.previews[0]!;
    preview.action.instructions = [ComputeBudgetProgram.setComputeUnitLimit({ units: 100000 })];
    preview.action.credits = [{ address, mint, minimum: 100n }];
    preview.action.rewardFees = [{ label: "Token", mint: mint.toBase58(), raw: 3n, amount: "3" }];
    const sign = f.wallet.signTransaction!;
    f.wallet.signTransaction = async tx => {
      tx.message.compiledInstructions[0]!.data = ComputeBudgetProgram.setComputeUnitLimit({ units: 200000 }).data;
      return sign(tx);
    };
    let checked = false;
    f.connection.simulateTransaction = (async (tx: VersionedTransaction, opts: { accounts?: unknown }) => {
      assert.ok(tx.signatures.every(sig => sig.every(byte => byte === 0)));
      const changed = Buffer.from(tx.message.compiledInstructions[0]!.data).readUInt32LE(1) === 200000;
      if (changed && opts.accounts) checked = true;
      const data = Buffer.alloc(165);
      data.set(mint.toBytes());
      data.set((changed && mode === "wrong owner" ? address : owner).toBytes(), 32);
      data.writeBigUInt64LE(changed && mode === "short" ? 99n : 100n, 64);
      return { value: { err: null, unitsConsumed: 3000, accounts: [{ lamports: 101000 }, { data: [data.toString("base64")] }] } };
    }) as unknown as Connection["simulateTransaction"];
    if (mode === "valid") await f.run();
    else await assert.rejects(f.run(), /reward decreased|does not belong/);
    assert.ok(checked);
    assert.equal(f.log.filter(x => x === "send").length, Number(mode === "valid"));
  }
});

test("an already confirmed swap no longer gates the remaining claims", async () => {
  const f = fixture(2);
  f.previews[0]!.action.expires = Date.now() + 30_000;
  f.events.confirmed = (i) => { f.confirmed.push(i); f.previews[0]!.action.expires = Date.now() - 1; };
  await f.run();
  assert.deepEqual(f.confirmed, [0, 1]);
});
