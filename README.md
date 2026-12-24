# SolCleanup

SolCleanup finds the empty token accounts in a Solana wallet and closes them,
so you can reclaim the SOL held as rent. You approve the transaction in
your wallet. For gasless cleanup, a dedicated server fee payer also signs
after verifying your approval. See the [fee schedule](https://solcleanup.xyz/docs#fees)
for service charges and network costs.

Live at **https://solcleanup.xyz**.

---

## Scan, claim and swap

Open `/check` to check a public Solana address without signing. The browser
reads Pump.fun cashback (SOL and USDC), PumpSwap cashback (wSOL), recorded
trading incentives, and estimated fees and rewards for standard Orca Whirlpool
positions. Bundled positions are excluded. Orca amounts are gross estimates.
When tick data is missing the page flags the last recorded amounts as partial.

Additional sources in the same Rewards panel include

- [Raydium](https://github.com/raydium-io/raydium-sdk-V2/tree/master/src/raydium) CLMM position NFTs, V3/V5/V6 farm ledgers and LaunchLab creator fees.
- [Meteora DAMM v2](https://github.com/MeteoraAg/damm-v2-sdk) position NFTs and [DLMM](https://github.com/MeteoraAg/dlmm-sdk) V2 positions owned by the wallet. Fees assigned to another wallet are excluded.
- [Kamino Farms](https://github.com/Kamino-Finance/farms-sdk) rewards, including delegated user states owned by this wallet.
- [Pump.fun and PumpSwap](https://github.com/pump-fun/pump-public-docs/tree/main/idl) direct creator vaults. Creator checks use SOL or wrapped SOL and USDC. Shared fees and fees still held by individual pools are excluded.

Pool and farm checks simulate collection without a signature. A positive receiving-account delta determines the estimate by mint. Limited SOL, rate limits, wide positions, oversized transactions and unsupported token hooks can leave the scan incomplete. Wrapped SOL stays wrapped. These checks do not cover every Solana protocol or off-chain airdrop.

Inactive native stake includes principal. Refundable rent uses the dashboard’s
empty-account rules. Scan shows the rent estimate after the service fee. Neither is added to earnings.
Stake, DLMM, Kamino and Raydium farm checks need filtered `getProgramAccounts` support. Failed sources show as unavailable.

Scan is read-only. Connect the matching wallet to review and sign in `/app`. Pump.fun and PumpSwap
cashback and incentives, Orca fees and rewards, unlocked stake withdrawals
and empty account closures are built locally in `lib/discover`. Token payouts
may require a refundable account deposit. A full native stake withdrawal
closes the stake account. Scan does not burn assets.

**Reward fees** are 3.5% of each reviewed payout in its original asset,
rounded down to whole base units. Inactive stake withdrawals are exempt.
The reward fee and claim share a transaction. Pump cashback paired with a
closure contributes its own fee once, separately from the rent calculation.

Connect the configured fee wallet in App and open **Set up reward fee accounts**
to review creation of missing USDC, RAY and wrapped SOL accounts. Enter a
specific mint for other tokens. The fee wallet funds these deposits. Claims
with unavailable receiving accounts stay visible under Rewards and are
excluded from the selection until the next successful check.

**Stranded SOL** checks owned token accounts and the mints they reference when
the wallet is mint authority. Paste a mint, token account or SPL multisig in
Scan to inspect it directly. The scanner compares each balance with the live
rent minimum for its data length and excludes wrapped SOL. Closing an empty
account already returns its excess, so the two estimates overlap.

In App, the matching token owner or mint authority can review a
[WithdrawExcessLamports](https://solana.com/developers/docs/tokens/advanced/withdraw-excess-lamports)
instruction. The wallet receives the excess and pays 3.5% of that amount to
the fee wallet in the same transaction, rounded down to whole lamports.
Network costs apply separately. The reserve stays in the open account.
Closing an empty account already recovers its excess with no additional recovery fee.
The app rechecks the authority and
balance, simulates the withdrawal and requires a positive net return.
Multisig and program-controlled sources are read-only.

In App, Sweep & Swap supports one selected balance worth at least $0.08,
or 2–20 selected balances worth at least $0.05 each. A lone balance from
$0.05 to under $0.08 stays in the wallet until another eligible balance
is selected. The Burn filter automatically directs these balances to the same swap
review. Swaps can share a wallet request. Unsupported routes, skipped quotes
and failures never fall back to burns. Each quote
uses an isolated temporary signer, a 0.5% slippage limit and one atomic
transaction. The original account's rent fee is 3.5%. A 3% fee is included
in Jupiter's exact-input RouteV2 quote for non-referred swaps if the service wallet
has an initialized wSOL token account. Otherwise the route must have zero platform
fee and the transaction collects 3% of the minimum SOL output after unwrapping. Temporary account deposits are returned to the user.
Unsupported routes, transfer extensions and failed simulations are skipped
or stopped for review. Other burnable balances still require confirmation.

Run `npm run test:discover` for local fixtures. No wallet or RPC is needed.

## Note for wallet security reviewers

**SolCleanup deploys no on-chain program.** It is a web front end that builds
standard instructions for existing programs and asks the user's wallet to sign
them.

Only App requests wallet signatures. Scan can simulate unsigned reward collections.

| Instruction | Program | When |
|---|---|---|
| `setComputeUnitLimit`, `setComputeUnitPrice` | Compute Budget | Every transaction |
| `closeAccount` | SPL Token / Token-2022 | Every token account being closed. Rent goes to the wallet. Temporary swap accounts use the temporary signer as authority. |
| `burnChecked` | SPL Token / Token-2022 | Only for a balance the user explicitly chose to burn, for exactly the scanned amount |
| `harvestWithheldTokensToMint` | Token-2022 | Only for an account being closed that holds withheld transfer fees. It moves those fees, which belong to the token's fee authority and never to the user, from the account to its mint, so the account can close. It is permissionless and moves none of the user's tokens |
| `BurnV1` (instruction 41) | Metaplex Token Metadata | Only for an NFT the user explicitly chose to burn. Authority is the owner, so released rent returns to the owner |
| `close_user_volume_accumulator` | pump.fun (`6EF8rr…F6P`) / PumpSwap (`pAMMBa…EA`) | Only for the wallet's own pump.fun reward account, and only when nothing is left to claim in it (no pending PUMP rewards, no counted volume, no unclaimed cashback). The user signs; the rent goes back to the user. pump.fun re-creates the account on the next trade there |
| `burn` | Metaplex Bubblegum | Only for a compressed NFT the user explicitly chose to burn (returns no rent, carries no fee) |
| `transfer` | System Program | The disclosed service fee to the public fee wallet, plus, with a referral link, part of that same fee to the referrer |

App also uses Raydium CLMM `decrease_liquidity_v2` with zero liquidity and farm withdrawals with a zero amount for harvesting. Meteora uses fee and reward claims. Kamino uses `harvest_reward`. No harvest removes principal. Claims use wallet-owned token accounts and are simulated again before signing.

Other App instructions include creator fee collection, Pump cashback and incentive claims, Orca
Whirlpool fee and reward collection, native stake withdrawal, associated
token account creation, checked token transfers into temporary swap accounts
and a validated Jupiter swap instruction.

And these are instructions it **never** builds, anywhere in the code:

- `approve` / `approveChecked`
- `revoke`
- `setAuthority`
- any delegation, mint, or freeze instruction

The instruction builders are in [`lib/close.ts`](lib/close.ts) (`buildInstructions`),
[`lib/pump.ts`](lib/pump.ts) (`createClosePumpRewardsInstruction`),
[`lib/nft.ts`](lib/nft.ts) (`createBurnNftInstruction`) and
[`lib/cnft.ts`](lib/cnft.ts) (`createBurnCnftInstruction`). The security
policy is in [SECURITY.md](SECURITY.md).

---

## Transaction anatomy

Accounts are grouped into v0 transactions of up to 15 "slots" (an empty
account uses 1, an account that is burned first uses 3). Each transaction
leaves room under the 1,232-byte limit for the security instructions a wallet
adds before signing: at least 256 bytes, and more as the batch grows, because
Phantom adds one Lighthouse guard per account closed (96 bytes plus 24 per
closed account). Without that room Phantom blocks the request as "could be
malicious". In practice that is about 12 empty accounts per transaction. Each
transaction contains:

1. `ComputeBudget.setComputeUnitLimit`: the simulated units, padded by 15%
   plus 20,000 units and 2,000 per closed account of room for the guard
   instructions a wallet adds (Phantom's Lighthouse uses ~1,500 each).
2. `ComputeBudget.setComputeUnitPrice`: the RPC's "high" priority-fee
   estimate when it offers one (Helius), otherwise the 75th percentile of
   recent prioritization fees, clamped to 10,000–500,000 micro-lamports.
3. For each selected account, in order:
   - empty token account: `closeAccount` (destination = owner, authority = owner);
   - dust or a token the user picked: `burnChecked` for the exact scanned
     amount, then `closeAccount`;
   - Token-2022 account holding withheld transfer fees: `harvestWithheldTokensToMint`
     (after the burn, if any), then `closeAccount`;
   - NFT the user picked: Token Metadata `BurnV1`, which closes the token,
     metadata and edition accounts (and the token record for programmable NFTs);
   - compressed NFT the user picked: Bubblegum `burn` with a fresh Merkle proof;
   - pump.fun / PumpSwap reward account with nothing left to claim:
     the program's own `close_user_volume_accumulator`.
4. `SystemProgram.transfer` to the fee wallet:
   `floor(rentReturnedInThisTransaction × FEE_BPS / 10,000)`.
   With a referral link, that same fee is split into two transfers: the
   referrer's share and the rest to the fee wallet. The user pays the same
   total either way.

Because the fee is in the same transaction as the closes, it is only paid if
they succeed.

## Fee

- **3.5% of standard protocol rewards** in the original asset. No fee on inactive stake withdrawals.
- **3.5% of stranded SOL** withdrawn with standard recovery, and **3% of swap proceeds**.
- **3.5% of rent recovered through standard cleanup** (`FEE_BPS = 350` in
  [`lib/config.ts`](lib/config.ts)), rounded down to the lamport.
- **5% of the combined sponsored rent, eligible Pump.fun SOL rewards and excess SOL** (`GASLESS_FEE_BPS = 500`) replaces the standard rate. SolCleanup pays the network fee.
- No service fee on compressed-NFT burns, which return no rent.
- Fee wallet:
  [`HXFZid9dFdTa2ARCf7MktM2xQaw9hguxX1Aoaa9Shamp`](https://solscan.io/account/HXFZid9dFdTa2ARCf7MktM2xQaw9hguxX1Aoaa9Shamp)
- Referrers receive a share of the service fee (25% by default, up to 50%)
  in the same transaction. This covers rent, including OpenOrders and Core
  refunds, swaps, stranded SOL, protocol rewards and sponsored claims.
  Referred swaps split the combined rent and swap fees after unwrapping.
  Self-referrals and paused codes earn nothing. A SOL payment below the
  rent-exempt minimum requires an already funded wallet.
- Token referrals settle in the original asset when the referrer has a usable
  associated token account and both transfers fit. Otherwise the service wallet
  receives the full fee. No claim funds a referrer account. Referral statistics
  count SOL payouts only.

## What is protected

Every account is classified in [`lib/scan.ts`](lib/scan.ts) (`classify`).

**Default selection** includes available reward claims and safe empty accounts,
including empty Pump reward accounts ([`lib/pump.ts`](lib/pump.ts)). The table
groups payouts by transaction and leaves selected reward destinations open.
The slider shows all selected transactions together before any signature.
Native Pump.fun cashback can share a transaction with an account closure batch
when they fit. Other transactions can share a signing request. If a selection includes burns,
the review lists the balances and requires explicit confirmation.
Stake withdrawals, swaps and burns are opt-in.
A Pump.fun account with only native cashback left can be selected for rent
when its matching cashback is selected. Both instructions run atomically,
cashback first. Only the remaining reserve counts toward the rent fee.
Pending incentives, active volume and token cashback still block closure.
If an otherwise fitting paired transaction needs extra room for wallet
guards, it uses the default compute budget with no priority bid. Larger
selections split into separately simulated transactions.

**Never selectable at all** (the checkbox is disabled):

- frozen accounts (except programmable NFTs, which are frozen by design and
  burned through Token Metadata);
- accounts whose close authority is someone other than the owner;
- Token-2022 accounts holding a confidential balance;
- accounts whose mint can't be read, or whose balance can't be read;
- funded wrapped SOL accounts on both token programs
- funded liquid staking and LP tokens identified by mint, authority or name
- discovered DeFi position NFTs, including positions with no claimable rewards

**Require individual review**

- NFTs and compressed NFTs;
- any balance without a reliable price;
- any balance worth **$2 or more**.

**Dust:** a priced balance worth under $2. Only included if the user adds it
("Add dust") or ticks it; it is burned and then closed.

The full lists live in [`lib/protected.ts`](lib/protected.ts) and the
threshold in `VALUE_THRESHOLD_USD` in [`lib/config.ts`](lib/config.ts).

## Simulation and pre-flight checks

1. **Pre-flight.** Right before planning, every selected account is read
   again from the chain. If an account now holds a balance, a burned balance
   changed, the owner changed, it was frozen or it no longer exists, nothing
   is signed and the user sees which token changed.
2. **Planning.** Every transaction is simulated. The rent actually released
   is measured from the simulated post-balances, and the fee is computed from
   that measured amount.
3. **Before the signature prompt.** Every transaction is rebuilt with a fresh
   blockhash and simulated again. A transaction that fails either simulation
   never reaches the wallet.
4. **Grouped signing.** For multiple transactions, SolCleanup uses one
   `signAllTransactions` request when supported. The wallet controls how many
   prompts appear. SolCleanup verifies every returned message and wallet
   signature before sending any transaction. A declined or blocked request
   stops the run. Wallets without batch signing receive individual requests.
5. **Separate confirmations.** Transactions are submitted in order with
   preflight enabled. If a batch stops, earlier confirmations remain final.
   Check wallet activity and rescan before retrying outstanding items.

## Privacy

- Keys and seed phrases are never requested.
- The wallet address goes to the Solana RPC (as it does for any wallet app).
  Price and name lookups send public token mint addresses to Jupiter. Quotes include the sell amount and a temporary trading address.
- The server stores referral codes with the referrer's wallet, and for each
  referred claim only its transaction signature and amounts. The claiming
  wallet is not stored. Rate limiting uses hashed IP addresses.
- Shareable `/check/<address>` pages are marked noindex. The server caches aggregate numbers for five minutes. The browser reads current public balances directly.

## Setup

Requirements: Node.js 20+.

```bash
npm ci
cp .env.example .env.local
npm run dev        # http://localhost:3000
```

Fill in `.env.local` (every variable is documented in
[`.env.example`](.env.example)):

| Variable | Needed for |
|---|---|
| `NEXT_PUBLIC_SITE_URL` | Canonical URLs, sitemap and link previews. **Required for production builds.** |
| `NEXT_PUBLIC_RPC_URL` | Browser RPC. Use a Helius (or other DAS-capable) URL whose key is locked to your domain. |
| `RPC_URL` | Dedicated server RPC for portfolio, referral verification and shareable check pages. Keep the server key separate from the domain-restricted browser key. |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Referrals and rate limits (schema in [`supabase/migrations`](supabase/migrations)). Optional in development. |
| `RATE_LIMIT_SALT` | Any long random string. |
| `TRUSTED_PROXY_PLATFORM` | Set to the actual proxy. Vercel and Netlify can be detected from their server environment flags. See .env.example. |

Run migrations in order through [0007_admin_nonces.sql](supabase/migrations/0007_admin_nonces.sql)
before releasing the admin sign-in update. New logins fail closed if the nonce store
is unavailable. Connect the admin wallet and open `/control-room` directly. The Admin
tab appears after sign-in. Rotate the session secret to invalidate existing cookies.

Use `npm ci` with the committed lockfile and include `vendor/solana-bigint` in the
build context. It implements the unsigned integer conversions used by the SPL
layout dependency in JavaScript. Run `npm run test:security` after dependency updates.

Only trust a proxy that overwrites its client IP header and prevents direct access
to the origin. With no trusted proxy, requests share an anonymous rate limit.
A missing or invalid IP behind a configured proxy blocks requests with a 403,
except for public GET and HEAD requests on Netlify. Verify the host on a
preview deployment before switching traffic.

Without `NEXT_PUBLIC_RPC_URL`, development builds route RPC calls through
`app/api/rpc`, a read/simulate/send allowlist proxy to the public RPC that
returns 404 in production.

### Before publishing

Run `npm run check:release` with the intended production environment.
It checks the site origin, server RPC history, database tables and USDC,
RAY and wSOL receiving accounts without signing or changing anything.
Confirm the browser key allows the live domain in your RPC dashboard.
The CLI cannot test browser origin restrictions or the host's settings.

For a local check targeting Netlify, run `npm run check:release:netlify`.
This models Netlify's proxy flag for the check only and rejects conflicting
proxy settings. Leave `TRUSTED_PROXY_PLATFORM` unset on an unproxied dev
server. Verify the actual proxy setting in Netlify and test the deployed
routes separately.

If a shared Helius browser URL rejects server history reads with HTTP 401 or
403, the history reader retries public transaction lookups on Solana mainnet.
The public endpoint can rate-limit requests. Use a dedicated server key for
production. If a reward fee account is missing, use **Set up reward fee
accounts** in the app with the fee wallet and rerun the check.

### Useful commands

```bash
npm run typecheck
npm run test:discover
npm run build
npm run scan -- <wallet address>   # classify a wallet from the terminal
```

`/app?watch=<address>` (development only) previews the dashboard read-only for
any wallet, with closing disabled.

## Project layout

```
lib/config.ts       fee, fee wallet, limits, program IDs: single source of truth
lib/scan.ts         read both token programs, mints, prices; classify accounts
lib/close.ts        batching, transaction builder, simulation, pre-flight, sending
lib/nft.ts          NFT detection and Token Metadata BurnV1
lib/cnft.ts         compressed NFTs and Bubblegum burn
lib/pump.ts         pump.fun reward accounts: safety checks and close
lib/protected.ts    liquid staking mints, LP authorities and name patterns
lib/market.ts       Jupiter prices and token names (mint addresses only)
hooks/              React state for scanning and closing
app/api/            referral codes, claim verification, portfolio, dev RPC proxy
supabase/           database schema for referrals and rate limits
```

## License

[MIT](LICENSE)

## Optional gasless cleanup

A connected wallet below 10,000 lamports can review up to eight eligible items in one transaction. The owner signs once and receives the combined proceeds less a single 5% gasless fee, rounded down to the lamport. SolCleanup pays the network fee separately. The wallet must support signing v0 transactions before broadcast. Rescan after confirmation to use the recovered SOL for other actions. Proceeds must cover the minimum wallet balance.

Sponsored Pump.fun claims support native SOL creator fees and cashback. Combine them with eligible Pump.fun and PumpSwap rent, empty token accounts and stranded SOL. Cashback is claimed before its rent account closes. These two items share one source and count separately toward the limit. The server derives the vaults from the signing wallet, checks the balances above rent and simulates the exact net payout. One 5% fee applies to the combined proceeds. The referral share is calculated once on that fee and capped to leave three times the planned network cost for reward batches. On batches with rewards the retained fee must cover at least three times the quoted network fee, including priority fees. If the amount is too small, combine eligible sources, wait for rewards to grow or fund the wallet for standard claims.

Stranded SOL recovery withdraws only the excess from directly controlled token accounts or mints. Each source stays open. Selecting a recovery replaces a close of the same account because that close would already return the excess.

**Select all ready** excludes burns. In a separate review, users can manually select native Solana USDC accounts holding less than 0.01 USDC combined. The review requires explicit confirmation of the permanent burn. Each checked burn and close executes in the same transaction. Other token burns, swaps, rewards, wrapped SOL and accounts requiring harvest are excluded.

1. Use a dedicated low-balance Solana fee payer. Keep its key separate from user, treasury and admin keys. Fund only the amount you are willing to spend on fees plus the account rent minimum.
2. Netlify production builds read `NEXT_PUBLIC_SPONSOR_ADDRESS` from `netlify.toml`. When rotating the sponsor, update the public address there and in your local build environment. Set `GASLESS_SPONSOR_SECRET_KEY` as a production-only secret available to Functions. Use the dedicated sponsor's 64-byte Solana keypair encoded in Base58 or padded Base64. Never enter a recovery phrase. Keep the key out of chat, public variables, preview builds and online converters.
3. Configure the dedicated server `RPC_URL`, Supabase credentials and the existing `hit_rate_limit` migration. Rebuild and verify that `GET /api/gasless` returns the expected public address. This checks configuration only. The review separately checks funding and simulates the transaction.
4. Test with an empty account and a zero-balance wallet before enabling for users. Check the signature in Portfolio and the sponsor's balance. Removing the server key disables new sponsorships.

The build disables sponsorship on Netlify outside the production context.
Keep the secret out of preview environments even with this check. Code in a
preview build can read secrets available to that build.

The server verifies the owner's signature, reconstructs the close instructions from live accounts and checks simulated balance changes before signing and broadcasting. Reservations are limited to one per wallet per 120 seconds and 100 per shared fixed hour window. Each network fee is limited to 20,000 lamports (up to 0.002 SOL per window). A failed transaction can still cost the sponsor a network fee. Database errors block signing.
