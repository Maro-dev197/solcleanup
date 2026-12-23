/**
 * SolCleanup configuration — the single source of truth for fees, limits and
 * program addresses. Anything that changes what a user pays lives here.
 */

/** Service fee destination. Shown publicly in the footer and before signing. */
export const FEE_WALLET = "HXFZid9dFdTa2ARCf7MktM2xQaw9hguxX1Aoaa9Shamp";

/** Service fee on recovered rent, standalone excess SOL and protocol rewards. */
export const FEE_BPS = 350;
/** Replaces the standard rent fee when SolCleanup sponsors the network fee. */
export const GASLESS_FEE_BPS = 500;
export const GASLESS_FEE_PERCENT_LABEL = `${GASLESS_FEE_BPS / 100}%`;

/** Charged once on swap proceeds, separately from the original account's rent. */
export const SWAP_BPS = 300;
export const SWAP_PERCENT_LABEL = (SWAP_BPS / 100) + "%";
export const SWAP_MIN_USD = 0.08;
export const GROUP_SWAP_MIN_USD = 0.05;
export const SWAP_LIMIT = 20;

/**
 * Referrals: share of the service fee (not extra) paid to the referrer, in
 * basis points of the applicable fee. A second transfer pays that share
 * from the service fee without increasing what the owner pays.
 */
export const REFERRAL_SHARE_BPS = 2500;
/**
 * Highest share the admin panel may give a referrer (approved 2026-12-06):
 * 5000 = 50% of the fee, so SolCleanup always keeps at least half. Each
 * referrer's own rate lives in the database (referrers.share_bps) and is
 * returned with their code; partners "flips" and "sei" are at 4000 (40%).
 */
export const REFERRAL_SHARE_MAX_BPS = 5000;
/** A referrer rate from the server, made safe: a whole number between 0 and the cap. */
export const clampShareBps = (bps: unknown): number =>
  typeof bps === "number" && Number.isFinite(bps) ? Math.max(0, Math.min(REFERRAL_SHARE_MAX_BPS, Math.floor(bps))) : REFERRAL_SHARE_BPS;
/** Referral codes: 3–16 lowercase letters, digits, "_" or "-". Users may pick their own. */
export const REFERRAL_CODE_RE = /^[a-z0-9_-]{3,16}$/;
/** Codes nobody may claim, so no one can pose as the service. */
export const REFERRAL_RESERVED: ReadonlySet<string> = new Set(["solcleanup", "sol-cleanup", "admin", "support", "official", "team", "help", "rewards", "referral"]);
/**
 * Message a wallet signs to change its referral code (checked server-side,
 * valid 10 minutes). It names the site's domain, so a signature collected by
 * a look-alike site is rejected here.
 */
export const referralCodeMessage = (domain: string, wallet: string, code: string, issuedAt: number) =>
  `${domain} wants you to confirm your SolCleanup referral code.\n\nCode: ${code}\nWallet: ${wallet}\nIssued: ${issuedAt}\n\nThis only proves you own the wallet. It costs nothing and moves no funds.`;

/**
 * Notice on /app while some wallets flag this domain. Set to false once the
 * warning is cleared. The notice informs only; it never tells users what to click.
 */
export const SHOW_WALLET_WARNING_NOTICE = false;
/** Public source code and the open appeal, linked from that notice. */
export const REPO_URL = "https://github.com/Maro-design/solcleanup";
export const WALLET_WARNING_APPEAL_URL = "https://github.com/blowfishxyz/blocklist/issues/227";

/**
 * Max "close slots" per transaction. Wallets (Phantom among them) may append
 * their own security instructions before signing, and a transaction packed
 * close to the 1232-byte or compute limit leaves them no room, which triggers
 * a warning. This is only the upper cap: batches are also split by size so
 * Phantom's guard instructions fit (WALLET_GUARD_* below), which in practice
 * means about 12 empty closes per transaction.
 */
export const MAX_CLOSES_PER_TX = 15;

/**
 * Per-transaction budget, in "close slots". An empty account uses 1 slot; a
 * dust account uses BURN_SLOT_COST because it adds a burn instruction and its
 * mint key. Measured: an empty close adds ~39 bytes, a burn + close ~87, so 3
 * slots per burn is conservative: 5 burns (15 slots) = 817 bytes.
 */
export const BURN_SLOT_COST = 3;

/**
 * Bytes always left free in every transaction for instructions a wallet adds
 * before signing. Batches are split so no transaction exceeds 1232 minus this,
 * even with NFT burns, whose Token Metadata instruction is much larger than a close.
 */
export const TX_BYTES_HEADROOM = 256;

