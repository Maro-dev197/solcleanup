import { type AccountInfo, type Connection, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { type AssetSource, domainName, programs } from "../assetPrograms";
import { type ReviewReferral, solFeeTransfers } from "../feeSplit";
import { feeFor } from "../scan";
import { type Action, requireCheck, ReviewError, simulate, sol } from "./transaction";

type Account = AccountInfo<Buffer>;
export interface ExtraAsset {
  source: AssetSource;
  address: PublicKey;
  lamports: number;
  data: Buffer;
  name: string;
  market?: PublicKey;
  collection?: PublicKey;
  protectedReason?: string;
}

const key = (data: Buffer, offset: number) => new PublicKey(data.subarray(offset, offset + 32));
const zero = (data: Buffer, start: number, end: number) => data.subarray(start, end).every(b => b === 0);
const v2Tag = Buffer.from("ffc24e7b1069d0a5", "hex");
const unsettled = "Orders, funds or rebates remain. Check the market before closing.";

// AssetV1 base fields. Never follow URIs supplied by arbitrary NFT creators.
function coreFields(data: Buffer, owner: PublicKey) {
  if (data.length < 43 || data[0] !== 1 || !key(data, 1).equals(owner) || data[33]! > 2) return;
  const offset = data[33] === 0 ? 34 : 66;
  if (data.length < offset + 9) return;
  const size = data.readUInt32LE(offset);
  const uri = offset + 4 + size;
  if (size > 256 || uri + 5 > data.length) return;
  const seq = uri + 4 + data.readUInt32LE(uri);
  if (seq >= data.length || data[seq]! > 1 || (data[seq] === 1 && seq + 9 > data.length)) return;
  const name = data.toString("utf8", offset + 4, uri).replace(/[\p{Cc}\p{Cf}]/gu, "").trim() || "Unnamed Core NFT";
  const collection = data[33] === 2 ? key(data, 34) : undefined;
  if (collection?.equals(PublicKey.default)) return;
  return { name, collection, protectedReason: domainName(name) ? "Protected domain" : undefined };
}

export function decodeAsset(source: AssetSource, address: PublicKey, account: Account, owner: PublicKey): ExtraAsset | undefined {
  const { data, lamports } = account;
  if (account.executable || account.owner.toBase58() !== programs[source] ||
      !Number.isSafeInteger(lamports) || lamports <= 0 || address.equals(owner)) return;
  const base = { source, address, data, lamports };
  if (source === "Metaplex Core") {
    const fields = coreFields(data, owner);
    return fields && { ...base, ...fields };
  }
  let market: PublicKey;
  let empty: boolean;
  if (source === "OpenBook v2") {
    if (data.length !== 1264 || !data.subarray(0, 8).equals(v2Tag) || !key(data, 8).equals(owner)) return;
    const [expected, bump] = PublicKey.findProgramAddressSync(
      [Buffer.from("OpenOrders"), owner.toBuffer(), data.subarray(136, 140)], account.owner);
    if (!address.equals(expected) || bump !== data[140]) return;
    market = key(data, 40);
    // Position volumes are historical. Require zero obligations and 24 free slots.
    empty = zero(data, 144, 200) && zero(data, 232, 240);
    for (let slot = 0; slot < 24; slot++) empty &&= data[304 + 40 * slot + 32] === 1;
  } else {
    // Serum/OpenBook v1 OpenOrders, including the head and tail padding.
    if (data.length !== 3228 || data.toString("utf8", 0, 5) !== "serum" ||
        data.toString("utf8", 3221) !== "padding" || data.readUInt32LE(5) !== 5 ||
        !zero(data, 9, 13) || !key(data, 45).equals(owner)) return;
    market = key(data, 13);
    empty = zero(data, 77, 109) && data.subarray(109, 125).every(b => b === 255) && zero(data, 3213, 3221);
  }
  if (market.equals(PublicKey.default)) return;
  return { ...base, name: source, market, protectedReason: empty ? undefined : unsettled };
}

export async function scanSource(connection: Connection, owner: PublicKey, source: AssetSource) {
  const v2 = source === "OpenBook v2";
  const core = source === "Metaplex Core";
  const rows = await connection.getProgramAccounts(new PublicKey(programs[source]), {
    commitment: "confirmed",
    filters: [
      ...(core ? [] : [{ dataSize: v2 ? 1264 : 3228 }]),
      ...(!core && !v2 ? [] : [{ memcmp: { offset: 0, bytes: core ? "2" : "jnBbrPioefN" } }]),
      { memcmp: { offset: core ? 1 : v2 ? 8 : 45, bytes: owner.toBase58() } },
    ],
  });
  return rows.flatMap(({ pubkey, account }) => decodeAsset(source, pubkey, account, owner) ?? []);
}

const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });

