import type { ParsedMessage } from "@solana/web3.js";
import { FEE_WALLET, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./config";

// Identify sponsored receipts from the signed close or recovery and fee transfer.
// This also works after a sponsor key rotation or when sponsorship is disabled.
export function claimOwnerIndex(message: ParsedMessage): number {
  const second = message.accountKeys[1];
  if (!second?.signer || !second.writable) return 0;
  const owner = second.pubkey.toBase58();
  const recovered = message.instructions.some(ix => {
    if (![TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].includes(ix.programId.toBase58())) return false;
    if (!("parsed" in ix)) return ix.data === "f" && ix.accounts.length === 3 &&
      ix.accounts[1]?.equals(second.pubkey) && ix.accounts[2]?.equals(second.pubkey);
    const info = ix.parsed?.info;
    return info?.destination === owner && ((ix.parsed.type === "closeAccount" && info.owner === owner) ||
      (ix.parsed.type === "withdrawExcessLamports" && info.authority === owner));
  });
  return recovered && message.instructions.some(ix => "parsed" in ix && ix.program === "system" &&
    ix.parsed?.type === "transfer" && ix.parsed.info?.source === owner &&
    ix.parsed.info.destination === FEE_WALLET && ix.parsed.info.lamports > 0) ? 1 : 0;
}
