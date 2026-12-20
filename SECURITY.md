# Security policy

## Reporting a vulnerability

Please email **<SECURITY_EMAIL>** with a description, the steps to reproduce,
and the transaction or wallet address involved if there is one. Please don't
open a public issue for anything that could put users' funds at risk.

You'll get an acknowledgement within a few days. Once a fix is live, we're
happy to credit you if you'd like.

## Scope

SolCleanup is a **front-end only** application:

- It deploys **no on-chain program**. Every instruction it builds targets an
  existing, widely used program (System, Compute Budget, SPL Token,
  Token-2022, Metaplex Token Metadata, Metaplex Bubblegum, Associated Token,
  Pump.fun, PumpSwap, Orca Whirlpools, Raydium CLMM, Farms and LaunchLab,
  Meteora DLMM and DAMM v2, Kamino Farms, Stake and Jupiter).
- It runs **no server that holds keys**. Transactions are built in the
  browser and signed by the user's own wallet.

The small server side (`app/api/*`, `app/check/[address]`) only reads public
chain data, records referral codes, and rate-limits requests. It never sees a
private key and cannot sign anything.

In scope: the code in this repository and the site at https://solcleanup.xyz.
Out of scope: third-party wallets, RPC providers, Jupiter's price API, and the
Solana programs listed above.

## Design guarantees

These are enforced in code (`lib/close.ts`, `lib/scan.ts`, `lib/nft.ts`,
`lib/cnft.ts`, `lib/discover/`). A report showing any of them can be broken is in scope.

1. **No private key or seed phrase** is ever requested, stored, logged or
   transmitted.
2. **No delegation or spending approvals.** Only an explicit swap can move
   the selected token balance via `transferChecked`. The destination is a
   temporary account under an ephemeral signer. Jupiter never receives the
   connected wallet signer or its original token account.
3. **Rent returns to the connected wallet.** Temporary accounts use the
   ephemeral authority and close to that wallet in the same transaction.
   Claims use that wallet or its associated token accounts as destinations.
4. **Fees are disclosed before approval.** The service receives 3.5% of
   reclaimed rent and 3% on optional swaps. A referral can receive part of
   the rent fee. Temporary deposits fund account creation and do not count
   toward the rent fee.
5. **Every transaction is simulated before the signature prompt**, first when
   the plan is built and again with a fresh blockhash immediately before the
   wallet opens. A transaction that fails simulation never reaches the wallet.
6. **Selected accounts are re-read just before signing.** If an account gained
   a balance, changed owner, was frozen or no longer exists, nothing is signed
   and the user is told which token changed.
7. **The fee is atomic with the closes.** It is part of the same transaction,
   so if the transaction fails, nothing is closed and no fee moves.

## Known limitations

- The fee transfer is built in the browser, like every non-custodial cleaner.
  Someone running a modified copy of this code could remove it; that only
  affects their own transactions.
- Token names and prices come from third-party APIs. Missing or unreliable
  data is always treated conservatively (an unpriced balance is protected).
