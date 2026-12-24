import { type AccountInfo, ComputeBudgetProgram, type Connection, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction,
  getAssociatedTokenAddressSync, getMemoTransfer, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackAccount, unpackMint,
} from "@solana/spl-token";
import { FEE_WALLET, WSOL_MINT } from "../config";
import { accounts, type Balance, RAY, type Result, rewardSymbol, USDC } from "./balances";
import { parseAddress } from "../address";
import { referralAmount, referralKey, type ReviewReferral, solFeeTransfers } from "../feeSplit";
import { reviewBudget, sizeIssue } from "../walletBudget";
import { rewardFeeFor } from "../cleanup";
import { splitReward } from "./totals";
import { type Action, requireCheck } from "./transaction";

const treasury = new PublicKey(FEE_WALLET);
const programs = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];

// Separate, treasury-only transaction. Never add setup to a customer's claim.
export async function setupRewardAccounts(connection: Connection, payer: PublicKey, custom = ""): Promise<Action> {
  requireCheck(payer.equals(treasury), "Connect the SolCleanup fee wallet to set up receiving accounts.");
  const keys = custom.trim() ? [custom.trim()] : [USDC, RAY, WSOL_MINT];
  const mints = keys.map((key) => {
    const mint = parseAddress(key);
    requireCheck(mint, "Enter a valid token mint address.");
    return mint;
  });
  const infos = await connection.getMultipleAccountsInfo(mints, "confirmed");
  const targets = mints.map((mint, i) => {
    const info = infos[i];
    requireCheck(info && programs.some((p) => p.equals(info.owner)) && unpackMint(mint, info, info.owner).isInitialized,
      "Couldn’t verify this token mint.");
    const program = info.owner;
    return { mint, program, address: getAssociatedTokenAddressSync(mint, treasury, false, program) };
  });
  const existing = await connection.getMultipleAccountsInfo(targets.map((t) => t.address), "confirmed");
  const missing = targets.filter(({ mint, program, address }, i) => {
    if (existing[i] === null) return true;
    requireCheck(canReceive(mint, program, address, existing[i]), "An existing receiving account is unavailable.");
    return false;
  });
  requireCheck(missing.length, "These receiving accounts are already set up.");
  return {
    title: "Open reward fee accounts",
    details: [["Owner and payer", FEE_WALLET], ...missing.map(({ mint, address }): [string, string] =>
      [rewardSymbol(mint.toBase58()) + " account", address.toBase58()]), ["Cost", "Account deposits and network fee"]],
    // Phantom can add priority instructions when signing an unbudgeted
    // message. Set both before simulation so the reviewed cost stays fixed.
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 150_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }),
      ...missing.map(({ mint, address, program }) =>
        createAssociatedTokenAccountIdempotentInstruction(treasury, address, treasury, mint, program)),
    ],
    recheck: async () => { requireCheck(payer.equals(treasury)); },
  };
}

function canReceive(mint: PublicKey, program: PublicKey, address: PublicKey, info?: AccountInfo<Buffer> | null, recipient = treasury) {
  if (!info || !info.owner.equals(program) || info.data.length < 165) return false;
  try {
    const account = unpackAccount(address, info, program);
    return account.owner.equals(recipient) && account.mint.equals(mint) && account.isInitialized && !account.isFrozen &&
      !getMemoTransfer(account)?.requireIncomingTransferMemos;
  } catch {
    return false;
  }
}

// Never make a claimant pay to open a SolCleanup account. Keep the gross
// discovery visible even when a payout cannot currently be selected.
export async function checkRewardDestinations(connection: Connection, result: Result): Promise<Result> {
  const mints = new Set(result.items.flatMap((item) =>
    item.mint && item.raw && rewardFeeFor(item.raw) > 0n ? [item.mint] : []));
  if (!mints.size) return result;
  const targets = [...mints].flatMap((key) => {
    const mint = new PublicKey(key);
    return programs.map((program) => ({ mint, program, address: getAssociatedTokenAddressSync(mint, treasury, false, program) }));
  });
  const infos = await accounts(connection, targets.map((t) => t.address.toBase58())).catch(() => null);
  for (const { mint, program, address } of targets) {
    if (canReceive(mint, program, address, infos?.get(address.toBase58()))) mints.delete(mint.toBase58());
  }
  if (!mints.size) return result;
  return {
    ...result,
    warning: [result.warning, "Some claims are paused because SolCleanup couldn’t verify its fee account. You can still claim other rewards."].filter(Boolean).join(" "),
    items: result.items.map((i) => i.mint && mints.has(i.mint) && i.raw && rewardFeeFor(i.raw) > 0n ? { ...i, feeUnavailable: true } : i),
  };
}

