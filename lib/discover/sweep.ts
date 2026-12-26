import {
  type Connection, Keypair, PublicKey, ComputeBudgetProgram, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountInstruction, createCloseAccountInstruction, createTransferCheckedInstruction,
  ExtensionType, getAssociatedTokenAddressSync, getExtensionTypes, getAccountLen, getAccountTypeOfMintType,
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, unpackAccount, unpackMint,
} from "@solana/spl-token";
import { FEE_WALLET, FEE_PERCENT_LABEL, SWAP_BPS, SWAP_PERCENT_LABEL, WSOL_MINT } from "../config";
import { referralKey, type ReviewReferral, solFeeTransfers } from "../feeSplit";
import { feeFor, type ScannedAccount } from "../scan";
import { eligible, swapFeeFor } from "../cleanup";
import { shortAddress } from "../format";
import { reviewBudget, sizeIssue } from "../walletBudget";
import type { Job } from "./review";
import { u64, units } from "./balances";
import { type Action, requireCheck, ReviewError, sol } from "./transaction";

const jupiter = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const wsol = new PublicKey(WSOL_MINT);
const feeWallet = new PublicKey(FEE_WALLET);
const feeAta = getAssociatedTokenAddressSync(wsol, feeWallet);
const slippage = 50;
const supportedExtensions = new Set([
  ExtensionType.MintCloseAuthority, ExtensionType.MetadataPointer, ExtensionType.TokenMetadata,
]);

type Route = {
  inputMint: string; outputMint: string; inAmount: string; outAmount: string; otherAmountThreshold: string;
  swapMode: string; slippageBps: number; priceImpactPct: string;
  swapInstruction: { programId: string; data: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[] };
  addressesByLookupTableAddress: Record<string, string[]>;
};

// Only quote availability failures can leave an individual swap out of review.
// Account changes, invalid instructions and failed simulations still stop the review.
export class SwapUnavailable extends ReviewError {}

async function requestRoute(params: URLSearchParams, signal: AbortSignal, allowUnfiltered = true): Promise<Route> {
  for (;;) {
    let response: Response;
    try {
      response = await fetch("https://api.jup.ag/swap/v2/build?" + params, { cache: "no-store", signal });
    } catch {
      throw new SwapUnavailable(signal.aborted ? "Jupiter timed out." : "Couldn’t reach Jupiter.");
    }
    if (response.ok) return response.json();
    if (response.status === 429) throw new SwapUnavailable("Jupiter is busy. Try again in a moment.");
    if (response.status >= 500) throw new SwapUnavailable("Jupiter is temporarily unavailable.");
    const body = await response.json().catch(() => null);
    const reason = [body?.error, body?.errorCode, body?.message].filter(s => typeof s === "string").join(" ");
    if (/not[ _]tradable/i.test(reason)) throw new SwapUnavailable("Jupiter doesn’t support this token right now.");
    if (/no[ _]routes?[ _]found|could[ _]not[ _]find[ _]any[ _]route/i.test(reason)) {
      // The build endpoint sizes its own setup instructions. We replace them,
      // so try once without its compact-route filters and measure our actual tx.
      if (allowUnfiltered && params.has("maxBytes")) {
        params.delete("maxBytes");
        params.delete("maxAccounts");
        continue;
      }
      throw new SwapUnavailable("Jupiter found no route for this balance.");
    }
    throw new SwapUnavailable(`Jupiter rejected the quote request (HTTP ${response.status}).`);
  }
}

export function swapJobs(connection: Connection, owner: PublicKey, rows: ScannedAccount[], price: number | null): Job[] {
  return rows.map((swap) => ({
    label: swap.symbol || shortAddress(swap.mint), swap,
    build: ref => sweep(connection, owner, swap, price, ref),
  }));
}