function instruction(owner: PublicKey, asset: ExtraAsset) {
  const programId = new PublicKey(programs[asset.source]);
  const { address, market, collection } = asset;
  if (asset.source === "Metaplex Core") {
    // BurnV1, no compression proof. Optional accounts use the program sentinel.
    return new TransactionInstruction({ programId, data: Buffer.from([12, 0]), keys: [
      meta(address, true), collection ? meta(collection, true) : meta(programId),
      meta(owner, true, true), meta(programId), meta(SystemProgram.programId), meta(programId),
    ] });
  }
  requireCheck(market);
  if (asset.source === "OpenBook v2") {
    const [indexer] = PublicKey.findProgramAddressSync([Buffer.from("OpenOrdersIndexer"), owner.toBuffer()], programId);
    return new TransactionInstruction({ programId, data: Buffer.from("b04a73d236b35b67", "hex"),
      keys: [meta(owner, false, true), meta(indexer, true), meta(address, true), meta(owner, true), meta(SystemProgram.programId)] });
  }
  return new TransactionInstruction({ programId, data: Buffer.from([0, 14, 0, 0, 0]),
    keys: [meta(address, true), meta(owner, false, true), meta(owner, true), meta(market)] });
}

// Burning a Core asset permanently disables its asset signer. Err on the
// side of protecting even previously used signers and empty token accounts.
async function checkSigner(connection: Connection, asset: ExtraAsset) {
  const program = new PublicKey(programs["Metaplex Core"]);
  const [signer] = PublicKey.findProgramAddressSync([Buffer.from("mpl-core-execute"), asset.address.toBuffer()], program);
  const [info, history, spl, extensions, collection, holdings] = await Promise.all([
    connection.getAccountInfo(signer, "confirmed"),
    connection.getSignaturesForAddress(signer, { limit: 1 }, "confirmed"),
    connection.getTokenAccountsByOwner(signer, { programId: TOKEN_PROGRAM_ID }, "confirmed"),
    connection.getTokenAccountsByOwner(signer, { programId: TOKEN_2022_PROGRAM_ID }, "confirmed"),
    asset.collection && connection.getAccountInfo(asset.collection, "confirmed"),
    fetch(connection.rpcEndpoint, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAssetsByOwner",
        params: { ownerAddress: signer.toBase58(), page: 1, limit: 1 } }),
      signal: AbortSignal.timeout(8000) }).then(async r => r.ok ? await r.json() : null),
  ]);
  requireCheck(!asset.collection || (collection?.owner.equals(program) && !collection.executable && collection.data[0] === 5),
    "Couldn’t verify the NFT collection. This asset is protected.");
  requireCheck(!holdings?.error && Array.isArray(holdings?.result?.items),
    "Couldn’t verify assets held by this NFT. Burn disabled.");
  requireCheck(!info && !history.length && !spl.value.length && !extensions.value.length && !holdings.result.items.length && !(holdings.result.total > 0),
    "This NFT’s signer has activity or holdings. Burning it could lock assets permanently.");
}

export async function buildAssetAction(connection: Connection, owner: PublicKey, selected: ExtraAsset, referral?: ReviewReferral): Promise<Action> {
  const { source, address, lamports } = selected;
  const core = source === "Metaplex Core";
  const verify = async () => {
    const info = await connection.getAccountInfo(address, "confirmed");
    const asset = info && decodeAsset(source, address, info, owner);
    requireCheck(asset && asset.lamports === lamports && asset.data.equals(selected.data),
      "The asset changed. Rescan your wallet.");
    requireCheck(!asset.protectedReason, asset.protectedReason);
    if (core) {
      try { await checkSigner(connection, asset); }
      catch (error) {
        if (error instanceof ReviewError) throw error;
        throw new ReviewError("Couldn’t verify the NFT’s holdings. Burn disabled. Try again later.");
      }
    }
    return asset;
  };
  const asset = await verify();
  const action: Action = {
    kind: core ? "core" : "orders", closedAsset: address,
    title: core ? "Burn one Core NFT" : "Close " + source + " OpenOrders",
    details: core ? [["NFT", asset.name], ["Asset", address.toBase58()]] :
      [["OpenOrders", address.toBase58()], ["Market", asset.market!.toBase58()]],
    instructions: [instruction(owner, asset)], requirePositiveNet: true,
    recheck: async () => { await verify(); },
  };
  if (asset.collection) action.details.push(["Collection", asset.collection.toBase58()]);
  // Core retains a rent reserve. Determine the actual refund before adding
  // the service transfer, then simulate the complete transaction in review.
  const { change, fee } = await simulate(connection, owner, action);
  const gross = change + fee;
  requireCheck(Number.isSafeInteger(gross) && gross > 0 && (core ? gross <= lamports :
    source === "OpenBook v2" ? gross >= lamports : gross === lamports), "Unexpected rent refund. Rescan before continuing.");
  const rentFee = feeFor(gross);
  const { transfers, referralCode } = solFeeTransfers(owner, BigInt(rentFee), referral);
  action.instructions.push(...transfers);
  action.details.push(["Refund before fees", sol(gross)]);
  return { ...action, rentFee, referralCode, minimumGain: BigInt(gross - rentFee) };
}
