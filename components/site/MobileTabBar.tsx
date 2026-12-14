"use client";

/**
 * Phone navigation: an app-style tab bar floating at the bottom of the screen.
 * The selected tab sits on a cornflower pill. When the selection changes, the
 * pill lifts into a clear glass lens (the same motion as LensTabs) that
 * magnifies the icons and labels it slides over, then settles back into a pill
 * on the new tab. "More" opens a glass sheet above the bar with the rest of the
 * pages and the community links.
 *
 * Shown below md only; md and up keep the header nav. Reduced motion: the pill
 * moves without the lens.
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion, useSpring, useTransform } from "framer-motion";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from "react";
import {
  ArrowUpRight,
  BookOpen,
  ChartColumnBig,
  CircleHelp,
  Ellipsis,
  Gift,
  House,
  Layers,
  ScanSearch,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import { DISCORD_URL, X_URL } from "@/lib/config";
import { DiscordIcon, XIcon } from "@/components/ui/SocialIcons";

type Icon = ComponentType<{ size?: number; strokeWidth?: number; className?: string; "aria-hidden"?: boolean }>;
type Tab = { key: string; label: string; href?: string; Icon: Icon };
type Extra = { label: string; href: string; Icon: Icon; external?: boolean };

const SPRING = { stiffness: 380, damping: 26, mass: 0.9 };
const MORE = "more";

const HOME: Tab = { key: "/", label: "Home", href: "/", Icon: House };
const SCAN: Tab = { key: "/check", label: "Scan", href: "/check", Icon: ScanSearch };
const APP: Tab = { key: "/app", label: "App", href: "/app", Icon: Layers };
const PORTFOLIO: Tab = { key: "/portfolio", label: "Portfolio", href: "/portfolio", Icon: ChartColumnBig };
const REWARDS: Tab = { key: "/rewards", label: "Rewards", href: "/rewards", Icon: Gift };
const MORE_TAB: Tab = { key: MORE, label: "More", Icon: Ellipsis };

const SOCIAL_EXTRAS: Extra[] = [
  { label: "X (Twitter)", href: X_URL, Icon: XIcon as Icon, external: true },
  { label: "Discord", href: DISCORD_URL, Icon: DiscordIcon as Icon, external: true },
].filter((s) => s.href);

function layout(connected: boolean, admin: boolean): { tabs: Tab[]; extras: Extra[] } {
  const pages: Extra[] = [
    ...(connected ? [{ label: "Scan a wallet", href: "/check", Icon: ScanSearch }] : []),
    { label: "How it works", href: "/how-it-works", Icon: Workflow },
    { label: "FAQ", href: "/faq", Icon: CircleHelp },
    { label: "Docs", href: "/docs", Icon: BookOpen },
    ...(admin ? [{ label: "Admin", href: "/control-room", Icon: ShieldCheck }] : []),
  ];
  const tabs = connected ? [HOME, APP, PORTFOLIO, REWARDS, MORE_TAB] : [HOME, SCAN, REWARDS, MORE_TAB];
  return { tabs, extras: [...pages, ...SOCIAL_EXTRAS] };
}

/** The tab that owns this path; pages that live under "More" light up the More tab. */
function tabFor(tabs: Tab[], pathname: string): string {
  const hit = tabs.find((t) => t.href && (t.href === "/" ? pathname === "/" : pathname.startsWith(t.href)));
  return hit?.key ?? MORE;
}

