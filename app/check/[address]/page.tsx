/**
 * Shareable wallet or mint check at /check/<address>. Scanned on the server (cached,
 * rate limited, time-boxed) and rendered as aggregate numbers only. Never
 * indexed: search engines shouldn't list wallet addresses, but the link still
 * previews when shared.
 */
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { PageShell } from "@/components/site/PageShell";
import { AddressCheck } from "@/components/landing/AddressCheck";
import { parseAddress } from "@/lib/address";
import { mintCopy } from "@/lib/mintPreview";
import { absoluteUrl } from "@/lib/site";
import { formatSol, plural, shortAddress } from "@/lib/format";
import { checkForPage } from "@/lib/server/checkScan";

type Props = { params: Promise<{ address: string }> };

/** The canonical base58 form, or null for an invalid address. */
async function addressFrom(params: Props["params"]): Promise<string | null> {
  const { address } = await params;
  const key = parseAddress(address);
  return key ? key.toBase58() : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const address = await addressFrom(params);
  if (!address) notFound();
  const r = await checkForPage(address);
  const short = shortAddress(address, 4);
  if (r.ok && r.kind === "mint") {
    const { title, description, status } = mintCopy(r.mint);
    const localHost = process.env.NODE_ENV === "development" && !process.env.NEXT_PUBLIC_SITE_URL
      ? (await headers()).get("host") : null;
    const url = localHost && /^(localhost|127\.0\.0\.1):\d{1,5}$/.test(localHost)
      ? `http://${localHost}/check/${address}` : absoluteUrl(`/check/${address}`);
    const image = {
      url: `${url}/opengraph-image?v=m1-${r.mint.excess}-${r.mint.authority}`,
      type: "image/png", width: 1200, height: 630, alt: `${title}. ${status}.`,
    };
    return {
      title, description, robots: { index: false, follow: false }, alternates: { canonical: url },
      openGraph: { title, description, url, type: "website", siteName: "SolCleanup", images: [image] },
      twitter: { card: "summary_large_image", site: "@solcleanupxyz", title, description, images: [image] },
    };
  }
  const t = r.ok ? r.summary.totals : null;
  const title = t && t.closable > 0 ? `${formatSol(t.reclaimableLamports)} SOL locked in ${plural(t.closable, "empty account")}` : `Solana address check for ${short}`;
  const description =
    t && t.closable > 0
      ? `Wallet ${short} has ${plural(t.closable, "empty token account")} holding ${formatSol(t.reclaimableLamports)} SOL of rent. Check yours for free; it's read-only.`
      : `Check ${short} for stranded SOL, rent and rewards. No wallet connection or signature needed.`;
  return {
    title,
    description,
    robots: { index: false, follow: false },
    alternates: { canonical: `/check/${address}` },
    openGraph: { title, description, url: `/check/${address}`, type: "website", siteName: "SolCleanup" },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function CheckAddressPage({ params }: Props) {
  const address = await addressFrom(params);
  if (!address) notFound();
  const r = await checkForPage(address);
  return (
    <PageShell>
      <AddressCheck address={address} initial={r.ok && r.kind === "wallet" ? r.summary : null} />
    </PageShell>
  );
}
