import { createHash } from "node:crypto";
import { type Connection, Keypair, PublicKey, SendTransactionError, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { FEE_WALLET, REFERRAL_CODE_RE } from "../config";
import { check, GaslessError, MAX_SPONSORED, prepareGasless, verifyPartial } from "../gasless";
import { V0_PACKET_BYTES } from "../walletBudget";
import { db } from "./db";
import { dedicatedRpc } from "./rpcConfig";

export function sponsorKey() {
  if (process.env.SC_DISABLE_SPONSOR === "1") return null;
  const raw = process.env.GASLESS_SPONSOR_SECRET_KEY?.trim();
  const address = process.env.NEXT_PUBLIC_SPONSOR_ADDRESS;
  if (!raw || !address || address === FEE_WALLET || !dedicatedRpc(process.env.RPC_URL) || !db() ||
    process.env.ADMIN_WALLETS?.split(",").some(a => a.trim() === address)) return null;
  return parseSponsorKey(raw, address);
}

// A 64-byte keypair in padded Base64 always ends in ==. Base58 never does.
// Validate both the embedded public key and our configured sponsor address.
export function parseSponsorKey(raw: string, address: string) {
  if (raw.length < 64 || raw.length > 88) return null;
  try {
    const base64 = raw.endsWith("==");
    const bytes = base64 ? Buffer.from(raw, "base64") : bs58.decode(raw);
    if (bytes.length !== 64 || (base64 && Buffer.from(bytes).toString("base64") !== raw)) return null;
    const key = Keypair.fromSecretKey(bytes);
    return key.publicKey.toBase58() === address ? key : null;
  } catch { return null; }
}

// Charge a reservation before signing, even if broadcasting subsequently fails.
// No in-memory fallback for the sponsor budget across serverless instances.
export async function reserveSponsor(owner: string) {
  const client = db();
  if (!client) return false;
  const hit = async (key: string, max: number, seconds: number) => {
    const { data, error } = await client.rpc("hit_rate_limit", {
      p_key: createHash("sha256").update("gasless-v1|" + key).digest("hex").slice(0, 40),
      p_limit: max, p_window_seconds: seconds,
    }).abortSignal(AbortSignal.timeout(1500));
    return !error && data === true;
  };
  return await hit(owner, 1, 120) && await hit("global", 100, 3600);
}

export async function submitGasless(connection: Connection, sponsor: Keypair, body: unknown,
  reserve = reserveSponsor) {
  check(body && typeof body === "object");
  const { accounts, transaction, code, expectedExcess, operations } = body as Record<string, unknown>;
  check(Array.isArray(accounts) && accounts.length > 0 && accounts.length <= MAX_SPONSORED &&
    accounts.every(a => typeof a === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) &&
    new Set(accounts).size === accounts.length && typeof transaction === "string" &&
    (code == null || (typeof code === "string" && REFERRAL_CODE_RE.test(code))));
  check(expectedExcess === undefined || (accounts.length === 1 && typeof expectedExcess === "number" &&
    Number.isSafeInteger(expectedExcess) && expectedExcess > 0));
  const wire = Buffer.from(transaction, "base64");
  check(wire.length <= V0_PACKET_BYTES && wire[0] === 2 && wire[129] === 0x80 &&
    wire.toString("base64") === transaction);
  const tx = VersionedTransaction.deserialize(wire);
  check(wire.equals(Buffer.from(tx.serialize())));
  const owner = tx.message.staticAccountKeys[1];
  check(owner instanceof PublicKey);
  verifyPartial(tx, sponsor.publicKey, owner);

  let referral = null;
  if (code) {
    const client = db();
    check(client);
    const { data, error } = await client.from("referrers").select("wallet,share_bps")
      .eq("code", code).abortSignal(AbortSignal.timeout(1500)).maybeSingle();
    check(!error && data);
    referral = { wallet: data.wallet, shareBps: data.share_bps };
  }
  await prepareGasless(connection, sponsor.publicKey, owner, accounts, referral, tx, expectedExcess, [], operations);
  check(await reserve(owner.toBase58()), "Gasless cleanup is busy. Wait two minutes and review again.");
  tx.sign([sponsor]);
  const signature = bs58.encode(tx.signatures[0]!);
  try {
    await connection.sendRawTransaction(tx.serialize(), {
      skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 2,
    });
  } catch (error) {
    if (error instanceof SendTransactionError) {
      throw new GaslessError("Solana rejected this cleanup during preflight. Rescan before trying again.");
    }
    // A timeout can follow acceptance. Let the client reconcile this exact
    // signature instead of requesting a second approval or submitting twice.
  }
  return { signature };
}
