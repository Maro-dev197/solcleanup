import path from "node:path";
import type { NextConfig } from "next";

/**
 * Content Security Policy. Scripts only from this site (inline allowed for the
 * theme script and Next.js bootstrapping), no plugins, no <base> hijacking,
 * forms only to this site, and the site can't be framed (clickjacking).
 * Wallet SDKs talk to their own APIs, so connect-src allows any HTTPS/WSS host;
 * Solflare's web wallet runs in an iframe from connect.solflare.com.
 */
const dev = process.env.NODE_ENV !== "production";
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https: wss:${dev ? " http://localhost:* ws://localhost:*" : ""}`,
  "frame-src https://connect.solflare.com https://solflare.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(dev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const nextConfig: NextConfig = {
  // Netlify provides the deploy context at build time. Inline only the
  // non-sensitive decision so Functions need no runtime context variable.
  env: {
    SC_DISABLE_SPONSOR: process.env.NETLIFY === "true" && process.env.CONTEXT !== "production" ? "1" : "0",
  },
  outputFileTracingRoot: path.join(__dirname),
  reactStrictMode: true,
  // Keep the navbar pages compiled when switching among them during development.
  onDemandEntries: { maxInactiveAge: 30 * 60_000, pagesBufferLength: 16 },
  // Preview images rendered on demand read Geist from node_modules at runtime;
  // file tracing can't see that, so ship the font files with those functions.
  outputFileTracingIncludes: {
    "/check/**": [
      "./node_modules/geist/dist/fonts/geist-sans/Geist-Regular.ttf",
      "./node_modules/geist/dist/fonts/geist-sans/Geist-SemiBold.ttf",
      "./node_modules/geist/dist/fonts/geist-mono/GeistMono-Medium.ttf",
    ],
  },
  poweredByHeader: false,
  async redirects() {
    return [{ source: "/discover", destination: "/check", permanent: false }];
  },
  images: {
    // Token logos come from many hosts; we render them with a plain <img> and
    // a fallback, so no remote image optimisation is configured.
    unoptimized: true,
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "framer-motion"],
  },
  // `ws` (pulled in by @solana/web3.js) optionally requires these native
  // speed-ups and works fine without them. npm sometimes leaves them out, which
  // used to crash the server build, so never bundle them.
  webpack(config, { isServer }) {
    if (isServer) {
      config.externals = [...(Array.isArray(config.externals) ? config.externals : [config.externals]), { "utf-8-validate": "commonjs utf-8-validate", bufferutil: "commonjs bufferutil" }];
    }
    return config;
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: CSP },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // HTTPS only, for two years, once deployed (browsers ignore this on http://localhost).
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
        ],
      },
    ];
  },
};

export default nextConfig;
