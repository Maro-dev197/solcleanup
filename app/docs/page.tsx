import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { Footer } from "@/components/site/Footer";
import { DocsView } from "@/components/docs/DocsView";
import { MAX_SPONSORED } from "@/lib/gasless";

export const metadata: Metadata = pageMetadata({
  title: "Solana claims, swaps and wallet approvals",
  description:
    "Learn how to scan a Solana wallet, close empty accounts with gasless cleanup, check OpenOrders and .sol domains, and review NFT burns, rewards and swaps.",
  path: "/docs",
});

export default function Docs() {
  return (
    <>
      <DocsView maxSponsored={MAX_SPONSORED} />
      <Footer />
    </>
  );
}
