/** The renderer receives display figures and optional local artwork, never wallet data. */
export type CardStyle = "paper" | "blue" | "ink";
export interface CardFigures {
  amount: string;
  detail: string;
  portfolio: boolean;
}

const colors = {
  paper: { stock: "#f7f5ef", ink: "#14161b", accent: "#2f5ec4", line: "#4779db", coin: "#6495ed" },
  blue: { stock: "#2454bf", ink: "#ffffff", accent: "#ffffff", line: "#bcd8ff", coin: "#6495ed" },
  ink: { stock: "#090909", ink: "#f3f1ea", accent: "#8fb1f4", line: "#719ffb", coin: "#6495ed" },
};

type Context = CanvasRenderingContext2D;
type Palette = (typeof colors)[CardStyle];
const turn = 2 * Math.PI;

// Same tray and escaping coin as LogoMark, in the card's own ink.
function brand(ctx: Context, palette: Palette) {
  ctx.save();
  ctx.translate(88, 78);
  ctx.scale(2.4, 2.4);
  ctx.fillStyle = palette.ink;
  ctx.fill(new Path2D("M9.5 1h13a8.5 8.5 0 0 1 8.5 8.5v13a8.5 8.5 0 0 1-8.5 8.5h-13A8.5 8.5 0 0 1 1 22.5v-13A8.5 8.5 0 0 1 9.5 1"));
  ctx.strokeStyle = palette.stock;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.lineWidth = 2.2;
  ctx.stroke(new Path2D("M6.5 16.5h2.6l1.9 3.3h10l1.9-3.3h2.6v6.2a2.8 2.8 0 0 1-2.8 2.8H9.3a2.8 2.8 0 0 1-2.8-2.8z"));
  ctx.lineWidth = 1.5;
  ctx.stroke(new Path2D("M11 7.6h4.6M9.6 10.2h5.4M10.6 12.8h4.6"));
  ctx.fillStyle = palette.coin;
  ctx.beginPath();
  ctx.arc(21.4, 10.2, 4, 0, turn);
  ctx.fill();
  ctx.restore();
}

// Engraved waves wrap around a guilloché rosette, like the ink on a banknote.
function engraving(ctx: Context, { stock, line, accent }: Palette) {
  ctx.save();
  ctx.strokeStyle = line;
  ctx.lineWidth = 1.5;
  ctx.globalAlpha = 0.32;
  for (let i = 0; i < 54; i++) {
    ctx.beginPath();
    ctx.moveTo(390 + 13 * i, 930);
    ctx.bezierCurveTo(930, 640 + 9 * i, 1060 + i * 7, 890 - 12 * i, 1640, 336 + i * 12);
    ctx.moveTo(550 + 16 * i, -30);
    ctx.bezierCurveTo(1190 - i * 3, 2 + i * 4, 1050 + i * 6, 470 - i * 9, 1640, 64 + i * 8);
    ctx.stroke();
  }

  ctx.translate(1230, 446);
  ctx.fillStyle = stock;
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.arc(0, 0, 304, 0, turn);
  ctx.fill();
  ctx.globalAlpha = 0.88;
  for (let i = 0; i < 42; i++) {
    const t = i / 41;
    ctx.beginPath();
    for (let j = 0; j <= 720; j++) {
      const a = (j / 720) * turn;
      const r = 190 + 121 * t + 26 * Math.sin(a * 16 + 6 * t) + 22 * Math.cos(a * 8 - 4 * t);
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.stroke();
  }

  ctx.globalAlpha = 1;
  ctx.strokeStyle = accent;
  for (const radius of [186, 181, 153]) {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, turn);
    ctx.fill();
    ctx.stroke();
  }
  ctx.lineWidth = 2.5;
  for (let i = 0; i < 120; i++) {
    ctx.rotate(turn / 120);
    ctx.beginPath();
    ctx.moveTo(0, 160);
    ctx.lineTo(0, i % 5 === 0 ? 180 : 172);
    ctx.stroke();
  }
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(0, 0, 147, 0, turn);
  ctx.fill();
  ctx.strokeStyle = stock;
  ctx.beginPath();
  ctx.arc(0, 0, 139, 0, turn);
  ctx.stroke();
  ctx.fillStyle = stock;
  ctx.lineJoin = "round";
  ctx.lineWidth = 6;
  const mark = new Path2D("M-82 -34 L-48 -68 H82 L48 -34Z M-82 -17 H48 L82 17 H-48Z M-82 68 L-48 34 H82 L48 68Z");
  ctx.stroke(mark);
  ctx.fill(mark);
  ctx.restore();
}

