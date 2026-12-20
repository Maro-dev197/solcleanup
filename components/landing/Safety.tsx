import { Reveal } from "@/components/ui/Reveal";
import { swapRule } from "@/lib/cleanup";
import { SWAP_PERCENT_LABEL, FEE_PERCENT_LABEL, VALUE_THRESHOLD_USD } from "@/lib/config";

interface Rule {
  title: string;
  body: string;
}

/** Eight rules in three groups a visitor can hold in their head. */
const GROUPS: { title: string; rules: Rule[] }[] = [
  {
    title: "Your keys and your data",
    rules: [
      {
        title: "Keys never leave your wallet",
        body: "No seed phrase, no private key. Transactions are built in your browser and signed by your wallet. No server holds anything.",
      },
      {
        title: "No tracking of wallet contents",
        body: "No analytics on what you hold. Jupiter receives token mints for pricing. Swap quotes include the amount and a temporary trading address.",
      },
    ],
  },
  {
    title: "What can be closed",
    rules: [
      {
        title: "Only zero-balance accounts",
        body: `Empty accounts are selected by default. ${swapRule} The Burn tab routes eligible selections to swap review. Failed swaps never fall back to burning.`,
      },
      {
        title: "Nothing with value is pre-selected",
        body: "The default selection includes eligible rewards and empty accounts. You choose which tokens to burn and confirm each burn by name.",
      },
      {
        title: "NFTs, LP and staking tokens are off-limits",
        body: `NFTs, LP and staking tokens and anything worth $${VALUE_THRESHOLD_USD} or more are flagged and never picked for you. Frozen accounts and wrapped SOL are locked completely.`,
      },
      {
        title: "Unusual accounts are skipped",
        body: "Frozen accounts, accounts with a close authority that isn't you, and Token-2022 accounts holding withheld fees are left alone.",
      },
    ],
  },
  {
    title: "The moment you sign",
    rules: [
      {
        title: "Re-checked, then simulated",
        body: "Every selected account is read again right before signing. Changed balances can stop the action. A transaction that fails simulation never reaches your wallet.",
      },
      {
        title: "The fee can't be taken on its own",
        body: `The ${FEE_PERCENT_LABEL} fee on rewards, rent and stranded SOL is part of each claim. Swaps carry a ${SWAP_PERCENT_LABEL} fee. If a transaction fails, only network fees may apply.`,
      },
    ],
  },
];

export function Safety() {
  return (
    <section id="safety" className="mx-auto w-full max-w-[1200px] scroll-mt-24 px-6" aria-labelledby="safety-title">
      <Reveal>
        <h1 id="safety-title" className="heading max-w-[720px] text-32 font-medium text-hi md:text-48">
          Built so you can&apos;t lose anything that matters
        </h1>
        <p className="mt-6 max-w-[560px] text-16 text-mid">
          Check balances without signing. Review each claim, stake withdrawal or swap before approving it in your wallet.
        </p>
      </Reveal>
      <div className="mt-12 grid gap-12 border-t border-line pt-12 md:mt-16 lg:grid-cols-3 lg:gap-16">
        {GROUPS.map((g, gi) => (
          <Reveal key={g.title} delay={gi * 0.06}>
            <h2 className="text-20 font-medium text-hi">{g.title}</h2>
            <ul className="mt-6 space-y-6">
              {g.rules.map((r) => (
                <li key={r.title}>
                  <p className="text-16 text-hi">{r.title}</p>
                  <p className="mt-1 text-14 text-mid">{r.body}</p>
                </li>
              ))}
            </ul>
          </Reveal>
        ))}
      </div>
    </section>
  );
}