// Accept only exact-input RouteV2. Do not execute Jupiter's setup, cleanup, tip or other instructions.
// Jupiter receives a fresh isolated authority. It never gets the wallet signer or its source account.
export function validateRoute(route: Route, a: ScannedAccount, owner: PublicKey, trader: PublicKey, nativeFee: boolean) {
  const input = new PublicKey(a.mint);
  const program = new PublicKey(a.programId);
  const source = getAssociatedTokenAddressSync(input, trader, false, program);
  const output = getAssociatedTokenAddressSync(wsol, trader);
  const swap = route.swapInstruction;
  const message = "Jupiter returned an unsupported route. Try a different quote.";
  requireCheck(route.inputMint === a.mint && route.outputMint === WSOL_MINT && route.inAmount === a.amountRaw &&
    route.slippageBps === slippage && route.swapMode === "ExactIn" && swap.programId === jupiter.toBase58(), message);
  const data = Buffer.from(swap.data, "base64");
  const out = BigInt(route.outAmount);
  const minimum = out * BigInt(10_000 - slippage) / 10_000n;
  requireCheck(minimum > 0n && BigInt(route.otherAmountThreshold) >= minimum &&
    BigInt(route.otherAmountThreshold) <= minimum + 1n && Math.abs(Number(route.priceImpactPct)) <= 0.05,
    "No safe quote within the price impact limit.");
  requireCheck(data.length >= 34 && data.subarray(0, 8).toString("hex") === "bb64facc31c4af14" &&
    u64(data, 8) === BigInt(a.amountRaw) && u64(data, 16) === out && data.readUInt16LE(24) === slippage &&
    data.readUInt16LE(26) === (nativeFee ? 0 : SWAP_BPS) && data.readUInt16LE(28) === 0, message);
  const keys = swap.accounts.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable }));
  const expected = [trader, source, output, input, wsol, program, TOKEN_PROGRAM_ID, jupiter,
    PublicKey.findProgramAddressSync([Buffer.from("__event_authority")], jupiter)[0], jupiter];
  if (!nativeFee) expected.push(feeAta);
  requireCheck(expected.every((key, i) => keys[i]?.pubkey.equals(key)) && keys[0]?.isSigner &&
    keys[1]?.isWritable && keys[2]?.isWritable && keys.every((k) =>
      (!k.isSigner || k.pubkey.equals(trader)) && !k.pubkey.equals(owner) && k.pubkey.toBase58() !== a.address), message);
  return { swap: new TransactionInstruction({ programId: jupiter, keys, data }), source, output, minimum, out };
}

