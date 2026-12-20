import { TOKEN_2022_PROGRAM_ID, WSOL_MINT } from "./config";
import { RAY, USDC, units } from "./discover/balances";
import type { Inspection } from "./discover/stranded";
import { shortAddress } from "./format";

// Only publish the mint's address, gross excess and authority status. Never
// cache signing authority addresses or multisig members in the share preview.
export type MintPreview = {
  address: string;
  program: "Token-2022" | "SPL Token";
  excess: number;
  authority: "revoked" | "multisig" | "required";
  symbol: string | null;
};

const known = new Map([[USDC, "USDC"], [RAY, "RAY"], [WSOL_MINT, "wSOL"]]);
export function mintSymbol(address: string, verifiedSymbol?: string) {
  const ticker = known.get(address);
  if (ticker) return ticker;
  if (!verifiedSymbol || !/^[A-Za-z0-9]{1,12}$/.test(verifiedSymbol) || /^(SOL|wSOL|USDC|RAY)$/i.test(verifiedSymbol)) return null;
  return verifiedSymbol;
}

export function summarizeMint(item: Inspection, verifiedSymbol?: string): MintPreview {
  if (item.kind !== "Mint" || !Number.isSafeInteger(item.excess) || item.excess < 0) throw new Error("Invalid mint preview");
  return {
    address: item.address,
    program: item.program === TOKEN_2022_PROGRAM_ID ? "Token-2022" : "SPL Token",
    excess: item.excess,
    authority: !item.authority ? "revoked" : item.multisig ? "multisig" : "required",
    symbol: mintSymbol(item.address, verifiedSymbol),
  };
}

export function mintCopy(mint: MintPreview) {
  const amount = units(BigInt(mint.excess), 9);
  const short = shortAddress(mint.address, 6);
  const name = mint.symbol ? `the ${mint.symbol} mint` : `mint ${short}`;
  const status = mint.excess === 0 ? "No SOL above the rent minimum"
    : mint.authority === "revoked" ? "Mint authority revoked"
    : mint.authority === "multisig" ? "Multisig approval required" : "Mint authority required";
  const title = mint.excess ? `${amount} SOL stranded on ${name}` : `No stranded SOL on ${name}`;
  const note = mint.excess === 0 ? "This mint holds no SOL above its rent minimum."
    : mint.authority === "revoked" ? "The mint authority was revoked. The excess cannot be withdrawn."
    : mint.authority === "multisig" ? "Withdrawing this excess requires multisig approval."
    : "Only the mint authority can withdraw the excess.";
  const description = `${mint.program} · ${short}. ${note} Check any Solana mint without connecting a wallet.`;
  return { amount, short, title, status, description };
}
