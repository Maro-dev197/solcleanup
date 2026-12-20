import { ImageResponse } from "next/og";
import { mintCopy, type MintPreview } from "./mintPreview";
import { OG, OG_SIZE, OgMark, fontOptions } from "./og";

// Draw fine engraving at the final resolution, with a distinct phase for each mint.
function MintSeal({ address }: { address: string }) {
  const phase = Array.from(address).reduce((n, c) => (31 * n + c.charCodeAt(0)) % 360, 0) * Math.PI / 180;
  function point(a: number, r: number) {
    return `${(932 + Math.cos(a) * r).toFixed(1)} ${(315 + Math.sin(a) * r).toFixed(1)}`;
  }
  let petals = "", lines = "", ticks = "";
  for (let i = 0; i < 36; i++) {
    const t = i / 35;
    lines += `M${470 + i * 9} -5 C920 55 845 ${320 - i * 3} 1210 ${184 - i * 5}`;
    lines += `M${350 + i * 10} 635 C705 ${465 + i * 4} 970 565 1210 ${365 + i * 7}`;
    for (let j = 0; j < 320; j++) {
      const a = j * Math.PI / 160;
      const r = 143 + 63 * t + 19 * Math.sin(16 * a + phase + 6 * t) + 12 * Math.cos(8 * a - 4 * t);
      petals += (j ? "L" : "M") + point(a, r);
    }
    petals += "Z";
  }
  for (let i = 0; i < 120; i++) {
    const a = i * Math.PI / 60;
    ticks += `M${point(a, 103)}L${point(a, i % 5 ? 110 : 114)}`;
  }
  return (
    <svg width={1200} height={630} viewBox="0 0 1200 630" style={{ position: "absolute", top: 0, left: 0 }}>
      <path d={lines} fill="none" stroke="#365788" strokeWidth="0.85" />
      <path d={petals} fill="none" stroke={OG.accentInk} strokeWidth="0.95" />
      <circle cx="932" cy="315" r="119" fill={OG.ink} stroke={OG.accentInk} strokeWidth="2" />
      <path d={ticks} fill="none" stroke={OG.accent} strokeWidth="2" />
      <circle cx="932" cy="315" r="98" fill="none" stroke={OG.accent} strokeWidth="2" />
      <circle cx="932" cy="315" r="93" fill={OG.accentInk} />
      <path d="M878 293L900 271H986L964 293Z M878 304H964L986 326H900Z M878 359L900 337H986L964 359Z" fill={OG.ink} />
    </svg>
  );
}

export async function mintOgImage(mint: MintPreview, domain: string) {
  const { amount, short, status } = mintCopy(mint);
  // Reserve space for the unit and seal even at full lamport precision.
  const size = Math.min(128, Math.floor(890 / amount.length));
  return new ImageResponse(
    <div style={{
      ...OG_SIZE, display: "flex", flexDirection: "column", justifyContent: "space-between",
      background: OG.ink, color: OG.paper, fontFamily: "Geist", padding: "60px 68px",
      backgroundImage: "radial-gradient(circle at 78% 50%, rgba(60,105,194,0.27), transparent 37%)",
    }}>
      <MintSeal address={mint.address} />
      <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 36, fontWeight: 600, letterSpacing: "-0.04em" }}>
        <OgMark size={54} />SolCleanup
        <span style={{ marginLeft: 6, paddingLeft: 20, borderLeft: "2px solid #394256", fontSize: 23, fontWeight: 400, letterSpacing: 0, color: OG.mid }}>{domain}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
        <div style={{ display: "flex", fontSize: (mint.symbol?.length ?? 0) > 6 ? 30 : 40, fontWeight: 600, letterSpacing: "-0.03em" }}>
          {mint.symbol ? `Stranded on the ${mint.symbol} mint` : "Stranded on this mint"}
        </div>
        <div style={{ display: "flex", alignItems: "baseline", gap: 14, marginTop: 14, color: OG.accentInk, lineHeight: 1 }}>
          <div style={{ display: "flex", fontFamily: "Geist Mono", fontSize: size, letterSpacing: "-0.055em" }}>{amount}</div>
          <div style={{ display: "flex", fontSize: Math.min(52, size * 0.65), fontWeight: 600 }}>SOL</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 24, color: OG.mid, fontSize: 28 }}>
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke={OG.accentInk} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {mint.excess ? <path d="M5 10H19Q21 10 21 12V20Q21 22 19 22H5Q3 22 3 20V12Q3 10 5 10ZM7 10V7A5 5 0 0 1 17 7V10M12 15V17" />
              : <path d="M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12ZM7 12L11 16L17 9" />}
          </svg>
          {status}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 18, color: OG.mid, fontSize: 24, fontFamily: "Geist Mono" }}>
        {mint.program}<span style={{ color: OG.accent }}>·</span>{short}
      </div>
    </div>,
    { ...OG_SIZE, ...(await fontOptions()), headers: { "Cache-Control": "public, max-age=300" } },
  );
}
