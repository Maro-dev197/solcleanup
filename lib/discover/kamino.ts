import { type Connection, PublicKey } from "@solana/web3.js";
import { accounts, keyAt, u64 } from "./balances";
import { checkedData, type Discovery, instruction, payout, pda, ro, rw, signer } from "./collect";
import { kaminoId } from "./programs";
import { requireCheck } from "./transaction";

const program = new PublicKey(kaminoId);
const userTag = "48b155f94ca7ba7e";

// Kamino-Finance/farms-sdk: UserState, FarmState, RewardInfo and harvestReward.
// Delegated farms may have multiple distinct user states for the same wallet.
export async function kaminoPositions(connection: Connection, owner: PublicKey, only?: string): Promise<Discovery> {
  const users = await connection.getProgramAccounts(program, { commitment: "confirmed", filters: [
    { dataSize: 920 }, { memcmp: { offset: 48, bytes: owner.toBase58() } },
  ] });
  const result: Discovery = { plans: [] };
  const positions = users.flatMap(({ pubkey, account }) => {
    if (only && pubkey.toBase58() !== only) return [];
    try {
      const data = checkedData(account, program, userTag, 920);
      requireCheck(keyAt(data, 48).equals(owner));
      return [{ pubkey, data, farm: keyAt(data, 16) }];
    } catch { result.incomplete = true; return []; }
  });
  const states = await accounts(connection, positions.map((p) => p.farm.toBase58()));
  for (const { pubkey, data, farm } of positions) {
    try {
      const state = checkedData(states.get(farm.toBase58()), program, "c666d84a3f42a3be", 8336);
      const count = Number(u64(state, 7232));
      requireCheck(count <= 10);
      const config = keyAt(state, 40);
      const authority = keyAt(state, 7288);
      const scope = keyAt(state, 7536);
      const recheck = async () => {
        const fresh = checkedData(await connection.getAccountInfo(pubkey, "confirmed"), program, userTag, 920);
        requireCheck(keyAt(fresh, 48).equals(owner) && keyAt(fresh, 16).equals(farm));
      };
      for (let index = 0; index < count; index++) {
        if (!u64(data, 248 + 8 * index) && !u64(data, 408) && !u64(data, 416) && !u64(data, 424) && !u64(data, 432)) continue;
        const offset = 192 + 704 * index;
        const mint = keyAt(state, offset);
        const vault = keyAt(state, offset + 120);
        const treasury = pda(program, "tvault", config, mint);
        requireCheck(!mint.equals(PublicKey.default) && vault.equals(pda(program, "rvault", farm, mint)));
        const args = Buffer.alloc(8);
        args[0] = index;
        result.plans.push({ account: pubkey, id: pubkey + "/" + index, label: "Kamino farm reward",
          build: () => payout(connection, owner, "Claim Kamino reward", [mint], recheck, (dest) =>
            instruction(program, "44c8e4e9b820e2bc", [
              { ...signer(owner), isWritable: true }, rw(pubkey), rw(farm), ro(config), ro(mint),
              rw(dest[0]!.address), rw(vault), rw(treasury), ro(authority),
              ro(scope.equals(PublicKey.default) ? program : scope), ro(dest[0]!.program),
            ], args)),
        });
      }
    } catch { result.incomplete = true; }
  }
  return result;
}
