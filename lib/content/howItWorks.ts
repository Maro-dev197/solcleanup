import { swapRule } from "@/lib/cleanup";
import { FEE_PERCENT_LABEL, SWAP_LIMIT, SWAP_PERCENT_LABEL, VALUE_THRESHOLD_USD } from "@/lib/config";

export interface HowStep {
  id: string;
  title: string;
  text: string;
  details: string[];
}

export const HOW_STEPS: HowStep[] = [
  {
    id: "scan",
    title: "Scan",
    text: "Paste a public Solana address to check it without connecting or signing. The estimate includes refundable rent, rewards with known prices, extra SOL and any unlocked inactive stake. Each refund counts once.",
    details: [
      "Rewards Finder checks Pump.fun and PumpSwap cashback, trading incentives and creator fees, plus Orca Whirlpools and Kamino farms.",
      "Look for Raydium CLMM fees, farm rewards and LaunchLab creator fees. Meteora checks DAMM v2 and DLMM positions.",
      "Stranded SOL is the excess above the rent minimum. Check a token account, mint or multisig directly to see who can recover it.",
      "Inactive stake includes your original deposit. Withdrawing it closes that stake account.",
    ],
  },
  {
    id: "review",
    title: "Review",
    text: "Connect the same wallet in App. Ready groups eligible rewards and empty accounts. Uncheck anything you want to keep. You receive rewards in their original tokens and your liquidity stays in place.",
    details: [
      `SolCleanup takes ${FEE_PERCENT_LABEL} of each reviewed reward in the asset you claim. Check the fee and net amount before signing. Inactive stake withdrawals are exempt.`,
      `Open Stranded SOL separately as the token owner or mint authority. The account stays open. SolCleanup charges ${FEE_PERCENT_LABEL} of the excess you recover.`,
      `Sweep & Swap also works from Burn. ${swapRule} Choose up to ${SWAP_LIMIT} balances. Try changing the two selections in the example.`,
      `Each sale uses the full balance and its own Jupiter quote. The swap fee is ${SWAP_PERCENT_LABEL} and the rent fee is ${FEE_PERCENT_LABEL} on the original account. A successful sale also returns that account’s rent.`,
      `A missing or failed route leaves the tokens in your wallet. Balances worth $${VALUE_THRESHOLD_USD} or more, unpriced tokens, NFTs, LP and staking tokens are never picked for you. Burns require confirmation and are permanent.`,
    ],
  },
  {
    id: "sign",
    title: "Sign in your wallet",
    text: "Slide to review your selection. SolCleanup rechecks balances and simulates each transaction. If your wallet supports batch signing, you can approve rewards, rent refunds and swaps in one request. Other wallets ask one at a time.",
    details: [
      "Transactions confirm separately. If a later step fails, earlier confirmations still count. Check your receipts on Solscan before retrying.",
      "After a swap, choose Check for more rent to find other refundable accounts.",
      "Open Share card to try Paper, Blue or Ink, or add your own background. Copy, download or share the PNG without your wallet address or transaction IDs.",
    ],
  },
];
