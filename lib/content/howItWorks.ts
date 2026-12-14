/**
 * The three steps on /how-it-works. One array feeds the visible page and the
 * HowTo structured data, so they can't drift. Numbers come from lib/config.
 */
import { FEE_PERCENT_LABEL, MAX_CLOSES_PER_TX, VALUE_THRESHOLD_USD } from "@/lib/config";

export interface HowStep {
  title: string;
  text: string;
  /** Short facts shown under the step on the page (not in the structured data). */
  details: string[];
}

export const HOW_STEPS: HowStep[] = [
  {
    title: "Scan",
    text: `SolCleanup reads every account your wallet owns under both Solana token programs, then checks each token's price and settings. Accounts holding zero tokens are marked Empty and picked for you. Balances worth under $${VALUE_THRESHOLD_USD} can be burned and closed, but only if you pick them. Anything worth $${VALUE_THRESHOLD_USD} or more, tokens with no price, NFTs, LP and staking tokens are never picked for you, and accounts that can't be closed safely can't be selected at all.`,
    details: ["Read-only: nothing to sign yet", "Works for any address, without connecting", "Prices come from Jupiter, by public mint address only"],
  },
  {
    title: "Review",
    text: `Before your wallet opens, you see exactly what you get: the rent, the ${FEE_PERCENT_LABEL} service fee, the estimated network fee and the net amount. The selected accounts are read again to confirm nothing changed, and every transaction is simulated against the live chain.`,
    details: ["Empty accounts must still hold zero", "Tokens you chose to burn must still hold the balance you saw", "A transaction that fails simulation never reaches your wallet"],
  },
  {
    title: "Sign once",
    text: `Accounts close in transactions of up to ${MAX_CLOSES_PER_TX}. The fee is paid inside the same transaction as the closes, so it can only be paid if they succeed. One approval covers every transaction, and each one links to Solscan when it lands.`,
    details: ["The rent goes straight to your wallet", "No token approvals, no transfers of your tokens", "All instructions succeed together, or none do"],
  },
];
