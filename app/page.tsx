import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import { JsonLd } from "@/components/seo/JsonLd";
import { Footer } from "@/components/site/Footer";
import { Hero } from "@/components/landing/Hero";

export const metadata: Metadata = pageMetadata({
  title: "SolCleanup · Close empty Solana token accounts and reclaim SOL rent",
  absoluteTitle: true,
  description:
    "Close empty Solana token accounts and reclaim their SOL rent. Check your estimated return after service fees before signing in your wallet.",
  path: "/",
});

const APP_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: SITE_NAME,
  url: SITE_URL,
  applicationCategory: "FinanceApplication",
  operatingSystem: "Web",
  description:
    "Finds the empty token accounts in a Solana wallet and closes them so the rent they hold returns to the wallet. Non-custodial: transactions are built in the browser and signed by your own wallet.",
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
    description: "Scanning is free. Service fees apply to successful recoveries. See Docs for rates.",
    url: `${SITE_URL}/docs#fees`,
  },
  publisher: { "@id": `${SITE_URL}/#organization` },
};

/** Home: one message, one action. Each topic has its own page. */
export default function Home() {
  return (
    <>
      <JsonLd data={APP_JSON_LD} />
      <main id="main">
        <Hero />
      </main>
      <Footer seamless />
    </>
  );
}
