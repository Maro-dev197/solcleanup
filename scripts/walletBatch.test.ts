import assert from "node:assert/strict";
import test from "node:test";
import { ComputeBudgetProgram, type Connection, Keypair, PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { executePlan, makeBatches, type Plan, type SigningWallet } from "../lib/close";
import { approveSelection, type Preview } from "../lib/discover/transaction";
import { sampleScan } from "../app/claim-demo/sample";
import { claimSigningMethods, WalletBlockedError } from "../lib/walletBatch";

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
  await assert.rejects(f.run(), /changed selection/);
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
  for (const mode of ["assert", "memory", "transfer", "changed amount", "changed key"]) {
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
      if (mode === "changed amount") message.compiledInstructions[0]!.data[1] = 99;
      if (mode === "changed key") message.staticAccountKeys[1] = SystemProgram.programId;
      return sign(txs);
    };
    if (mode === "assert") {
      const send = f.connection.sendRawTransaction;
      f.connection.sendRawTransaction = async (raw, opts) => {
        if (f.confirmed.length === 1) {
          const message = VersionedTransaction.deserialize(new Uint8Array(raw)).message;
          assert.equal(message.compiledInstructions.length, 2);
          assert.ok(message.staticAccountKeys.at(-1)?.equals(program));
        }
        return send(raw, opts);
      };
      await f.run();
      assert.deepEqual(f.confirmed, [0, 1]);
    } else {
      await assert.rejects(f.run(), /changed selection/);
      assert.ok(!f.log.includes("send"));
    }
  }
});

test("an already confirmed swap no longer gates the remaining claims", async () => {
  const f = fixture(2);
  f.previews[0]!.action.expires = Date.now() + 30_000;
  f.events.confirmed = (i) => { f.confirmed.push(i); f.previews[0]!.action.expires = Date.now() - 1; };
  await f.run();
  assert.deepEqual(f.confirmed, [0, 1]);
});