export function MobileTabBar({ connected, admin }: { connected: boolean; admin: boolean }) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const reduce = useReducedMotion();
  const { tabs, extras } = useMemo(() => layout(connected, admin), [connected, admin]);

  const [moreOpen, setMoreOpen] = useState(false);
  /** Where a tap is taking us, so the lens moves at once instead of waiting for the route. */
  const [pending, setPending] = useState<string | null>(null);
  const routeTab = tabFor(tabs, pathname);
  const value = moreOpen ? MORE : (pending ?? routeTab);

  useEffect(() => {
    setPending(null);
    setMoreOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMoreOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moreOpen]);

  // ---- Lens geometry (same model as LensTabs) ----
  const track = useRef<HTMLDivElement>(null);
  const items = useRef(new Map<string, HTMLElement>());
  const [ready, setReady] = useState(false);
  const [trackW, setTrackW] = useState(0);

  const x = useSpring(0, SPRING);
  const w = useSpring(0, SPRING);
  const lens = useMotionValue(0);
  const scaleX = useTransform(lens, (l) => 1 + l * 0.12);
  const scaleY = useTransform(lens, (l) => 1 + l * 0.22);
  const fill = useTransform(lens, (l) => 1 - l);
  const glass = useTransform(lens, (l) => Math.min(1, l * 1.6));
  const copyX = useTransform(x, (v) => -v);

  const place = useCallback(
    (jump: boolean) => {
      const el = items.current.get(value);
      if (!el) return;
      if (jump) {
        x.jump(el.offsetLeft);
        w.jump(el.offsetWidth);
      } else {
        x.set(el.offsetLeft);
        w.set(el.offsetWidth);
      }
    },
    [value, x, w],
  );

  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const measure = () => {
      setTrackW(el.offsetWidth);
      place(true);
    };
    measure();
    setReady(true);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs.length]);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (reduce) return place(true);
    place(false);
    const c = animate(lens, [lens.get(), 1, 1, 0], { duration: 0.55, times: [0, 0.16, 0.55, 1], ease: ["easeOut", "linear", "easeInOut"] });
    return () => c.stop();
  }, [value, reduce, place, lens]);

  const go = (e: React.MouseEvent<HTMLAnchorElement>, t: Tab) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setMoreOpen(false);
    if (!t.href || t.key === routeTab) return;
    setPending(t.key);
    router.push(t.href);
  };

  const itemCls = "relative z-10 flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[20px] py-2 text-12 font-medium";

  return (
    <>
      {/* Tap outside the sheet to close it. */}
      <AnimatePresence>
        {moreOpen && (
          <motion.button
            type="button"
            aria-label="Close menu"
            tabIndex={-1}
            onClick={() => setMoreOpen(false)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-40 bg-[rgb(var(--shadow-ink)/0.18)] backdrop-blur-[2px] md:hidden"
          />
        )}
      </AnimatePresence>

      <nav
        aria-label="Main"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(10px,env(safe-area-inset-bottom))] md:hidden"
      >
        <AnimatePresence>
          {moreOpen && (
            <motion.div
              id="more-sheet"
              initial={{ opacity: 0, y: 16, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.98 }}
              transition={{ type: "spring", stiffness: 420, damping: 34 }}
              className="glass pointer-events-auto mx-auto mb-2 max-w-[440px] origin-bottom-right overflow-hidden rounded-[26px] border border-line p-1.5"
            >
              <ul>
                {extras.map(({ label, href, Icon, external }) => {
                  const here = !external && pathname.startsWith(href);
                  return (
                    <li key={label}>
                      <Link
                        href={href}
                        {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                        onClick={() => setMoreOpen(false)}
                        aria-current={here ? "page" : undefined}
                        className={`flex h-12 items-center gap-3 rounded-[20px] px-4 text-16 transition-colors ${
                          here ? "bg-overlay text-hi" : "text-mid hover:bg-overlay hover:text-hi"
                        }`}
                      >
                        <Icon size={18} strokeWidth={1.75} aria-hidden />
                        <span className="flex-1">{label}</span>
                        {external && <ArrowUpRight size={16} strokeWidth={1.5} className="text-meta" aria-hidden />}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </motion.div>
          )}
        </AnimatePresence>

        <div
          ref={track}
          className="glass pointer-events-auto relative isolate mx-auto flex max-w-[440px] rounded-[26px] border border-line p-1.5"
        >
          {/* The pill: cornflower fill with a soft glow, under the labels. */}
          <motion.span
            aria-hidden
            style={{ x, width: w, scaleX, scaleY, opacity: ready ? 1 : 0 }}
            className="absolute bottom-1.5 left-0 top-1.5 z-0 rounded-[20px]"
          >
            <motion.span
              style={{ opacity: fill }}
              className="absolute inset-0 rounded-[20px] bg-[linear-gradient(140deg,#8db0f4_0%,var(--accent)_45%,var(--chart-bar)_100%)] shadow-[inset_0_1px_0_rgb(255_255_255/0.45),0_10px_24px_-8px_rgb(100_149_237/0.7)]"
            />
          </motion.span>

          {tabs.map((t) => {
            const on = t.key === value;
            const colour = `transition-colors duration-300 ${on ? "text-[var(--on-accent)]" : "text-meta"}`;
            const inner = (
              <>
                <t.Icon size={20} strokeWidth={on ? 2 : 1.75} aria-hidden className={colour} />
                <span className={`max-w-full truncate px-1 ${colour}`}>{t.label}</span>
              </>
            );
            const ref = (el: HTMLElement | null) => {
              if (el) items.current.set(t.key, el);
              else items.current.delete(t.key);
            };
            return t.href ? (
              <Link key={t.key} ref={ref} href={t.href} onClick={(e) => go(e, t)} aria-current={t.key === routeTab ? "page" : undefined} className={itemCls}>
                {inner}
              </Link>
            ) : (
              <button
                key={t.key}
                ref={ref}
                type="button"
                aria-expanded={moreOpen}
                aria-controls="more-sheet"
                onClick={() => setMoreOpen((o) => !o)}
                className={itemCls}
              >
                {inner}
              </button>
            );
          })}

          {/* The lens: clear glass over the bar, holding a magnified copy of the tabs. */}
          {!reduce && (
            <motion.span
              aria-hidden
              style={{ x, width: w, scaleX, scaleY, opacity: glass }}
              className="pointer-events-none absolute bottom-1.5 left-0 top-1.5 z-20 overflow-hidden rounded-[20px] [background:var(--lens-glass)] shadow-[inset_0_1px_0_var(--lens-rim),inset_0_-1px_0_var(--lens-rim),inset_0_3px_7px_rgb(var(--shadow-ink)/0.16),inset_1px_0_1px_rgb(255_80_150/0.16),inset_-1px_0_1px_rgb(0_170_255/0.18),0_10px_24px_-10px_rgb(var(--shadow-ink)/0.45)]"
            >
              <motion.span style={{ x: copyX, width: trackW }} className="absolute -top-1.5 left-0 flex p-1.5">
                {tabs.map((t) => (
                  <span key={t.key} className={`${itemCls} text-hi`}>
                    <t.Icon size={20} strokeWidth={1.75} aria-hidden />
                    <span className="max-w-full truncate px-1">{t.label}</span>
                  </span>
                ))}
              </motion.span>
            </motion.span>
          )}
        </div>
      </nav>
    </>
  );
}
