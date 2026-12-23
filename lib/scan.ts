/**
 * Wallet scan: fetch every SPL Token and Token-2022 account owned by a wallet,
 * resolve mint data, prices and metadata, and classify each account.
 *
 * Safety model (see README "Safety rules"):
 *   - Empty accounts (raw balance exactly 0) are closable.
 *   - Dust (priced, worth under VALUE_THRESHOLD_USD) can be burned then closed,
 *     but only when the user opts in; it is never selected by default.
 *   - Anything worth VALUE_THRESHOLD_USD or more, NFTs and
 *     unpriced balances are protected: never in a default selection, but the
 *     user may tick them one by one to burn and close.
 *   - Frozen accounts, foreign close authorities, Token-2022 confidential
 *     balances, LP and staking tokens, unverifiable mints and wrapped SOL balances are hard-blocked
 *     and can never be selected.
 *   - Token-2022 accounts holding withheld transfer fees are closable: the
 *     close is preceded by harvestWithheldTokensToMint, which moves those fees
 *     (owed to the token's fee authority, never to the user) to the mint.
 *   - Missing data (price, mint) is always resolved conservatively.
 */
import {
  type Connection,
  type ParsedAccountData,
  PublicKey,
  type AccountInfo,
} from "@solana/web3.js";
import {
  FEE_BPS,
  FEE_WALLET,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  VALUE_THRESHOLD_USD,
  WSOL_MINT,
} from "./config";
import { eligible, protectedDomain, mustPreserve } from "./cleanup";
import { LP_MINT_AUTHORITIES, LP_NAME_PATTERNS, LST_MINTS } from "./protected";
import { fetchPrices, fetchTokenMeta, type TokenMeta } from "./market";
import { fetchNftInfo, TokenStandard, type NftInfo, type RentSource } from "./nft";
import { fetchCnfts, type CnftInfo } from "./cnft";
import { PUMP_AMM_PROGRAM_ID, fetchPumpRewards, type PumpRewardInfo } from "./pump";
import { getAssociatedTokenAddressSync, NATIVE_MINT_2022 } from "@solana/spl-token";
import { findExcess, type Candidate, type Stranded } from "./excess";
import { delay } from "./abort";
import { sweepAssets } from "./das";

export type AccountStatus = "empty" | "dust" | "protected";
export type TokenProgram = "spl" | "token2022";
/**
 * token: a plain token account. nft: a Metaplex NFT burned whole. cnft: a compressed NFT (no account, no rent).
 * pump: a pump.fun / PumpSwap reward account, closed through pump.fun's own program.
 */
export type AssetKind = "token" | "nft" | "cnft" | "pump";

export interface ScannedAccount {
  /** Token account address (asset id for cNFTs). */
  address: string;
  kind: AssetKind;
  /** Metaplex NFTs only. */
  nft?: NftInfo;
  /** Compressed NFTs only. */
  cnft?: CnftInfo;
  /** pump.fun reward accounts only. */
  pump?: PumpRewardInfo;
  mint: string;
  program: TokenProgram;
  programId: string;
  /** Raw integer balance as a string (exact). */
  amountRaw: string;
  uiAmount: number;
  decimals: number;
  /** Lamports held by the account — what closing returns. */
  lamports: number;
  frozen: boolean;
  closeAuthority: string | null;
  symbol: string;
  name: string;
  logo: string | null;
  priceUsd: number | null;
  valueUsd: number | null;
  status: AccountStatus;
  /** Priced fungible token without any hard blocks or LP, NFT or staking protections. */
  swapCandidate?: boolean;
  /** Human-readable reasons for the status (shown on protected rows). */
  reasons: string[];
  /** True for empty accounts and burnable dust. Never for protected ones. */
  closable: boolean;
  /** Explicit burn path only. Swap candidates never use this flag. */
  burn: boolean;
  /**
   * Token-2022 only: the account holds withheld transfer fees, so they are
   * harvested to the mint (harvestWithheldTokensToMint) before the close.
   */
  harvest: boolean;
}

