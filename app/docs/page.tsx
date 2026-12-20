import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { Footer } from "@/components/site/Footer";
import { DocsView } from "@/components/docs/DocsView";

export const metadata: Metadata = pageMetadata({
  title: "Solana claims, swaps and wallet approvals",
  description:
    "Learn how Rewards Finder, Stranded SOL and Sweep & Swap work, what you can claim with rent, and how to review several transactions in one wallet request.",
  path: "/docs",
});

export default function Docs() {
  return (
    <>
      <DocsView />
      <Footer />
    </>
  );
}
