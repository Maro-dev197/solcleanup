import type { ParsedMessage } from "@solana/web3.js";
import { FEE_WALLET, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./config";

// Identify sponsored receipts from the actual signed close and fee transfer.
// This also works after a sponsor key rotation or when sponsorship is disabled.
export function claimOwnerIndex(message: ParsedMessage): number {
  const second = message.accountKeys[1];
  if (!second?.signer || !second.writable) return 0;
  const owner = second.pubkey.toBase58();
  const closed = message.instructions.some(ix => "parsed" in ix &&
    [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].includes(ix.programId.toBase58()) &&
    ix.parsed?.type === "closeAccount" && ix.parsed.info?.owner === owner && ix.parsed.info.destination === owner);
  return closed && message.instructions.some(ix => "parsed" in ix && ix.program === "system" &&
    ix.parsed?.type === "transfer" && ix.parsed.info?.source === owner &&
    ix.parsed.info.destination === FEE_WALLET && ix.parsed.info.lamports > 0) ? 1 : 0;
}