export interface ScanTotals {
  accounts: number;
  empty: number;
  dust: number;
  protected: number;
  closable: number;
  /** Counted accounts that need a burn first. */
  burns: number;
  reclaimableLamports: number;
  feeLamports: number;
  netLamports: number;
}

export interface ScanResult {
  stranded?: Stranded;
  owner: string;
  accounts: ScannedAccount[];
  totals: ScanTotals;
  solPriceUsd: number | null;
  scannedAt: number;
}

export type ScanPhase = "token" | "token2022" | "mints" | "market" | "excess" | "rewards" | "done";

export interface ScanProgress {
  phase: ScanPhase;
  label: string;
  /** 0..1, tied to completed work units. */
  fraction: number;
}

interface MintData {
  space: number;
  balance: number;
  decimals: number;
  supply: string;
  mintAuthority: string | null;
}

type ParsedTokenAccount = { pubkey: PublicKey; account: AccountInfo<ParsedAccountData> };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export { parseAddress } from "./address";

/** Fee owed on a given amount of reclaimed rent — identical math to the transaction builder. */
export const feeFor = (rentLamports: number): number => Math.floor((rentLamports * FEE_BPS) / 10_000);

// ---------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------

async function fetchMints(connection: Connection, mints: string[], signal?: AbortSignal): Promise<Map<string, MintData>> {
  const out = new Map<string, MintData>();
  const keys = mints.map((m) => new PublicKey(m));
  const slices: PublicKey[][] = [];
  for (let i = 0; i < keys.length; i += 100) slices.push(keys.slice(i, i + 100));
  // A few requests at a time: big wallets have 100+ slices, and one by one took ~20s.
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, slices.length) }, async () => {
      while (next < slices.length) {
        const slice = slices[next++] as PublicKey[];
        let infos: Awaited<ReturnType<Connection["getMultipleParsedAccounts"]>> | undefined;
        for (let attempt = 0; !infos; attempt++) {
          signal?.throwIfAborted();
          try {
            infos = await connection.getMultipleParsedAccounts(slice, { commitment: "confirmed" });
          } catch (e) {
            if (attempt >= 3) throw e;
            await delay(1500 * (attempt + 1), signal);
          }
        }
        infos.value.forEach((info, j) => {
          const key = slice[j];
          if (!info || !key) return;
          const data = info.data;
          if (!("parsed" in data)) return;
          const parsed: unknown = data.parsed;
          if (!isRecord(parsed) || !isRecord(parsed.info)) return;
          const inf = parsed.info;
          out.set(key.toBase58(), {
            space: parsed.type === "mint" && inf.isInitialized === true &&
              [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].includes(info.owner?.toBase58()) ? data.space : 0,
            balance: info.lamports,
            decimals: typeof inf.decimals === "number" ? inf.decimals : 0,
            supply: typeof inf.supply === "string" ? inf.supply : "0",
            mintAuthority: typeof inf.mintAuthority === "string" ? inf.mintAuthority : null,
          });
        });
      }
    }),
  );
  return out;
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

const nativeMint2022 = NATIVE_MINT_2022.toBase58();

interface RawAccount {
  space: number;
  native: boolean;
  address: string;
  mint: string;
  program: TokenProgram;
  programId: string;
  amountRaw: string;
  uiAmount: number;
  decimals: number;
  lamports: number;
  frozen: boolean;
  closeAuthority: string | null;
  extensionReasons: string[];
  /** Token-2022 transfer fees withheld in this account (not the user's). */
  withheld: boolean;
}

