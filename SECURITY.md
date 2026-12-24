# Security policy

## Report a security issue

Use **Report a vulnerability** on the repository's Security tab if available.
Otherwise, contact [@solcleanupxyz](https://x.com/solcleanupxyz) privately
to arrange a secure reporting channel. Keep sensitive details out of public
issues and social media.

Include the affected version or URL, what you expected, what happened and
the smallest safe reproduction you can provide. Redact logs and screenshots.
Never send seed phrases, private keys, provider credentials, session cookies
or signed transactions.

## Scope

This repository and [solcleanup.xyz](https://solcleanup.xyz) are in scope,
including the browser app, API routes, admin authentication, referral accounting,
database permissions and optional gasless sponsor. Report integration issues here.
Report problems internal to third-party wallets, RPC services or on-chain
programs directly to their maintainers.

## How signing works

- **Your wallet** authorizes changes to your accounts. A public address is
  enough for a read-only scan. SolCleanup never needs your wallet's private
  key or recovery phrase.
- **Standard cleanup** builds transactions in the browser using existing
  Solana programs. Check the accounts, amounts and instructions in your wallet.
  A burn permanently destroys the selected asset. Missing prices do not
  imply that a token has no value.
- **Gasless cleanup** uses a dedicated server key to pay network fees.
  The server verifies the owner's signature, reconstructs eligible
  closes, native Pump.fun claims and withdrawals from chain data and checks simulated balance changes before
  reserving budget, co-signing and submitting. Eligible closes include empty accounts and
  explicitly reviewed USDC burns below 0.01 USDC total.
  Sponsored Pump.fun claims use only wallet-derived SOL creator and cashback accounts,
  guard balances before collection and verify the remaining reserves in simulation.
  They can include eligible Pump.fun and PumpSwap rent, empty token account closes
  and excess withdrawals. Burns are excluded. The retained fee must cover three times the network cost.
  The server checks wallet-derived Pump accounts for outstanding rewards before closing.
  It claims paired SOL cashback before closing its source and counts the balance once.
  Each excess withdrawal requires a distinct, directly controlled source,
  unchanged account data and the exact rent minimum after simulation.
  The server checks the SPL program, mint and exact raw balance for each
  burn. See [sponsor setup](README.md#optional-gasless-cleanup).
- **Server services** also read chain data, enforce rate limits, record
  referrals and provide authenticated admin functions. Keep database,
  session, server RPC and sponsor secrets out of client variables, Git,
  build logs and untrusted deploy contexts.

## Funds and fees

Rent returns to the connected wallet. Claims may pay SOL or tokens to
wallet-owned accounts. Optional swaps use a temporary trading account.
Service fees can be paid in SOL or in the reward asset. A referral may
receive a share of the service fee without increasing the total charged.
Token referral payouts require an existing receiving account for the same mint
and token program. The claimant never funds a referrer account deposit.
The gasless rate replaces the standard rate for sponsored actions.

Review the [fee schedule](https://solcleanup.xyz/docs#fees) and
[safety information](https://solcleanup.xyz/safety#fees) before signing.
A failed transaction can still incur a network fee. In a multi-transaction
cleanup, earlier confirmed transactions remain final even if a later one fails.
