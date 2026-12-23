import { PublicKey } from "@solana/web3.js";
import { FEE_PERCENT_LABEL, SWAP_PERCENT_LABEL, LAMPORTS_PER_SIGNATURE, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@/lib/config";
import { PUMP_AMM_PROGRAM_ID, PUMP_PROGRAM_ID } from "@/lib/pump";
import { computeTotals, feeFor, type ScannedAccount } from "@/lib/scan";
import { earnings, splitReward } from "@/lib/discover/totals";
import { rewardRows, type RewardRow } from "@/lib/discover/selection";
import type { Results } from "@/lib/discover";
import { recoveryQuote, type Stranded } from "@/lib/excess";
import { swapFeeFor } from "@/lib/cleanup";
import { units } from "@/lib/discover/balances";
import type { ReviewStep } from "@/lib/discover/prepareReview";
import { sol } from "@/lib/discover/transaction";

const cashback = 663_825;
const address = (id: number) => new PublicKey(new Uint8Array(32).fill(id)).toBase58();

function token(id: number, symbol: string, lamports: number, logo: string | null, raw = 0): ScannedAccount {
  const burn = raw > 0;
  const modern = id <= 3;
  return {
    address: address(id), mint: address(id + 10), kind: "token",
    program: modern ? "token2022" : "spl", programId: modern ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID,
    symbol, name: symbol, lamports, logo, amountRaw: String(raw), uiAmount: raw / 1e6, decimals: 6,
    status: burn ? "protected" : "empty", burn, reasons: burn ? ["No price found"] : [],
    frozen: false, harvest: false, closable: true, closeAuthority: null, priceUsd: null, valueUsd: null,
  };
}

const pump: ScannedAccount = {
  ...token(6, "Pump.fun account rent", 682_375, "/protocols/pump.webp"),
  kind: "pump", programId: PUMP_PROGRAM_ID,
  pump: { label: "pump.fun", programId: PUMP_PROGRAM_ID, cashbackLamports: cashback },
};
const accounts: ScannedAccount[] = [
  token(1, "PUMP", 2_039_280, "/protocols/pump.webp"),
  token(2, "ORCA", 2_039_280, "/protocols/orca.png"),
  token(3, "RAY", 2_039_280, "/protocols/raydium.png"),
  token(4, "KMNO", 1_488_440, "/protocols/kamino.png"),
  token(5, "MET", 1_488_440, "/protocols/meteora.png"),
  pump,
  {
    ...token(7, "PumpSwap account rent", 1_346_200, "/protocols/pumpswap.png"),
    kind: "pump", programId: PUMP_AMM_PROGRAM_ID, pump: { label: "PumpSwap", programId: PUMP_AMM_PROGRAM_ID },
  },
  token(8, "GNOMO", 2_039_280, null, 24_386_184_609),
  token(9, "POPE", 2_039_280, null, 138_320_853),
];
const solPriceUsd = 60;

function priced(id: number, symbol: string, amount: number, valueUsd: number, logo: string): ScannedAccount {
  return {
    ...token(id, symbol, 2_039_280, "/protocols/" + logo, Math.round(amount * 1e6)),
    burn: false, swapCandidate: true, status: valueUsd < 2 ? "dust" : "protected",
    valueUsd, priceUsd: valueUsd / amount, reasons: [],
  };
}

// Keep the original burn demo selected. Priced balances and additional payouts are opt-in.
const allAccounts = [...accounts,
  priced(30, "PUMP", 40, 0.08, "pump.webp"),
  priced(31, "KMNO", 1.25, 0.05, "kamino.png"),
  priced(32, "MET", 0.2, 0.06, "meteora.png"),
  priced(33, "ORCA", 2, 3.60, "orca.png"),
  priced(34, "RAY", 6.25, 7.50, "raydium.png"),
];

const payouts: Record<typeof earnings[number] | "stake", [string, number]> = {
  pump: ["Pump.fun cashback", cashback],
  swap: ["PumpSwap rewards", 421_000],
  fees: ["Orca trading fees", 830_000],
  lp: ["Orca liquidity rewards", 195_000],
  raydium: ["Raydium CLMM", 4_350_000],
  farm: ["Raydium farms", 1_220_000],
  damm: ["Meteora DAMM v2", 2_040_000],
  dlmm: ["Meteora DLMM", 3_500_000],
  kamino: ["Kamino farms", 1_500_000],
  pumpCreator: ["Pump.fun creator fees", 712_000],
  swapCreator: ["PumpSwap creator fees", 837_000],
  launchLab: ["Raydium LaunchLab", 940_000],
  stake: ["Inactive stake", 120_000_000],
};
const rewards: Results = {};
[...earnings, "stake" as const].forEach((source, index) => {
  const [label, amount] = payouts[source];
  rewards[source] = { items: [{
    label, account: source === "pump" ? pump.address : address(50 + index),
    lamports: BigInt(amount), amount: sol(amount),
  }] };
});

const stranded: Stranded = {
  partial: false,
  items: [
    { kind: "Token account", address: accounts[0]!.address, space: 165, balance: accounts[0]!.lamports, excess: 1_284_805, inRent: true },
    { kind: "Mint", address: address(70), space: 82, balance: 6_462_000, excess: 5_000_000, inRent: false },
  ],
};

export const sampleScan = {
  status: "done" as const,
  selected: new Set([...accounts.map((a) => a.address), ...rewardRows(rewards).filter((r) => r.source === "pump").map((r) => r.id)]),
  result: {
    owner: PublicKey.default.toBase58(), accounts: allAccounts, totals: computeTotals(allAccounts), solPriceUsd, scannedAt: 0, stranded,
  },
  rewards,
};

// Display data only. Even accidental use as a live job cannot build a transaction.
async function unavailable(): Promise<never> {
  throw new Error("Sample claims cannot be submitted.");
}

function preview(title: string, details: [string, string][], gain: number, signatures = 1): ReviewStep {
  const fee = signatures * LAMPORTS_PER_SIGNATURE;
  return {
    jobs: [{ label: title, build: unavailable }],
    preview: { change: gain - fee, fee, action: { title, details, instructions: [], recheck: unavailable } },
  };
}

export function sampleRecovery(item: Stranded["items"][number]) {
  const { fee, net } = recoveryQuote(item.excess);
  const step = preview("Recover stranded SOL", [
    ["Excess SOL", sol(item.excess)],
    ["Rent left in account", sol(item.balance - item.excess)], [item.kind, item.address],
  ], Number(net));
  step.preview.action.feeDetails = [["Stranded SOL · " + FEE_PERCENT_LABEL, sol(fee)]];
  return step;
}

function sampleSwap(a: ScannedAccount) {
  // Fixed local quotes. No Jupiter request or transaction signer is needed.
  const quote = BigInt(Math.floor(a.valueUsd! * 1e9 / solPriceUsd));
  const minimum = quote * 9950n / 10000n;
  const swapFee = swapFeeFor(minimum);
  const rentFee = feeFor(a.lamports);
  const gain = minimum - swapFee + BigInt(a.lamports - rentFee);
  const step = preview("Swap " + a.symbol + " for SOL", [
    ["Sell entire balance", units(BigInt(a.amountRaw), a.decimals) + " " + a.symbol],
    ["Sample quote", sol(quote)], ["Minimum swap · 0.5% slippage", sol(minimum)],
    ["Rent returned", sol(a.lamports - rentFee)],
  ], Number(gain), 2);
  step.preview.action.feeDetails = [["Swap fee · " + SWAP_PERCENT_LABEL, sol(swapFee)], ["Rent fee · " + FEE_PERCENT_LABEL, sol(rentFee)]];
  // The shared preview and receipt identify swap quotes by their validity window.
  step.preview.action.expires = Number.MAX_SAFE_INTEGER;
  step.preview.action.minimumGain = gain;
  step.preview.action.swapRentLamports = a.lamports - rentFee;
  return step;
}

export function sampleSteps(closes: ScannedAccount[], swaps: ScannedAccount[], chosen: RewardRow[]): ReviewStep[] {
  const steps: ReviewStep[] = [];
  const reward = chosen.some((r) => r.source === "pump") ? cashback : 0;
  if (reward || closes.length) {
    const rent = closes.reduce((sum, a) => sum + a.lamports, 0);
    const details: [string, string][] = [];
    if (reward) details.push(["Pump.fun cashback", sol(reward)]);
    if (closes.length) details.push(["Accounts to close", String(closes.length)], ["Rent", sol(rent)]);
    const title = reward ? "Pump.fun cashback" + (closes.length ? " and rent" : "") : "Reclaim rent";
    const payout = reward ? splitReward({ label: "Pump.fun cashback", amount: sol(reward), lamports: BigInt(reward) }) : null;
    const step = preview(title, details, rent - feeFor(rent) + Number(payout?.net.lamports ?? 0n));
    if (payout) step.preview.action.rewardFees = [payout.fee];
    step.jobs = [
      ...(reward ? [{ label: "Pump.fun cashback", nativeCashback: true, build: unavailable }] : []),
      ...(closes.length ? [{ label: "Reclaim rent", accounts: closes, build: unavailable }] : []),
    ];
    step.preview.action.rentFee = feeFor(rent);
    steps.push(step);
  }
  for (const row of chosen) {
    if (row.source !== "pump") steps.push(samplePayout(row.source));
  }
  return [...steps, ...swaps.map(sampleSwap)];
}

export function samplePayout(source: keyof typeof payouts) {
  const [label, amount] = payouts[source];
  if (source === "stake") return preview(label, [[label, sol(amount)]], amount);
  const { fee, net } = splitReward({ label, amount: sol(amount), lamports: BigInt(amount) });
  const step = preview(label, [[label, sol(amount)]], Number(net.lamports));
  step.preview.action.rewardFees = [fee];
  return step;
}
