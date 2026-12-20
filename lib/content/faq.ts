/**
 * FAQ content. One array feeds both the visible accordion (components/landing/Faq)
 * and the FAQPage structured data on /faq, so they can never drift apart.
 * Numbers come from lib/config.
 */
import { swapRule } from "@/lib/cleanup";
import { SWAP_PERCENT_LABEL, FEE_PERCENT_LABEL, SWAP_LIMIT } from "@/lib/config";

export interface FaqItem {
  q: string;
  a: string;
}

export const FAQ_ITEMS: FaqItem[] = [
  {
    q: "How do I find out what I can claim?",
    a: "Paste a public Solana address into Scan. You can see the results without connecting or signing. To claim, open App with the same wallet. The Ready tab groups eligible rewards and empty accounts. Uncheck anything you want to keep, then slide to review the selection.",
  },
  {
    q: "What does the total in Scan include?",
    a: "The estimate combines net rent from eligible empty accounts, additional stranded SOL, rewards with a known value and unlocked inactive stake, including principal. Excess SOL in an empty account counts once. You receive token rewards in their original currency. Your selection, price changes, network costs and deposits for new token accounts can change the final amount.",
  },
  {
    q: "Which protocols does Rewards Finder check?",
    a: "Open Rewards to see amounts by source. SolCleanup checks Pump.fun and PumpSwap cashback, trading incentives and direct creator fees, Raydium, Meteora, standard Orca Whirlpools and Kamino farm and lending incentives. Collecting pool or farm rewards leaves your liquidity and deposits in place.",
  },
  {
    q: "Which Raydium rewards can I collect?",
    a: "For a CLMM position NFT you own, collect trading fees and liquidity incentives together. Raydium farms support V3, V5 and V6 harvests. LaunchLab checks current and legacy creator vaults for wrapped SOL and USDC.",
  },
  {
    q: "How do Meteora claims work?",
    a: "DAMM v2 lets you collect trading fees and individual farming rewards. DLMM checks your V2 positions for fees and liquidity mining rewards. A wide position can take several transactions. Fees assigned to another wallet are excluded.",
  },
  {
    q: "Why do I see Pump.fun account rent but no cashback?",
    a: "An empty Pump.fun or PumpSwap rewards account can still hold a refundable SOL deposit. Closing it returns that deposit. Cashback is a separate payout. PumpSwap cashback arrives as wrapped SOL and stays wrapped.",
  },
  {
    q: "Why is a reward missing or marked unavailable?",
    a: "A rate limit, missing price or incomplete simulation can leave a check unfinished. Try scanning again. Some positions, including bundled Orca positions and shared Pump.fun creator fees, are outside the scan. An unavailable check leaves the amount unknown.",
  },
  {
    q: "What is stranded SOL and who can recover it?",
    a: `It’s SOL above the minimum needed to keep a token account or mint open. Paste an address into Scan to see the excess and the required authority. The token owner or mint authority can recover it in App for ${FEE_PERCENT_LABEL} of the excess plus network costs. Closing an empty account already returns its excess, so there’s no additional recovery charge. Wrapped SOL is excluded. Multisig and program-controlled accounts are read-only.`,
  },
  {
    q: "Does withdrawing inactive stake include my original SOL?",
    a: "Yes. A full withdrawal returns the entire unlocked balance, including your principal, and closes the inactive stake account. Review this separately. Active and locked stake are excluded.",
  },
  {
    q: "When does Sweep & Swap sell a token I selected to burn?",
    a: `${swapRule} You can select up to ${SWAP_LIMIT} eligible balances. For example, one $0.06 balance stays in your wallet. Select a second eligible $0.06 balance and both go to swap review. Each sale uses the full selected balance and its own Jupiter quote. You review the swaps before signing.`,
  },
  {
    q: "What if there’s no swap route or a quote expires?",
    a: "An unavailable or failed swap leaves the tokens in your wallet. SolCleanup never switches a failed swap to a burn. If the quote expires, review a fresh quote. The minimum proceeds must cover the network cost.",
  },
  {
    q: "Can a swap leave more rent to claim?",
    a: "A successful swap closes the original token account and returns its rent in that transaction. The temporary deposits also come back. Use Check for more rent on the result screen to look for other eligible accounts. You can only collect each refund once.",
  },
  {
    q: "Can I approve everything in one go?",
    a: "If your wallet supports batch signing, SolCleanup can send the selected claims, account closures and swaps in one approval request. Your wallet controls the prompts. Each transaction still confirms separately and has its own network cost. Other wallets ask you to sign one at a time.",
  },
  {
    q: "What if I cancel or only part of my claim succeeds?",
    a: "Rejecting a request stops the remaining steps. Transactions that already confirmed stay confirmed. If a transaction fails on-chain, its changes roll back and the network can still charge for it. Check your wallet activity or Solscan before retrying, then rescan to see what remains.",
  },
  {
    q: "Why does an empty token account hold SOL?",
    a: "Opening a token account requires a refundable deposit called rent. Selling the last token can leave the account open. The deposit varies with account size and when it was created. SolCleanup reads the actual balance before closing the account.",
  },
  {
    q: "Can my tokens or NFTs be burned automatically?",
    a: "No. Burning is permanent and requires your explicit selection and confirmation. Check each name and balance, especially if the price is unknown. A compressed NFT has no individual token account rent to return.",
  },
  {
    q: "Why are some empty accounts protected?",
    a: "Accounts needed to receive rewards stay open. Frozen accounts, confidential balances and accounts controlled by another close authority can also be unavailable. LP tokens, liquid staking tokens and NFTs have extra protections.",
  },
  {
    q: "What does SolCleanup charge?",
    a: `SolCleanup charges ${FEE_PERCENT_LABEL} on protocol rewards, recovered rent and separately withdrawn stranded SOL. Each reward fee comes from the payout in the same asset. Inactive stake withdrawals are exempt. The ${SWAP_PERCENT_LABEL} swap fee is included in the Jupiter quote or taken from the minimum SOL output, once per swap. Each quote allows 0.5% slippage. Network costs apply separately. Token payouts can require a refundable account deposit.`,
  },
  {
    q: "Which wallets work?",
    a: "Phantom, Solflare, Backpack, Coinbase Wallet and other Solana Wallet Standard wallets work. On mobile, you can also open SolCleanup in the Phantom or Solflare browser. Batch signing depends on your wallet.",
  },
  {
    q: "How can I customize my share card?",
    a: "After a successful claim, open Share your claim. Choose Paper, Blue or Ink, or add your own background image. Preview the card, then copy, download or share the PNG. SolCleanup leaves your wallet address and transaction IDs off the card.",
  },
];
