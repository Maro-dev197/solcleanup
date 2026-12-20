import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { PageShell } from "@/components/site/PageShell";
import { AddressCheck } from "@/components/landing/AddressCheck";

export const metadata: Metadata = pageMetadata({
  title: "Check Solana addresses for stranded SOL, rewards and rent",
  description:
    "Find refundable rent, unclaimed rewards and excess SOL. Scan a wallet, mint, token account or multisig without connecting.",
  path: "/check",
});

export default function CheckPage() {
  return (
    <PageShell>
      <AddressCheck />
    </PageShell>
  );
}