// Apply only to reviewed protocol payouts, never to a full token balance, deposit
// or a stake withdrawal. Discovery and its gross simulations stay fee-free.
export async function applyRewardFees(connection: Connection, owner: PublicKey, claim: Action, items: Balance[], referral?: ReviewReferral): Promise<Action> {
  requireCheck(items.length && !claim.rewardFees && !claim.expires && !claim.kind);
  const payouts = items.map(splitReward);
  const action: Action = {
    ...claim, instructions: [...claim.instructions], details: [...claim.details],
    credits: claim.credits?.map((c) => ({ ...c })), rewardFees: payouts.map((p) => p.fee),
  };
  if (items[0]!.lamports !== undefined) {
    const { fee, net } = payouts[0]!;
    requireCheck(items.length === 1 && !fee.mint && !action.credits?.length && action.minimumGain === items[0]!.lamports &&
      net.lamports && net.lamports > 0n && fee.lamports !== undefined);
    action.minimumGain = net.lamports;
    const payment = solFeeTransfers(owner, fee.lamports, referral);
    action.instructions.push(...payment.transfers);
    action.referralCode = payment.referralCode;
    return action;
  }

  // The claim builder derives the user's receiving accounts from the mint
  // programs. Confirm each one and derive the matching fee account locally.
  const seen = new Set<string>();
  const transfers = payouts.flatMap(({ fee, net }, index) => {
    requireCheck(net.mint && !seen.has(net.mint) && net.raw && net.raw > 0n && fee.raw !== undefined);
    seen.add(net.mint);
    const credit = action.credits?.find((c) => c.mint.toBase58() === net.mint);
    requireCheck(credit && (credit.minimum === undefined || credit.minimum === items[index]!.raw));
    credit.minimum = net.raw;
    action.details.push(["Net reward", net.amount]);
    if (fee.raw === 0n) return [];
    const { address, mint } = credit;
    const program = programs.find((id) =>
      getAssociatedTokenAddressSync(mint, owner, false, id).equals(address));
    requireCheck(program && net.decimals !== undefined, "Couldn’t verify the reward token. Rescan before claiming.");
    const recipient = getAssociatedTokenAddressSync(mint, treasury, false, program);
    return [{ address, mint, program, recipient, amount: fee.raw, decimals: net.decimals }];
  });
  if (!transfers.length) return action;
  // In-kind rewards can only pay existing, verified token accounts. Never
  // charge the claimant for creating a referrer ATA or count tokens as SOL.
  const ref = referralKey(owner, referral);
  const atas = ref ? transfers.map(t => getAssociatedTokenAddressSync(t.mint, ref, false, t.program)) : [];
  const destinations = await connection.getMultipleAccountsInfo([...transfers.map(t => t.recipient), ...atas], "confirmed");
  const normal = [...action.instructions];
  const split = [...action.instructions];
  for (const [i, { address, mint, program, recipient, amount, decimals }] of transfers.entries()) {
    const info = destinations[i];
    const message = "SolCleanup cannot receive " + rewardSymbol(mint.toBase58()) +
      " yet. Deselect this reward to continue with other claims.";
    requireCheck(canReceive(mint, program, recipient, info), message);
    const send = (to: PublicKey, raw: bigint) =>
      createTransferCheckedInstruction(address, mint, to, owner, raw, decimals, [], program);
    normal.push(send(recipient, amount));
    const ata = atas[i];
    const share = referral ? referralAmount(amount, referral.shareBps) : 0n;
    if (ref && ata && share && canReceive(mint, program, ata, destinations[i + transfers.length], ref)) {
      split.push(send(recipient, amount - share), send(ata, share));
    } else split.push(send(recipient, amount));
  }
  action.instructions = normal;
  if (split.length > normal.length) {
    const message = new TransactionMessage({ payerKey: owner, recentBlockhash: PublicKey.default.toBase58(),
      instructions: reviewBudget(split) }).compileToV0Message(action.tables);
    if (!sizeIssue(new VersionedTransaction(message))) action.instructions = split;
  }
  return action;
}
