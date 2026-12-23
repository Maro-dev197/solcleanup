import { type Connection, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, unpackAccount } from "@solana/spl-token";
import { WSOL_MINT } from "../config";
import { accumulatorAddress, blankPumpAccumulator, nativeCashbackInstruction, PUMP_PROGRAM_ID, PUMP_PROGRAMS, validateAccumulator } from "../pump";
import { keyAt, type Result, tokenBalances, type TokenBalance, u64, units, USDC } from "./balances";

// For an unset user field, verify a native payout using the exact program
// instruction and the wallet-derived PDA. No close, fee transfer or signature.
async function verifyBlankCashback(connection: Connection, owner: PublicKey, reserve: number, amount: number) {
  const pda = accumulatorAddress(owner, PUMP_PROGRAM_ID);
  const [{ blockhash }, balance] = await Promise.all([
    connection.getLatestBlockhash("confirmed"), connection.getBalance(owner, "confirmed"),
  ]);
  const message = new TransactionMessage({ payerKey: owner, recentBlockhash: blockhash,
    instructions: [nativeCashbackInstruction(owner)] }).compileToV0Message();
  const [fee, simulation] = await Promise.all([
    connection.getFeeForMessage(message, "confirmed"),
    connection.simulateTransaction(new VersionedTransaction(message), {
      commitment: "confirmed", sigVerify: false,
      accounts: { encoding: "base64", addresses: [owner.toBase58(), pda.toBase58()] },
    }),
  ]);
  const [recipient, source] = simulation.value.accounts ?? [];
  if (simulation.value.err || !recipient || !source || source.owner !== PUMP_PROGRAM_ID ||
      source.lamports !== reserve || fee.value === null || !Number.isSafeInteger(fee.value) || fee.value < 0 ||
      !Number.isSafeInteger(balance) || !Number.isSafeInteger(recipient.lamports) ||
      recipient.lamports - balance + fee.value !== amount) throw new Error("Unverified Pump.fun cashback");
}

// https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_CASHBACK_README.md
export async function pumpBalances(connection: Connection, owner: PublicKey, swap: boolean): Promise<Result> {
  const program = PUMP_PROGRAMS.find((p) => p.wsolCashbackAccount === swap)!;
  const user = accumulatorAddress(owner, program.id);
  const account = user.toBase58();
  const mint = new PublicKey(swap ? WSOL_MINT : USDC);
  const ata = getAssociatedTokenAddressSync(mint, user, true);
  const global = PublicKey.findProgramAddressSync([Buffer.from("global_volume_accumulator")], new PublicKey(program.id))[0];
  const [info, token, campaign] = await connection.getMultipleAccountsInfo([user, ata, global], "confirmed");
  const result: Result = { items: [] };
  if (!info) return result;
  const data = Buffer.from(info.data);
  const blank = !swap && blankPumpAccumulator(data, info.owner.toBase58());
  if (info.executable || (!blank && validateAccumulator(data, info.owner.toBase58(), owner, program)))
    throw new Error("Invalid accumulator");

  // Earned/claimed counters are historical. Only count funds actually held above rent or in the ATA.
  if (!swap) {
    const rent = await connection.getMinimumBalanceForRentExemption(data.length, "confirmed").catch(() => 0);
    if (!Number.isSafeInteger(rent) || rent <= 0 || !Number.isSafeInteger(info.lamports) || info.lamports < rent)
      result.warning = "Couldn’t verify the SOL above the rent reserve.";
    else if (info.lamports > rent) {
      const amount = info.lamports - rent;
      if (blank) await verifyBlankCashback(connection, owner, rent, amount);
      result.items.push({ label: "Cashback", account, lamports: BigInt(amount), amount: units(BigInt(amount), 9) + " SOL" });
    }
  }
  const tokens: TokenBalance[] = [];
  if (token) {
    const balance = unpackAccount(ata, token);
    if (!balance.owner.equals(user) || !balance.mint.equals(mint) || !balance.isInitialized || balance.isFrozen)
      throw new Error("Invalid cashback account");
    if (balance.amount > 0n && blank) result.warning = "Couldn’t verify the USDC cashback recipient.";
    else if (balance.amount > 0n) tokens.push({ label: "Cashback", raw: balance.amount, account: ata.toBase58(), mint: mint.toBase58() });
  }
  const raw = u64(data, 41);
  if (raw > 0n) {
    if (campaign?.owner.equals(new PublicKey(program.id)) && campaign.data.length >= 64 &&
        campaign.data.subarray(0, 8).equals(Buffer.from([202, 42, 246, 43, 142, 190, 30, 255])) &&
        !keyAt(campaign.data, 32).equals(PublicKey.default)) {
      tokens.push({ label: "Trading incentives", incentive: true, raw, account, mint: keyAt(campaign.data, 32).toBase58() });
    } else {
      result.warning = "Incentives are recorded, but the reward mint couldn’t be verified. Check Pump.fun.";
    }
  } else if (data[40]) {
    result.warning = "Incentives are pending calculation. Scan again after the period ends.";
  }
  result.items.push(...await tokenBalances(connection, tokens));
  return result;
}