/** Extract the fields we need from a parsed token account, defensively. */
function readTokenAccount(item: ParsedTokenAccount, program: TokenProgram, owner: string): RawAccount | null {
  const data = item.account.data;
  if (!isRecord(data.parsed) || !isRecord(data.parsed.info)) return null;
  const info = data.parsed.info;
  if (info.owner !== owner) return null; // never trust an account we don't own
  const ta = isRecord(info.tokenAmount) ? info.tokenAmount : {};
  const extensionReasons: string[] = [];
  let withheld = false;

  // Token-2022 extensions that make a close unsafe or impossible.
  if (Array.isArray(info.extensions)) {
    for (const ext of info.extensions) {
      if (!isRecord(ext)) continue;
      const state = isRecord(ext.state) ? ext.state : {};
      if (ext.extension === "transferFeeAmount" && String(state.withheldAmount ?? "0") !== "0") {
        withheld = true; // harvested to the mint before the close
      }
      if (ext.extension === "confidentialTransferAccount") {
        extensionReasons.push("Confidential transfer balance");
      }
    }
  }

  return {
    address: item.pubkey.toBase58(),
    space: info.state === "initialized" || info.state === "frozen" ? data.space : 0,
    native: info.isNative === true || info.mint === WSOL_MINT || info.mint === nativeMint2022,
    mint: String(info.mint),
    program,
    programId: program === "spl" ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID,
    amountRaw: typeof ta.amount === "string" ? ta.amount : "unknown",
    uiAmount: typeof ta.uiAmount === "number" ? ta.uiAmount : Number(ta.uiAmountString ?? NaN),
    decimals: typeof ta.decimals === "number" ? ta.decimals : 0,
    lamports: item.account.lamports,
    frozen: info.state === "frozen",
    closeAuthority: typeof info.closeAuthority === "string" ? info.closeAuthority : null,
    extensionReasons,
    withheld: program === "token2022" && withheld,
  };
}

function classify(
  raw: RawAccount,
  owner: string,
  mint: MintData | undefined,
  meta: { symbol: string; name: string } | undefined,
  priceUsd: number | null,
  pnft = false,
): { status: AccountStatus; reasons: string[]; valueUsd: number | null; selectable: boolean; swapCandidate?: boolean } {
  const isZero = raw.amountRaw === "0" && raw.uiAmount === 0;
  const valueUsd = priceUsd !== null && Number.isFinite(raw.uiAmount) ? raw.uiAmount * priceUsd : null;

  // --- Hard blocks: a burn or close would fail or lose funds. Never selectable. ---
  const hard: string[] = [];
  if (owner === FEE_WALLET && isZero && getAssociatedTokenAddressSync(
    new PublicKey(raw.mint), new PublicKey(owner), false, new PublicKey(raw.programId),
  ).toBase58() === raw.address) hard.push("SolCleanup fee receiving account");
  if (raw.frozen && !pnft) hard.push("Account is frozen");
  if (raw.closeAuthority && raw.closeAuthority !== owner) hard.push("Non-standard close authority");
  hard.push(...raw.extensionReasons);
  if (!mint) hard.push("Mint could not be verified");
  if (raw.amountRaw === "unknown") hard.push("Balance could not be read");
  if (raw.native && !isZero) hard.push("Wrapped SOL balance — unwrap it in your wallet");
  if (hard.length > 0) return { status: "protected", reasons: hard, valueUsd, selectable: false };

  // Funded pool and staking accounts cannot be selected. Empty ones still require manual review.
  const protectedReasons: string[] = [];
  const lst = LST_MINTS[raw.mint];
  if (lst) protectedReasons.push(`Liquid staking token (${lst})`);
  const lpByAuthority = mint?.mintAuthority ? LP_MINT_AUTHORITIES[mint.mintAuthority] : undefined;
  const label = `${meta?.symbol ?? ""} ${meta?.name ?? ""}`.trim();
  const lpByName = label.length > 0 && LP_NAME_PATTERNS.some((re) => re.test(label));
  if (lpByAuthority) protectedReasons.push(`LP token (${lpByAuthority})`);
  else if (lpByName) protectedReasons.push("Looks like an LP or pool token");
  if (!isZero && protectedReasons.length) return { status: "protected", reasons: protectedReasons, valueUsd, selectable: false };
  if (mint && mint.decimals === 0 && mint.supply === "1") protectedReasons.push("NFT");
  if (protectedReasons.length > 0) return { status: "protected", reasons: protectedReasons, valueUsd, selectable: true };

  // --- Balance-based classification ---
  if (isZero) return { status: "empty", reasons: [], valueUsd: 0, selectable: true };
  if (valueUsd === null) {
    return { status: "protected", reasons: ["No price found"], valueUsd, selectable: true };
  }
  if (valueUsd >= VALUE_THRESHOLD_USD) {
    return { status: "protected", reasons: [`Worth about $${valueUsd.toFixed(2)}`], valueUsd, selectable: true, swapCandidate: true };
  }
  return { status: "dust", reasons: ["Burn the leftover balance, then close"], valueUsd, selectable: true, swapCandidate: true };
}

