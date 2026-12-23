import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { Providers } from "./providers";
import { THEME_SCRIPT } from "@/lib/theme-script";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import { DISCORD_URL, GITHUB_URL, X_URL } from "@/lib/config";
import { JsonLd } from "@/components/seo/JsonLd";
import { Nav } from "@/components/site/Nav";
import "./globals.css";

const SAME_AS = [X_URL, DISCORD_URL, GITHUB_URL].filter((u) => u.startsWith("https://"));

const DEFAULT_TITLE = "SolCleanup · Close empty Solana token accounts and reclaim SOL rent";
const DEFAULT_DESCRIPTION =
  "Close empty Solana token accounts and reclaim their SOL rent. Check your estimated return after service fees before signing in your wallet.";
const GOOGLE_VERIFICATION = process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION?.trim();

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: DEFAULT_TITLE, template: "%s · SolCleanup" },
  description: DEFAULT_DESCRIPTION,
  applicationName: SITE_NAME,
  authors: [{ name: SITE_NAME, url: SITE_URL }],
  creator: SITE_NAME,
  publisher: SITE_NAME,
  openGraph: {
    siteName: SITE_NAME,
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    url: "/",
    type: "website",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
  },
  // Use fresh cache keys for browsers that saved the previous mark.
  icons: {
    icon: { url: "/icon.svg?v=tray-1", type: "image/svg+xml", sizes: "any" },
    apple: "/logo.png?v=tray-1",
  },
  ...(GOOGLE_VERIFICATION ? { verification: { google: GOOGLE_VERIFICATION } } : {}),
};

/** Site-wide structured data: the website and the organization behind it. */
const SITE_JSON_LD = [
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${SITE_URL}/#website`,
    name: SITE_NAME,
    url: SITE_URL,
    description: DEFAULT_DESCRIPTION,
    inLanguage: "en",
    publisher: { "@id": `${SITE_URL}/#organization` },
  },
  {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${SITE_URL}/#organization`,
    name: SITE_NAME,
    url: SITE_URL,
    logo: { "@type": "ImageObject", url: `${SITE_URL}/logo.png`, width: 512, height: 512 },
    ...(SAME_AS.length > 0 ? { sameAs: SAME_AS } : {}),
  },
];

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F7F5EF" },
    { media: "(prefers-color-scheme: dark)", color: "#050505" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover", // lets the phone tab bar respect the home-indicator safe area
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        {/* Sets data-theme before first paint so there is no light/dark flash. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[100] focus:rounded-lg focus:bg-raised focus:px-4 focus:py-2 focus:text-14"
        >
          Skip to content
        </a>
        <JsonLd data={SITE_JSON_LD} />
        <Providers>
          {/* One nav for every page, so it stays mounted across navigations and the pill can animate between tabs. */}
          <Nav />
          {children}
        </Providers>
      </body>
    </html>
  );
}