// Center-crop without distortion. Keep the left side close to the original
// paper/ink color so the amount stays legible even on a busy photograph.
function drawBackground(ctx: Context, photo: ImageBitmap, palette: Palette) {
  const { width, height } = ctx.canvas;
  const scale = Math.max(width / photo.width, height / photo.height);
  const w = photo.width * scale;
  const h = photo.height * scale;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(photo, (width - w) / 2, (height - h) / 2, w, h);
  const shade = ctx.createLinearGradient(0, 0, width, 0);
  shade.addColorStop(0, palette.stock + "f5");
  shade.addColorStop(0.36, palette.stock + "e6");
  shade.addColorStop(0.55, palette.stock + "cf");
  shade.addColorStop(0.8, palette.stock + "26");
  shade.addColorStop(1, palette.stock + "00");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);
}

export async function renderShareCard(
  { amount, detail, portfolio }: CardFigures,
  style: CardStyle,
  photo?: ImageBitmap,
  showEmblem = !photo,
): Promise<Blob> {
  const fonts = getComputedStyle(document.documentElement);
  const sans = fonts.getPropertyValue("--font-geist-sans").trim() || "sans-serif";
  const mono = fonts.getPropertyValue("--font-geist-mono").trim() || "monospace";
  await Promise.allSettled([document.fonts.load(`500 48px ${sans}`), document.fonts.load(`500 160px ${mono}`)]);
  const canvas = document.createElement("canvas");
  canvas.width = 1600;
  canvas.height = 900;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  const palette = colors[style];
  ctx.fillStyle = palette.stock;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (photo) drawBackground(ctx, photo, palette);
  if (showEmblem) engraving(ctx, palette);
  brand(ctx, palette);
  ctx.fillStyle = palette.ink;
  ctx.font = `600 48px ${sans}`;
  ctx.letterSpacing = "-1.4px";
  ctx.fillText("SolCleanup", 182, 133);
  ctx.font = `500 56px ${sans}`;
  ctx.fillText(portfolio ? "Total reclaimed" : "I reclaimed", 92, 337);

  // Fit the whole figure, including unusually small or large amounts.
  ctx.fillStyle = palette.accent;
  ctx.font = `500 160px ${mono}`;
  ctx.letterSpacing = "-6px";
  const scale = Math.min(1, 798 / (ctx.measureText(amount).width + 186));
  ctx.save();
  ctx.translate(84, 506);
  ctx.scale(scale, scale);
  ctx.fillText(amount, 0, 0);
  const unitX = ctx.measureText(amount).width + 22;
  ctx.font = `500 80px ${sans}`;
  ctx.letterSpacing = "-2px";
  ctx.fillText("SOL", unitX, 0);
  ctx.restore();

  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 3.5;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.arc(113, 591, 19, 0, turn);
  ctx.stroke();
  ctx.stroke(new Path2D("M104 591l6 6 12-13"));
  ctx.fillStyle = palette.ink;
  ctx.font = `400 40px ${sans}`;
  ctx.letterSpacing = "0px";
  ctx.fillText(detail, 150, 605, 730);
  ctx.font = `500 36px ${sans}`;
  ctx.fillText("solcleanup.xyz", 92, 816);

  return new Promise((resolve, reject) => canvas.toBlob(
    (blob) => blob ? resolve(blob) : reject(new Error("PNG unavailable")), "image/png",
  ));
}