export function computeTotals(accounts: ScannedAccount[], selected?: Set<string>): ScanTotals {
  const t: ScanTotals = {
    accounts: accounts.length,
    empty: 0,
    dust: 0,
    protected: 0,
    closable: 0,
    burns: 0,
    reclaimableLamports: 0,
    feeLamports: 0,
    netLamports: 0,
  };
  for (const a of accounts) {
    t[a.status] += 1;
    // Without a selection, totals describe the default: empty accounts only.
    const counted = selected ? a.closable && selected.has(a.address) : a.status === "empty";
    if (counted) {
      t.closable += 1;
      t.reclaimableLamports += a.lamports;
      if (a.burn && !mustPreserve(a)) t.burns += 1;
    }
  }
  t.feeLamports = feeFor(t.reclaimableLamports);
  t.netLamports = t.reclaimableLamports - t.feeLamports;
  return t;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Scan a wallet. Progress is reported per completed network step so the UI
 * can show a real progress bar rather than a spinner.
 */
export async function scanWallet(
  connection: Connection,
  owner: PublicKey,
  onProgress?: (p: ScanProgress) => void,
  scope: "dashboard" | "scan" = "dashboard",
  includeExcess = false,
  signal?: AbortSignal,
): Promise<ScanResult> {
  const ownerStr = owner.toBase58();
  const report = (phase: ScanPhase, label: string, fraction: number) =>
    onProgress?.({ phase, label, fraction: Math.min(1, Math.max(0, fraction)) });

  report("token", "Scanning SPL Token accounts", 0.04);
  const spl = await connection.getParsedTokenAccountsByOwner(
    owner,
    { programId: new PublicKey(TOKEN_PROGRAM_ID) },
    "confirmed",
  );

  report("token2022", "Scanning Token-2022 accounts", 0.3);
  const t22 = await connection.getParsedTokenAccountsByOwner(
    owner,
    { programId: new PublicKey(TOKEN_2022_PROGRAM_ID) },
    "confirmed",
  );

  const raws: RawAccount[] = [];
  for (const item of spl.value) {
    const r = readTokenAccount(item, "spl", ownerStr);
    if (r) raws.push(r);
  }
  for (const item of t22.value) {
    const r = readTokenAccount(item, "token2022", ownerStr);
    if (r) raws.push(r);
  }

  const mints = [...new Set(raws.map((r) => r.mint))];
  report("mints", `Reading ${mints.length.toLocaleString("en-US")} token mints`, 0.5);
  // Mint data and the DAS asset sweep (names, known prices, cNFTs) run side by side.
  const [mintData, sweep] = await Promise.all([
    mints.length > 0 ? fetchMints(connection, mints, signal) : Promise.resolve(new Map<string, MintData>()),
    !connection.rpcEndpoint || connection.rpcEndpoint.endsWith("/api/rpc")
      ? null : sweepAssets(connection.rpcEndpoint, ownerStr, raws.length, signal).catch(() => null),
  ]);

  signal?.throwIfAborted();
  report("market", "Fetching prices and token names", 0.75);
  // NFTs: accounts holding exactly 1 of a 0-decimal, supply-1 mint.
  const nftCandidates = raws.filter((r) => {
    const md = mintData.get(r.mint);
    return r.amountRaw === "1" && md?.decimals === 0 && md.supply === "1";
  });
  const nftsP = scope === "dashboard" && nftCandidates.length > 0
    ? fetchNftInfo(connection, nftCandidates.map((r) => ({ mint: r.mint, tokenAccount: r.address, programId: r.programId }))).catch(() => new Map<string, NftInfo>())
    : Promise.resolve(new Map<string, NftInfo>());
  // Compressed NFTs (needs an RPC with the DAS API; silently skipped otherwise).
  const cnftsP = scope === "scan" || connection.rpcEndpoint?.endsWith("/api/rpc") ? [] : fetchCnfts(connection, ownerStr, sweep?.compressed).catch(() => []);
  // pump.fun reward accounts (not token accounts; closed through pump.fun's program).
  const pumpP = fetchPumpRewards(connection, owner).catch(() => []);

  // Names first for empty accounts: they feed the LP name check on what gets
  // closed by default, so they go ahead of price lookups in Jupiter's small
  // rate-limit window. DAS doesn't list zero balances, so Jupiter covers these.
  const meta = new Map<string, TokenMeta>(sweep?.meta ?? []);
  // Fill unused space in the same lookup with held mints for the burn dialog.
  const emptyMints = [...new Set(raws.filter((r) => r.amountRaw === "0" && !meta.has(r.mint)).map((r) => r.mint))];
  if (emptyMints.length < 100) {
    const missing = new Set(raws.filter((r) => r.amountRaw !== "0" && !meta.has(r.mint)).map((r) => r.mint));
    emptyMints.push(...Array.from(missing).slice(0, 100 - emptyMints.length));
  }
  if (emptyMints.length > 0) for (const [k, v] of await fetchTokenMeta(emptyMints, undefined, signal)) meta.set(k, v);

  // Prices: Jupiter for every non-zero balance, within a time budget. SOL rides
  // along in the first request. Where the RPC also has a price we keep the
  // higher one, so a token is never under-valued into the burnable "dust" bucket.
  // Anything still unpriced stays protected.
  const held = [...new Set(raws.filter((r) => r.amountRaw !== "0").map((r) => r.mint))];
  const pricedMints = [WSOL_MINT, ...held];
  const jup = await fetchPrices(pricedMints, undefined, signal);
  const prices = new Map(jup);
  for (const [mint, p] of sweep?.prices ?? []) prices.set(mint, Math.max(p, jup.get(mint) ?? 0));

  // Include unpriced balances so the burn review can identify them too.
  const metaMints = [...new Set(raws.filter((r) => r.amountRaw !== "0" && !meta.has(r.mint)).map((r) => r.mint))];
  if (metaMints.length > 0) for (const [k, v] of await fetchTokenMeta(metaMints, 3_000, signal)) meta.set(k, v);
  const solPriceUsd = prices.get(WSOL_MINT) ?? null;

  report("market", "Looking for NFTs", 0.88);
  signal?.throwIfAborted();
  const [nfts, cnfts, pumpRewards] = await Promise.all([nftsP, cnftsP, pumpP]);

  const accounts: ScannedAccount[] = raws.map((raw) => {
    const m = meta.get(raw.mint);
    const price = prices.get(raw.mint) ?? null;
    const nft = nfts.get(raw.address);
    const pnft = nft?.tokenStandard === TokenStandard.ProgrammableNonFungible;
    const { status, reasons, valueUsd, selectable, swapCandidate } = classify(raw, ownerStr, mintData.get(raw.mint), m ?? (nft && { name: nft.name, symbol: "" }), price, pnft);
    const extra = nft ? nft.sources.reduce((sum: number, x: RentSource) => sum + x.lamports, 0) : 0;
    return {
      kind: nft ? "nft" : "token",
      ...(nft ? { nft } : {}),
      address: raw.address,
      mint: raw.mint,
      program: raw.program,
      programId: raw.programId,
      amountRaw: raw.amountRaw,
      uiAmount: raw.uiAmount,
      decimals: raw.decimals,
      // For NFTs: token account + metadata + edition (+ token record) rent.
      lamports: raw.lamports + extra,
      frozen: raw.frozen,
      closeAuthority: raw.closeAuthority,
      symbol: m?.symbol ?? nft?.name ?? "",
      name: m?.name ?? nft?.name ?? "",
      logo: m?.logo ?? null,
      priceUsd: price,
      valueUsd,
      status,
      swapCandidate,
      reasons,
      // Protected accounts are selectable only by hand (never by default or "Add dust").
      closable: selectable,
      burn: selectable && raw.amountRaw !== "0",
      harvest: !nft && selectable && raw.withheld,
    };
  });

  for (const c of cnfts) {
    accounts.push({
      kind: "cnft",
      cnft: c.info,
      address: c.id,
      mint: c.id,
      program: "spl",
      programId: "",
      amountRaw: "1",
      uiAmount: 1,
      decimals: 0,
      lamports: 0,
      frozen: false,
      closeAuthority: null,
      symbol: c.name,
      name: c.name,
      logo: c.image,
      priceUsd: null,
      valueUsd: null,
      status: "protected",
      reasons: ["Compressed NFT — no rent to reclaim"],
      closable: true,
      burn: true,
      harvest: false,
    });
  }

  for (const p of pumpRewards) {
    const ok = p.reasons.length === 0;
    accounts.push({
      kind: "pump",
      pump: p.info,
      address: p.address,
      mint: p.info.programId,
      program: "spl",
      programId: p.info.programId,
      amountRaw: "0",
      uiAmount: 0,
      decimals: 0,
      lamports: p.lamports - (p.info.cashbackLamports ?? 0),
      frozen: false,
      closeAuthority: null,
      symbol: `${p.info.programId === PUMP_AMM_PROGRAM_ID ? "PumpSwap" : "Pump.fun"} ${ok ? "account rent" : "reward account"}`,
      name: `${p.info.label} reward account`,
      logo: p.info.programId === PUMP_AMM_PROGRAM_ID ? "/protocols/pumpswap.png" : "/protocols/pump.webp",
      priceUsd: null,
      valueUsd: ok ? 0 : null,
      // Nothing left to claim in it: as empty as an empty token account.
      status: ok ? "empty" : "protected",
      reasons: ok ? [] : p.reasons,
      closable: ok,
      burn: false,
      harvest: false,
    });
  }

  // Preserve the Burn filter as an entry point, but route priced balances to swap review.
  for (const account of accounts) {
    if (protectedDomain(account)) {
      account.status = "protected";
      account.burn = account.closable = account.swapCandidate = false;
      account.reasons = ["Protected .sol domain"];
      continue;
    }
    if (!mustPreserve(account) || !account.closable) continue;
    if (eligible(account)) {
      account.burn = false;
      account.reasons = ["Swap to SOL and return the rent"];
    } else {
      account.closable = false;
      account.burn = false;
      account.status = "protected";
      account.reasons.unshift("Swap unsupported. Balance kept safe.");
    }
  }

  // Stable order: closable first (largest rent first), then the rest by value.
  const rank: Record<AccountStatus, number> = { empty: 0, dust: 1, protected: 2 };
  accounts.sort((a, b) => rank[a.status] - rank[b.status] || b.lamports - a.lamports || (b.valueUsd ?? 0) - (a.valueUsd ?? 0));

  let stranded: Stranded | undefined;
  if (includeExcess) {
    report("excess", "Checking for stranded SOL", 0.9);
    const empty = new Set(accounts.filter((a) => a.status === "empty").map((a) => a.address));
    const candidates: Candidate[] = [];
    for (const raw of raws) {
      if (raw.native) continue;
      candidates.push({ kind: "Token account", address: raw.address, balance: raw.lamports,
        space: raw.space, inRent: empty.has(raw.address) });
    }
    for (const [address, mint] of mintData) {
      if (mint.mintAuthority === ownerStr && address !== ownerStr) {
        candidates.push({ kind: "Mint", address, balance: mint.balance, space: mint.space, inRent: false });
      }
    }
    stranded = await findExcess(connection, candidates);
  }
  report("done", "Scan complete", 1);
  return { owner: ownerStr, accounts, stranded, totals: computeTotals(accounts), solPriceUsd, scannedAt: Date.now() };
}
