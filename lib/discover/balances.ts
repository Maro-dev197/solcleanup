import { type AccountInfo, type Connection, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, WSOL_MINT } from "../config";
import { shortAddress } from "../format";

export type Balance = { feeUnavailable?: boolean; harvestId?: string; label: string; amount: string; raw?: bigint; decimals?: number; lamports?: bigint; account?: string; mint?: string; positionMint?: string; rewardIndex?: number; incentive?: boolean };
export type Result = { positionMints?: string[]; items: Balance[]; warning?: string; note?: string; unavailable?: boolean };
export type TokenBalance = { label: string; raw: bigint; account: string; mint: string; positionMint?: string; rewardIndex?: number; incentive?: boolean };

export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const RAY = "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R";
export const rewardSymbol = (mint: string) =>
  mint === WSOL_MINT ? "wSOL" : mint === USDC ? "USDC" : mint === RAY ? "RAY" : shortAddress(mint);

export const u64 = (data: Buffer, offset: number) =>
  new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(offset, true);
export const keyAt = (data: Buffer, offset: number) => new PublicKey(data.subarray(offset, offset + 32));

export function units(raw: bigint, decimals: number) {
  if (decimals === 0) return String(raw);
  const digits = String(raw).padStart(decimals + 1, "0");
  const fraction = digits.slice(-decimals).replace(/0+$/, "");
  return digits.slice(0, -decimals) + (fraction ? "." + fraction : "");
}

export async function accounts(connection: Connection, addresses: string[]) {
  const keys = [...new Set(addresses)];
  const result = new Map<string, AccountInfo<Buffer>>();
  for (let i = 0; i < keys.length; i += 100) {
    const batch = keys.slice(i, i + 100);
    const infos = await connection.getMultipleAccountsInfo(batch.map((k) => new PublicKey(k)), "confirmed");
    infos.forEach((info, index) => {
      if (info) result.set(batch[index]!, info);
    });
  }
  return result;
}

// Only label known mints. A token's self-reported symbol can impersonate a different asset.
export async function tokenBalances(connection: Connection, tokens: TokenBalance[]): Promise<Balance[]> {
  const decimals = new Map([[WSOL_MINT, 9], [USDC, 6], [RAY, 6]]);
  const unknown = tokens.map((t) => t.mint).filter((mint) => !decimals.has(mint));
  const mints = await accounts(connection, unknown).catch(() => null);
  mints?.forEach(({ data, owner }, mint) => {
    if ([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].includes(owner.toBase58()) && data.length >= 82 && data[45] === 1)
      decimals.set(mint, data[44]!);
  });
  return tokens.map(({ label, account, raw, mint, positionMint, rewardIndex, incentive }) => {
    const symbol = rewardSymbol(mint);
    const places = decimals.get(mint);
    const amount = places === undefined ? `${raw} base units of ${symbol}` : `${units(raw, places)} ${symbol}`;
    return { label, account, mint, amount, raw, decimals: places, positionMint, rewardIndex, incentive };
  });
}
