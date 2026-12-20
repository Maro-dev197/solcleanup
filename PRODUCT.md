# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Solana holders, mostly memecoin and pump.fun traders, whose wallets fill up with empty or near-worthless token accounts. They arrive wary: wallet drainers dress up as "reclaim your SOL" tools, so before connecting they want to know exactly what they will sign, what it costs, and what is kept about them. The Docs page is read mainly by these users checking safety (confirmed 2026-12-14), not by developers.

## Product Purpose

SolCleanup (solcleanup.xyz) finds a wallet's empty token accounts and closes them in one approval, returning the rent SOL locked inside each one. Success: the user gets their SOL back, sees every instruction before signing, and trusts the tool enough to come back and share it.

## Positioning

Non-custodial and checkable end to end: every scan runs in the browser, every transaction is shown instruction by instruction, re-read and simulated against the live chain right before the wallet opens, and the fee is a single visible transfer inside the same transaction, so it only settles if the closes do.

## Operating Context

- User connects Phantom, Solflare or Coinbase Wallet, or checks any address read-only at /check.
- Scan reads both token programs (SPL Token, Token-2022), prices via Jupiter, plus pump.fun / PumpSwap reward accounts.
- Claims are batched into v0 transactions (max 15 closes each); supported wallets receive one signing request for the reviewed transactions. Each transaction confirms separately.
- Referral links share 25% of the fee with the referrer on-chain (some partners at 40%).

## Capabilities and Constraints

- Service fee 3.5% (350 bps) of the rent each transaction returns, paid to the public fee wallet in the same transaction. Fee logic, fee destination and safety rules change only with the owner's explicit approval.
- 100% non-custodial: never requests, stores, logs or transmits a private key or seed phrase; no analytics on wallet contents.
- Account rules, as the app names them:
  - **Empty**: balance exactly 0; the only kind in the default selection; closed.
  - **Burn**: a priced balance under $2; the user picks it, the exact balance is burned, then the account is closed. Any burn is confirmed by name first.
  - Worth $2 or more, unpriced, NFTs, LP and liquid-staking tokens: never in a default selection; marked in the list; the user may still pick them one by one to burn.
  - Never closable: frozen accounts (hidden from the list), accounts another wallet can close, confidential Token-2022 balances, unverifiable mints, wrapped SOL with a balance.
  - Token-2022 withheld transfer fees are harvested to the mint before closing; pump.fun reward accounts are closed only when nothing is left to claim.
- Solana's rent rate has dropped over time: accounts opened recently hold less SOL than older ones; the app always uses each account's real balance.
- Stack: Next.js 15, Tailwind v4, Framer Motion, Geist Sans / Geist Mono; deployed on Netlify.

## Brand Commitments

- Name: SolCleanup. Socials: X @solcleanupxyz, Discord.
- Voice: plain, exact, numbers over adjectives; no hype.
- Never add UI, copy or docs telling users to click "Proceed anyway" or otherwise bypass a wallet warning.

## Evidence on Hand

- Real on-chain facts only: program IDs, fee formula, fee wallet address, instruction list (lib/config.ts, lib/close.ts).
- No testimonials, user counts or partner logos exist; none may be invented (no fabricated social proof).

## Product Principles

1. Show, then ask: everything the wallet will show is shown first, in the same order.
2. Safety is the default; anything riskier is opt-in, by name.
3. Numbers are real: every figure on screen comes from the chain or the config, never an estimate dressed as fact.
4. Nothing about the user leaves the browser that does not have to.
