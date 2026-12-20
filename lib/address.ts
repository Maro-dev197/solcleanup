import { PublicKey } from "@solana/web3.js";

/** Validate a base58 address string. Returns a PublicKey or null. */
export function parseAddress(input: string): PublicKey | null {
  const trimmed = input.trim();
  if (trimmed.length < 32 || trimmed.length > 44) return null;
  try {
    return new PublicKey(trimmed);
  } catch {
    return null;
  }
}