/**
 * Phantom adds Lighthouse guard instructions (program L2TExM…) before signing:
 * one ~20-byte assertion per account the transaction closes, one ~26-byte
 * assertion on the wallet, and the Lighthouse program key (32 bytes). Seen on
 * mainnet: 4 closes got 5 assertions (+142 bytes). When they don't fit in 1232
 * bytes Phantom can't guard the transaction and blocks it as "could be
 * malicious". So the room left grows with the number of accounts closed.
 */
export const WALLET_GUARD_BASE_BYTES = 96;
export const WALLET_GUARD_BYTES_PER_CLOSE = 24;

/**
 * Accounts holding a token worth at least this much (USD) are protected and
 * never touched. Below it, a priced balance is "dust": the user may opt in to
 * burn it and close the account.
 */
export const VALUE_THRESHOLD_USD = 2;

/** Program IDs. */
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

/** Base fee per signature, in lamports. */
export const LAMPORTS_PER_SIGNATURE = 5000;

/**
 * Priority fee bounds (micro-lamports per compute unit). The fee is the RPC's
 * "high" estimate when it offers one (Helius getPriorityFeeEstimate), else the
 * PRIORITY_FEE_PERCENTILE of recent fees, kept inside these bounds. A claim
 * transaction uses ~40–50k compute units, so the floor costs ~0.0000005 SOL
 * and the ceiling at most ~0.000025 SOL: small next to the rent it returns,
 * and it decides how fast the transaction lands when the network is busy.
 */
export const PRIORITY_FEE_MIN = 10_000;
export const PRIORITY_FEE_MAX = 500_000;
/** Percentile of recent non-zero prioritization fees to pay. */
export const PRIORITY_FEE_PERCENTILE = 0.75;

/**
 * Compute unit padding applied to the simulated value. The flat part leaves
 * room for instructions a wallet may append before signing (they run inside
 * our compute limit). 20,000 extra units cost at most 0.00001 SOL at the
 * highest priority fee we ever pay, and a few lamports at a typical one.
 */
export const CU_PADDING_RATIO = 1.15;
export const CU_PADDING_FLAT = 20_000;
/**
 * Extra units per closed account for Phantom's Lighthouse guards, which run
 * inside our limit. Measured on mainnet: ~1,500 units per guard, one guard per
 * closed account plus one for the wallet (5 guards = 7,470 units).
 */
export const CU_PADDING_PER_CLOSE = 2_000;
/** Used only while simulating to measure real consumption. */
export const CU_SIMULATION_LIMIT = 1_400_000;

/** Rows per page in the dashboard table. Keeps 500+ account wallets responsive. */
export const PAGE_SIZE = 50;

/**
 * RPC endpoint, from NEXT_PUBLIC_RPC_URL. Without it, development builds use
 * the local /api/rpc proxy (see app/api/rpc/route.ts) and production falls
 * back to the public endpoint, which rejects browser requests — so a real
 * RPC URL is required for deployment.
 */
export const RPC_IS_FALLBACK = !process.env.NEXT_PUBLIC_RPC_URL;

export const RPC_URL = !RPC_IS_FALLBACK
  ? (process.env.NEXT_PUBLIC_RPC_URL as string)
  : "https://api.mainnet-beta.solana.com";

/** Resolve the endpoint in the browser (dev proxy needs the page origin). */
export function resolveRpcUrl(): string {
  if (RPC_IS_FALLBACK && process.env.NODE_ENV !== "production" && typeof window !== "undefined") {
    return `${window.location.origin}/api/rpc`;
  }
  return RPC_URL;
}

/** Third-party read-only APIs (no wallet data beyond public mints is sent). */
export const JUPITER_PRICE_URL = "https://lite-api.jup.ag/price/v3";
export const JUPITER_TOKENS_URL = "https://lite-api.jup.ag/tokens/v2/search";

/** Community and footer links. Empty strings are hidden. */
export const GITHUB_URL = process.env.NEXT_PUBLIC_GITHUB_URL ?? "";
export const X_URL = process.env.NEXT_PUBLIC_X_URL || "https://x.com/solcleanupxyz";
export const DISCORD_URL = process.env.NEXT_PUBLIC_DISCORD_URL || "https://discord.gg/BKNMf6gRj";

export const solscanAccount = (address: string) => `https://solscan.io/account/${address}`;
export const solscanTx = (signature: string) => `https://solscan.io/tx/${signature}`;
export const solscanToken = (mint: string) => `https://solscan.io/token/${mint}`;

/** Fee as a human percentage string, e.g. "3.5%". */
export const FEE_PERCENT_LABEL = `${(FEE_BPS / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
