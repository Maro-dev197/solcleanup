"use client";

/**
 * Transparent at the top; blurred with a hairline after 40px of scroll.
 * Desktop: a centred GooeyNav whose active pill follows the page (and, on the
 * landing page, the section in view). Phones (below md) get an app-style
 * tab bar at the bottom (MobileTabBar); md to xl keep a menu button.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUpRight, Menu, X } from "lucide-react";
import { Logo } from "@/components/ui/Logo";
import { ConnectButton } from "@/components/ui/ConnectButton";
import GooeyNav, { type GooeyNavItem } from "@/components/ui/gooey/GooeyNav";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { DISCORD_URL, X_URL } from "@/lib/config";
import { DiscordIcon, XIcon } from "@/components/ui/SocialIcons";
import { useTheme } from "@/lib/theme";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { MobileTabBar } from "./MobileTabBar";

/** One page per topic; the pill marks the page you are on. */
/** Shown only while a wallet is connected. */
const APP_PAGE: GooeyNavItem = { label: "App", href: "/app" };
const PORTFOLIO_PAGE: GooeyNavItem = { label: "Portfolio", href: "/portfolio" };
/** Shown only while an admin wallet is connected. */
const ADMIN_PAGE: GooeyNavItem = { label: "Admin", href: "/control-room" };

const PAGES: GooeyNavItem[] = [
  { label: "Home", href: "/" },
  { label: "Scan", href: "/check" },
  { label: "How it works", href: "/how-it-works" },
  { label: "Rewards", href: "/rewards" },
  { label: "Docs", href: "/docs" },
];

/** Community links, top right (icons) and in the phone menu. */
const SOCIAL = [
  { label: "X (Twitter)", href: X_URL, Icon: XIcon },
  { label: "Discord", href: DISCORD_URL, Icon: DiscordIcon },
].filter((s) => s.href);

function pagesFor(connected: boolean, admin: boolean): GooeyNavItem[] {
  if (!connected) return PAGES;
  const [home, ...rest] = PAGES;
  return [home!, APP_PAGE, ...rest, PORTFOLIO_PAGE, ...(admin ? [ADMIN_PAGE] : [])];
}

function pageIndex(pages: GooeyNavItem[], pathname: string): number {
  const i = pages.findIndex((p) => p.href !== "/" && pathname.startsWith(p.href ?? ""));
  return i === -1 ? 0 : i;
}

/** Palette-matched theme for the vendored GooeyNav. */
const GOOEY_STYLE = {
  "--gn-frame": "var(--frame)",
  "--gn-frame-edge": "var(--frame-edge)",
  "--gn-frame-highlight": "var(--frame-highlight)",
  "--gn-frame-shadow": "0 16px 32px -16px rgb(var(--shadow-ink) / 0.18)",
  "--gn-ink": "var(--text-hi)",
  "--gn-muted": "var(--text-mid)",
  "--gn-pad": "4px",
  "--gn-gap": "2px",
  "--gn-font": "14px",
  "--gn-x": "14px",
  "--gn-y": "8px",
} as const;

/**
 * Frosted frame matching the GooeyNav pill, shown on the side islands once the
 * page scrolls. Desktop only: on smaller screens there's no centre pill, so
 * content would show through the gap between islands; the whole bar frosts instead.
 */
function island(on: boolean): string {
  return `transition-[background-color,box-shadow,backdrop-filter] duration-300 ${
    on
      ? "xl:bg-[var(--frame)] xl:shadow-[inset_0_0_0_1px_var(--frame-edge),0_16px_32px_-16px_rgb(var(--shadow-ink)/0.18)] xl:backdrop-blur-xl"
      : "bg-transparent shadow-none"
  }`;
}