export async function sweep(connection: Connection, owner: PublicKey, a: ScannedAccount, solPrice: number | null, referral?: ReviewReferral): Promise<Action> {
  requireCheck(eligible(a) && Number.isSafeInteger(a.lamports), "This balance cannot be swapped. It will stay in your wallet.");
  const program = new PublicKey(a.programId);
  requireCheck(program.equals(TOKEN_PROGRAM_ID) || program.equals(TOKEN_2022_PROGRAM_ID));
  const input = new PublicKey(a.mint);
  const account = new PublicKey(a.address);
  const raw = BigInt(a.amountRaw);
  // Jupiter accepts one platform destination. On referred routes request
  // zero platform bps and split the native SOL fee after unwrapping instead.
  const referred = !!referralKey(owner, referral);
  const read = async () => {
    const [sourceInfo, mintInfo, feeInfo] = await connection.getMultipleAccountsInfo([account, input, feeAta], "confirmed");
    requireCheck(sourceInfo && mintInfo && sourceInfo.lamports === a.lamports);
    const token = unpackAccount(account, sourceInfo, program);
    const mint = unpackMint(input, mintInfo, program);
    requireCheck(token.owner.equals(owner) && token.mint.equals(input) && token.isInitialized && !token.isFrozen &&
      token.amount === raw && (!token.closeAuthority || token.closeAuthority.equals(owner)) && mint.decimals === a.decimals);
    requireCheck(getExtensionTypes(mint.tlvData).every((ext) => supportedExtensions.has(ext)),
      "This token uses extensions that Sweep & Swap cannot safely handle.");
    if (feeInfo && !referred) {
      const vault = unpackAccount(feeAta, feeInfo);
      requireCheck(vault.owner.equals(feeWallet) && vault.mint.equals(wsol) && !vault.isFrozen && vault.isInitialized);
    }
    return { nativeFee: referred || !feeInfo, size: program.equals(TOKEN_PROGRAM_ID) ? 165 : getAccountLen([ExtensionType.ImmutableOwner, ...getExtensionTypes(mint.tlvData).map(getAccountTypeOfMintType)]) };
  };
  const { nativeFee, size } = await read();
  const signer = Keypair.generate();
  const trader = signer.publicKey;
  const params = new URLSearchParams({
    inputMint: a.mint, outputMint: WSOL_MINT, amount: a.amountRaw, taker: trader.toBase58(),
    slippageBps: String(slippage), wrapAndUnwrapSol: "false", maxAccounts: "32", maxBytes: referred ? "801" : "850",
    ...(!nativeFee ? { platformFeeBps: String(SWAP_BPS), feeAccount: feeAta.toBase58() } : {}),
  });
  const expires = Date.now() + 90_000;
  const rentFee = feeFor(a.lamports);
  const swapRentLamports = a.lamports - rentFee;
  const closeCount = 3;
  const signal = AbortSignal.timeout(12_000);
  async function build(compact: boolean): Promise<Action> {
    const route = await requestRoute(params, signal, !compact);
    const { swap, source, output, minimum, out } = validateRoute(route, a, owner, trader, nativeFee);
    if (solPrice && a.valueUsd) requireCheck(Number(minimum) / 1e9 * solPrice >= a.valueUsd * 0.9,
      "This quote is too far below the scanned value.");
    const lookup = Object.keys(route.addressesByLookupTableAddress ?? {});
    requireCheck(lookup.length <= 8);
    const tables = await Promise.all(lookup.map(async (key) => {
      const { value } = await connection.getAddressLookupTable(new PublicKey(key), { commitment: "confirmed" });
      requireCheck(value && value.isActive(), "This route expired. Try again.");
      return value;
    }));
    const swapFee = nativeFee ? swapFeeFor(minimum) : 0n;
    const minimumGain = minimum - swapFee + BigInt(swapRentLamports);
    const close = (key: PublicKey, authority: PublicKey, tokenProgram = TOKEN_PROGRAM_ID) =>
      createCloseAccountInstruction(key, owner, authority, [], tokenProgram);
    const { transfers, referralCode } = solFeeTransfers(owner, BigInt(rentFee) + swapFee, referral);
    const instructions = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }),
      createAssociatedTokenAccountInstruction(owner, source, trader, input, program),
      createAssociatedTokenAccountInstruction(owner, output, trader, wsol),
      createTransferCheckedInstruction(account, input, source, owner, raw, a.decimals, [], program),
      swap,
      close(source, trader, program), close(output, trader), close(account, owner, program),
      ...transfers,
    ];
    const msg = new TransactionMessage({ payerKey: owner, recentBlockhash: PublicKey.default.toBase58(),
      instructions: reviewBudget(instructions) }).compileToV0Message(tables);
    if (sizeIssue(new VersionedTransaction(msg), closeCount)) {
      // Jupiter sizes its own setup. Our temporary signer and three closes
      // can push a valid quote past the wallet budget. Retry once before review.
      if (compact || !params.has("maxBytes")) throw new SwapUnavailable("This route is too large for wallet checks.");
      params.set("maxAccounts", "20");
      params.set("maxBytes", referred ? "711" : "760");
      return build(true);
    }
    const deposit = await connection.getMinimumBalanceForRentExemption(165, "confirmed") +
      await connection.getMinimumBalanceForRentExemption(size, "confirmed");
    return {
      title: "Swap " + (a.symbol || shortAddress(a.mint)) + " for SOL", swapRentLamports, signer, tables, instructions, minimumGain, expires,
      closeCount, referralCode,
      recheck: async () => { requireCheck((await read()).nativeFee === nativeFee); },
      details: [
        ["Sell entire balance", units(raw, a.decimals) + " " + (a.symbol || shortAddress(a.mint))],
        ["Token mint", a.mint], ["Source to close", shortAddress(a.address)],
        ["Quoted swap", sol(out)], ["Minimum swap · 0.5% slippage", sol(minimum)],
        ["Account rent", sol(a.lamports)],
        ["Temporary deposit · returned", sol(deposit)],
      ],
      feeDetails: [
        ["Swap fee · " + SWAP_PERCENT_LABEL, nativeFee ? sol(swapFee) + " on minimum" : "Included by Jupiter"],
        ["Rent fee · " + FEE_PERCENT_LABEL, sol(rentFee)],
      ],
    };
  }
  return build(false);
}
