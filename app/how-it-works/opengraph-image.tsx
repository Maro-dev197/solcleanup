import { genericOgImage, domainOf, OG_SIZE } from "@/lib/og";
import { SITE_URL } from "@/lib/site";

export const alt = "How to recover rent, claim rewards and swap tokens with SolCleanup";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function Image() {
  return genericOgImage(domainOf(SITE_URL), ["Scan, review, sign.", "Rent, rewards and swaps."]);
}