export function Nav() {
  const pathname = usePathname() ?? "/";
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const { publicKey } = useWallet();
  const isAdmin = useIsAdmin();
  const pages = useMemo(() => pagesFor(!!publicKey, isAdmin), [publicKey, isAdmin]);
  const [pending, setPending] = useState<string | null>(null);
  const active = pageIndex(pages, pending ?? pathname);
  useEffect(() => { setPending(null); }, [pathname]);
  useEffect(() => {
    if (!pending) return;
    const timeout = window.setTimeout(() => setPending(null), 8000);
    return () => window.clearTimeout(timeout);
  }, [pending]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const theme = useTheme();
  const onChange = useCallback((index: number) => {
    const href = pages[index]?.href;
    if (href && href !== pathname) setPending(href);
  }, [pages, pathname]);

  // Next disables prefetch in development. Compile the public tab routes together
  // once on localhost, so the first click doesn't have to start a webpack build.
  useEffect(() => {
    if (process.env.NODE_ENV !== "development" || !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return;
    const timer = window.setTimeout(() => {
      for (const { href } of PAGES) {
        if (href && href !== location.pathname) void fetch(href, { method: "HEAD", priority: "low" }).catch(() => {});
      }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <>
    <MobileTabBar connected={!!publicKey} admin={isAdmin} />
    <header
      className={`fixed inset-x-0 top-0 z-40 border-b transition-[background-color,border-color,backdrop-filter] duration-300 ${
        open
          ? "border-line bg-[var(--frame-solid)] backdrop-blur-md"
          : scrolled
            ? "border-transparent bg-transparent max-xl:border-line max-xl:bg-[var(--frame-solid)] max-xl:backdrop-blur-md"
            : "border-transparent bg-transparent"
      }`}
    >
      <AnimatePresence>
        {pending && (
          <motion.div
            key="route-progress"
            aria-hidden
            className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 origin-left bg-accent"
            initial={{ scaleX: 0, opacity: 1 }}
            animate={{ scaleX: 0.85, transition: { duration: 2.5, ease: [0.16, 1, 0.3, 1] } }}
            exit={{ scaleX: 1, opacity: 0, transition: { duration: 0.3 } }}
          />
        )}
      </AnimatePresence>
      {/* No full-width bar on scroll: the logo and actions float as their own framed islands, like the pill nav. */}
      <div className="relative mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-4 px-6">
        <div className={`-ml-3 rounded-full px-3 py-2 ${island(scrolled && !open)}`}>
          <Logo />
        </div>

        <div className="hidden min-w-0 flex-1 justify-center xl:flex">
          <GooeyNav
            ariaLabel="Main"
            key={pages.length}
            items={pages}
            activeIndex={active}
            onChange={onChange}
            theme={theme}
            color={theme === "dark" ? "#F3F1EA" : "#14161B"}
            activeTextColor={theme === "dark" ? "#050505" : "#F7F5EF"}
            particleCount={12}
            spread={40}
            animationTime={560}
            gooeyness={0.5}
            wobble={0.35}
            style={GOOEY_STYLE}
          />
        </div>

        <div className={`-mr-1 flex items-center gap-2 rounded-full p-1 ${island(scrolled && !open)}`}>
          {SOCIAL.map(({ label, href, Icon }) => (
            <a
              key={label}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={label}
              title={label}
              className="hidden size-9 items-center justify-center rounded-full text-mid transition-colors hover:bg-overlay hover:text-hi sm:inline-flex"
            >
              <Icon size={label.startsWith("X") ? 15 : 17} />
            </a>
          ))}
          <ThemeToggle />
          <ConnectButton size="sm" compact menu className="rounded-full!" />
          <button
            type="button"
            className="hidden size-10 items-center justify-center rounded-lg text-mid hover:text-hi md:inline-flex xl:hidden"
            aria-expanded={open}
            aria-controls="mobile-menu"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <X size={18} strokeWidth={1.5} /> : <Menu size={18} strokeWidth={1.5} />}
          </button>
        </div>
      </div>

      <AnimatePresence>
        {open && (
          <motion.nav
            id="mobile-menu"
            aria-label="Main"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="hidden border-t border-line px-6 py-2 md:block xl:hidden"
          >
            <ul>
              {[...pages, ...SOCIAL.map(({ label, href }) => ({ label, href }))].map((l) => {
                const external = l.href?.startsWith("http");
                return (
                  <li key={l.label}>
                    <Link
                      href={l.href!}
                      prefetch={!external}
                      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                      onClick={() => setOpen(false)}
                      className="flex h-12 items-center gap-2 text-16 text-mid hover:text-hi"
                    >
                      {l.label}
                      {external && <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden />}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </motion.nav>
        )}
      </AnimatePresence>
    </header>
    </>
  );
}
