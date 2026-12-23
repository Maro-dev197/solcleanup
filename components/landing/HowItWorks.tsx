"use client";

import { motion, useScroll, useSpring } from "framer-motion";
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { HOW_STEPS } from "@/lib/content/howItWorks";
import { Marker } from "@/components/docs/ApprovalSheet";
import { ExampleLedger } from "./ExampleLedger";

function Step({ index, active, selected, toggle }: {
  index: number;
  active: boolean;
  selected: string[];
  toggle: (name: string) => void;
}) {
  const s = HOW_STEPS[index]!;
  return (
    <section
      id={s.id}
      aria-labelledby={`${s.id}-title`}
      className={`scroll-mt-28 pt-20 lg:flex lg:flex-col lg:justify-center ${index === HOW_STEPS.length - 1 ? "lg:min-h-[70vh]" : "lg:min-h-[88vh]"} lg:pt-0`}
    >
      <h2 id={`${s.id}-title`} className="heading flex items-center gap-4 text-32 font-medium text-hi lg:text-48">
        <span className="relative flex rounded-full bg-base">
          <Marker n={index + 1} on={active} tone="ink" className="size-7! text-12!" />
        </span>
        {s.title}
      </h2>
      {/* Phones and tablets: this step's ledger comes first, under its title. */}
      <div className="mt-8 max-w-[480px] lg:hidden">
        <ExampleLedger step={index} selected={selected} toggle={toggle} />
      </div>
      <p className="mt-8 lg:mt-5 max-w-[60ch] text-16 leading-7 text-mid lg:pl-11">{s.text}</p>
      <ul className="mt-6 space-y-2.5 lg:pl-11">
        {s.details.map((d) => (
          <li key={d} className="flex items-start gap-3 text-14 text-mid">
            <Check size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-meta" aria-hidden />
            {d}
          </li>
        ))}
      </ul>
      {s.id === "review" && <a href="/docs#fees" className="mt-4 inline-block text-14 text-accent-ink underline lg:ml-11">See service fees in Docs</a>}
    </section>
  );
}

export function HowItWorks() {
  const [active, setActive] = useState(0);
  const [selected, setSelected] = useState(["KMNO", "MET"]);
  function toggle(name: string) {
    setSelected((current) => current.includes(name) ? current.filter((n) => n !== name) : [...current, name]);
  }
  const steps = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sections = Array.from(steps.current!.querySelectorAll("section"));
    const header = steps.current!.previousElementSibling!;
    // Use a narrow band at the viewport midpoint, including on wide, short screens.
    let observer: IntersectionObserver;
    function watch() {
      observer?.disconnect();
      const edge = Math.max(0, Math.floor(window.innerHeight / 2) - 1);
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(entry.target === header ? 0 : sections.indexOf(entry.target as HTMLElement));
        }
      }, { rootMargin: `-${edge}px 0px -${edge}px 0px` });
      observer.observe(header);
      sections.forEach((section) => observer.observe(section));
    }
    watch();
    window.addEventListener("resize", watch);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", watch);
    };
  }, []);
  const { scrollYProgress } = useScroll({ target: steps, offset: ["start center", "end center"] });
  const progress = useSpring(scrollYProgress, { stiffness: 120, damping: 30, mass: 0.4 });

  return (
    <section id="how" className="mx-auto w-full max-w-[1200px] scroll-mt-24 px-6" aria-labelledby="how-title">
      <div className="grid grid-cols-1 gap-x-20 lg:grid-cols-[minmax(0,1fr)_460px]">
        <div className="min-w-0">
          <header className="lg:flex lg:min-h-[72vh] lg:flex-col lg:justify-center">
            <h1 id="how-title" className="display max-w-[12ch] text-48 font-medium text-hi md:text-72">
              Three steps. One approval.
            </h1>
            <p className="mt-6 max-w-[46ch] text-20 leading-8 text-mid">
              Follow a sample wallet from scan to receipt. Try a swap and see how a wallet with batch signing handles several claims at once.
            </p>
            <ol aria-label="Steps" className="mt-10 flex flex-wrap gap-x-8 gap-y-3">
              {HOW_STEPS.map((s, i) => (
                <li key={s.title}>
                  <a
                    href={`#${s.id}`}
                    aria-current={active === i ? "step" : undefined}
                    className={`flex items-center gap-2.5 text-16 transition-colors duration-300 ${active === i ? "text-hi" : "text-meta hover:text-hi"}`}
                  >
                    <Marker n={i + 1} on={active === i} tone="ink" />
                    {s.title}
                  </a>
                </li>
              ))}
            </ol>
          </header>

          <div ref={steps} className="relative">
            {/* The rail: fills as the reader moves through the steps. */}
            <span aria-hidden className="absolute bottom-[18vh] left-[13.5px] top-[30vh] hidden w-px bg-line lg:block">
              <motion.span style={{ scaleY: progress }} className="absolute inset-0 origin-top bg-accent motion-reduce:transform-none!" />
            </span>
            {HOW_STEPS.map((s, i) => (
              <Step key={s.title} index={i} active={active === i} selected={selected} toggle={toggle} />
            ))}
          </div>
        </div>

        {/* The ledger stays beside the steps and follows them. */}
        <aside aria-label="Example wallet" className="hidden lg:block">
          <div className="sticky top-28 pt-[clamp(0px,calc(50vh-365px),14vh)]">
            <ExampleLedger step={active} selected={selected} toggle={toggle} />
            <p className="mt-4 text-center text-12 text-meta">
              Sample balances only. No wallet or signature needed.
            </p>
          </div>
        </aside>
      </div>
    </section>
  );
}
