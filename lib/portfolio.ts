import { PublicKey, type Connection } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { FEE_WALLET, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "./config";
import { readClaim, type PortfolioClaim } from "./portfolioActivity";
export { readClaim, type PortfolioClaim } from "./portfolioActivity";

// Fetch public receipts progressively through our read-only history API.
// Match by signature and wallet delta, never by RPC batch position.
export async function loadClaimDetails(
  wallet: string,
  claims: PortfolioClaim[],
  signal: AbortSignal,
  update: (claims: PortfolioClaim[]) => void,
  recent: string[] = [],
) {
  signal.throwIfAborted();
  const indexed = new Map(claims.map(row => [row.signature, row]));
  const missing = [...new Set([...recent.filter(sig => !indexed.get(sig)?.activity),
    ...claims.filter(row => !row.activity).map(row => row.signature)])];
  let partial = false;
  for (let i = 0; i < missing.length; i += 4) {
    const group = missing.slice(i, i + 4);
    let todo = group;
    for (let retry = 0; todo.length; retry++) {
      signal.throwIfAborted();
      const started = Date.now();
      const params = new URLSearchParams({ wallet, view: "details" });
      for (const sig of todo) params.append("sig", sig);
      const response = await fetch("/api/portfolio?" + params, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      if (response.status === 429 && retry < 3) {
        const seconds = Number(response.headers.get("Retry-After")) || 11;
        await new Promise(resolve => setTimeout(resolve, Math.min(60, seconds) * 1000));
        continue;
      }
      if (!response.ok) throw new Error("Receipts unavailable");
      const body: { claims: PortfolioClaim[]; publicRpc?: boolean; throttled?: boolean } = await response.json();
      signal.throwIfAborted();
      const rows = body.claims.filter(row => {
        const saved = indexed.get(row.signature);
        return todo.includes(row.signature) && (!saved || saved.receivedLamports === row.receivedLamports);
      });
      if (rows.length) update(rows);
      todo = todo.filter(sig => !rows.some(row => row.signature === sig));
      if (todo.length && (!body.throttled || retry >= 3)) {
        partial = true;
        break;
      }
      if (todo.length || i + 4 < missing.length) {
        const delay = body.publicRpc ? (body.throttled ? 11000 : 5200) : body.throttled ? 1000 * (retry + 1) : 1150;
        await new Promise(resolve => setTimeout(resolve, Math.max(0, delay - (Date.now() - started))));
      }
    }
  }
  if (partial) throw new Error("Incomplete receipts");
}

// Rewards paid in tokens may touch only the treasury's receiving ATA,
// without mentioning its owner in the transaction keys.
const MAX_PAGES = 5;
let rewardIndex: { at: number; complete: boolean; signatures: Set<string>; oldestSlot: number } | undefined;
async function rewardSignatures(connection: Connection, signal: AbortSignal) {
  if (rewardIndex && Date.now() - rewardIndex.at < 60_000) return rewardIndex;
  const fee = new PublicKey(FEE_WALLET);
  const signatures = new Set<string>();

  let oldestSlot = Infinity;
  let pages = 0;
  let complete = true;
  programs: for (const program of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    signal.throwIfAborted();
    const programId = new PublicKey(program);
    const { value } = await connection.getTokenAccountsByOwner(fee, { programId }, "confirmed");
    for (const { pubkey, account } of value) {
      const mint = new PublicKey(account.data.subarray(0, 32));
      if (!pubkey.equals(getAssociatedTokenAddressSync(mint, fee, false, programId))) continue;
      let before: string | undefined;
      do {
        if (++pages > 2 * MAX_PAGES) { complete = false; break programs; }
        signal.throwIfAborted();
        const page = await connection.getSignaturesForAddress(pubkey, { before, limit: 1000 }, "confirmed");
        for (const item of page)
          if (!item.err) {
            signatures.add(item.signature);
            oldestSlot = Math.min(oldestSlot, item.slot);
          }
        before = page.length === 1000 ? page.at(-1)?.signature : undefined;
      } while (before);
    }
  }
  rewardIndex = { at: Date.now(), signatures, oldestSlot, complete };
  return rewardIndex;
}

export async function additionalActivity(
  connection: Connection,
  wallet: string,
  signal: AbortSignal,
  update: (rows: PortfolioClaim[]) => void,
) {
  const seen = new Set<string>();
  const read = async (signatures: string[]) => {
    const missing = signatures.filter((sig) => !seen.has(sig));
    for (let i = 0; i < missing.length; i += 8) {
      signal.throwIfAborted();
      const group = missing.slice(i, i + 8);
      const txs = await connection.getParsedTransactions(group, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      signal.throwIfAborted();
      const rows: PortfolioClaim[] = [];
      for (const tx of txs) {
        const sig = tx?.transaction.signatures[0];
        if (!sig || !group.includes(sig)) continue;
        seen.add(sig);
        const row = readClaim(wallet, sig, tx);
        if (row?.activity?.kinds.includes("reward")) rows.push(row);
      }
      if (rows.length) update(rows);
      if (group.some((sig) => !seen.has(sig))) throw new Error("Incomplete token history");
    }
  };
  const { signatures: fees, oldestSlot, complete } = await rewardSignatures(connection, signal);
  if (!fees.size) return complete;
  const key = new PublicKey(wallet);
  let before: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    signal.throwIfAborted();
    const page = await connection.getSignaturesForAddress(key, { before, limit: 1000 }, "confirmed");
    const matches = page.filter(item => !item.err && fees.has(item.signature)).map(item => item.signature);
    const remaining = 100 - seen.size;
    await read(matches.slice(0, remaining));
    if (matches.length > remaining) return false;
    if (page.length < 1000 || page.at(-1)!.slot < oldestSlot) return complete;
    before = page.at(-1)?.signature;
  }
  return false;
}
