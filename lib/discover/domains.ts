import { SNS_REGISTRY, SNS_ROOT, SNS_TOKENIZER } from "../assetPrograms";
import { type Connection, PublicKey } from "@solana/web3.js";

const registry = new PublicKey(SNS_REGISTRY);
const root = new PublicKey(SNS_ROOT);
const reverse = new PublicKey("33m47vH6Eav6jr5Ry86XjhRft2jRBLDnDgPSHoquXi2Z");
const tokenizer = new PublicKey(SNS_TOKENIZER);

async function nameKey(label: string, nameClass: PublicKey, parent: PublicKey) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("SPL Name Service" + label));
  return PublicKey.findProgramAddressSync([new Uint8Array(hash), nameClass.toBuffer(), parent.toBuffer()], registry)[0];
}

// Direct registrations only. These are deliberately not cleanup assets.
export interface ProtectedDomain { address: string; name?: string }

export async function scanDomains(connection: Connection, owner: PublicKey): Promise<ProtectedDomain[]> {
  const rows = await connection.getProgramAccounts(registry, {
    commitment: "confirmed", dataSlice: { offset: 0, length: 96 },
    filters: [{ memcmp: { offset: 0, bytes: root.toBase58() } }, { memcmp: { offset: 32, bytes: owner.toBase58() } }],
  });
  const header = Buffer.concat([root.toBuffer(), owner.toBuffer(), PublicKey.default.toBuffer()]);
  const domains = rows.filter(({ account }) => !account.executable && account.owner.equals(registry) &&
    account.data.subarray(0, 96).equals(header)).map(r => r.pubkey);
  const result: ProtectedDomain[] = domains.map(address => ({ address: address.toBase58() }));
  for (let start = 0; start < domains.length; start += 100) {
    const slice = domains.slice(start, start + 100);
    const keys = await Promise.all(slice.map(id => nameKey(id.toBase58(), reverse, PublicKey.default)));
    const records = await connection.getMultipleAccountsInfo(keys, "confirmed").catch(() => []);
    await Promise.all(slice.map(async (id, i) => {
      const record = records[i];
      if (!record?.owner.equals(registry) || record.executable) return;
      const { data } = record;
      if (data.length < 101 || !data.subarray(64, 96).equals(reverse.toBuffer())) return;
      const size = data.readUInt32LE(96);
      if (size > 255 || !size || data.length < 100 + size) return;
      const label = data.toString("utf8", 100, 100 + size);
      if (/[.\s\p{Cc}\p{Cf}]/u.test(label)) return;
      if ((await nameKey(label, PublicKey.default, root)).equals(id)) result[start + i]!.name = label + ".sol";
    }));
  }
  return result;
}

// Metadata can be absent. Before any one-of-one SPL burn, check the actual
// tokenizer registry by NFT mint and fail closed when the RPC cannot verify it.
export async function isDomainMint(connection: Connection, mint: string) {
  const matches = await connection.getProgramAccounts(tokenizer, {
    commitment: "confirmed", dataSlice: { offset: 0, length: 0 },
    filters: [{ dataSize: 98 }, { memcmp: { offset: 0, bytes: "3" } }, { memcmp: { offset: 66, bytes: mint } }],
  });
  return matches.length > 0;
}
