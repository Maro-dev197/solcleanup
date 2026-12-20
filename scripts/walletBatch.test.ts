import assert from "node:assert/strict";
import test from "node:test";
import { AddressLookupTableAccount, ComputeBudgetProgram, type Connection, Keypair, type MessageV0, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { executePlan, makeBatches, type Plan, type SigningWallet } from "../lib/close";
import { approveSelection, type Preview } from "../lib/discover/transaction";
import { sampleScan } from "../app/claim-demo/sample";
import { claimSigningMethods, matchesReview, WalletBlockedError } from "../lib/walletBatch";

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
      await assert.rejects(run, /changed selection/, mode);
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
