import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { HOW_STEPS } from "@/lib/content/howItWorks";
import { SITE_URL } from "@/lib/site";
import { JsonLd } from "@/components/seo/JsonLd";
import { PageShell } from "@/components/site/PageShell";
import { HowItWorks } from "@/components/landing/HowItWorks";
import { ClosingCta } from "@/components/landing/ClosingCta";

const title = "How to claim Solana rewards, recover rent and swap tokens";
const description = "Follow a sample wallet through Rewards Finder, Stranded SOL and Sweep & Swap. See how supported wallets can sign several transactions in one approval.";

export const metadata: Metadata = pageMetadata({
  title,
  description,
  path: "/how-it-works",
  ownImage: true,
});

const HOWTO_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "HowTo",
  name: title,
  description,
  tool: [{ "@type": "HowToTool", name: "A Solana wallet such as Phantom, Solflare or Backpack" }],
  step: HOW_STEPS.map((s, i) => ({
    "@type": "HowToStep",
    position: i + 1,
    name: s.title,
    text: [s.text, ...s.details].join(" "),
    url: `${SITE_URL}/how-it-works#${s.id}`,
  })),
};

export default function HowItWorksPage() {
  return (
    <PageShell>
      <JsonLd data={HOWTO_JSON_LD} />
      <HowItWorks />
      <ClosingCta />
    </PageShell>
  );
}
