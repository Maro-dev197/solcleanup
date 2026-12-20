import { type Connection, PublicKey, StakeProgram, SYSVAR_CLOCK_PUBKEY, SYSVAR_STAKE_HISTORY_PUBKEY } from "@solana/web3.js";
import { type Result, keyAt, u64, units } from "./balances";

const MAX_EPOCH = (1n << 64n) - 1n;

// A deactivation date alone doesn't prove that the stake has finished cooling down.
// A full cluster cooldown in any intervening epoch is sufficient, even with the
// lower 9% rate. Otherwise skip it rather than anticipate partial withdrawals.
export function cooledDown(deactivation: bigint, epoch: bigint, history?: Buffer) {
  if (deactivation >= epoch || !history || history.length < 8) return false;
  const count = Number(u64(history, 0));
  if (!count || count > 512 || history.length < 8 + count * 32 || u64(history, 8) !== epoch - 1n) return false;
  if (count === 512 && deactivation < epoch - 512n) return true;
  for (let i = 0; i < count; i++) {
    const start = 8 + i * 32;
    const at = u64(history, start);
    if (at < deactivation) break;
    if (at === epoch - 1n - BigInt(i) && u64(history, start + 8) * 9n > u64(history, start + 24) * 100n) return true;
  }
  return false;
}

export async function stakeBalances(connection: Connection, owner: PublicKey): Promise<Result> {
  const stakes = await connection.getProgramAccounts(StakeProgram.programId, {
    commitment: "confirmed",
    filters: [{ dataSize: 200 }, { memcmp: { offset: 44, bytes: owner.toBase58() } }],
  });
  const result: Result = { items: [] };
  if (!stakes.length) return result;
  const [clock, history] = await connection.getMultipleAccountsInfo([SYSVAR_CLOCK_PUBKEY, SYSVAR_STAKE_HISTORY_PUBKEY], "confirmed");
  if (!clock || clock.data.length < 40) throw new Error("Missing clock");
  const epoch = u64(clock.data, 16);
  const now = BigInt.asIntN(64, u64(clock.data, 32));
  for (const { pubkey, account } of stakes) {
    const { data, lamports } = account;
    if (!account.owner.equals(StakeProgram.programId) || data.length !== 200 || !keyAt(data, 44).equals(owner)) continue;
    const state = data.readUInt32LE(0);
    if (state !== 1 && state !== 2) continue;
    if (BigInt.asIntN(64, u64(data, 76)) > now || u64(data, 84) > epoch) continue;
    if (state === 2) {
      const deactivation = u64(data, 172);
      if (deactivation === MAX_EPOCH || deactivation >= epoch) continue;
      if (u64(data, 164) !== deactivation && !cooledDown(deactivation, epoch, history?.data)) {
        result.warning = "Some stake is cooling down or its withdrawal status couldn’t be verified.";
        continue;
      }
    }
    if (!Number.isSafeInteger(lamports)) {
      result.warning = "A large balance couldn’t be read precisely. Check it in your wallet.";
      continue;
    }
    if (lamports > 0) result.items.push({ label: "Inactive stake", lamports: BigInt(lamports), account: pubkey.toBase58(), amount: units(BigInt(lamports), 9) + " SOL" });
  }
  return result;
}
