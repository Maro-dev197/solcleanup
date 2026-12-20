"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Copy, Download, ImagePlus, Loader2, LockKeyhole, Share2, Trash2 } from "lucide-react";
import { formatSol, plural } from "@/lib/format";
import type { CardFigures, CardStyle } from "@/lib/shareCard";
import { Button, buttonClass } from "./Button";
import { LensTabs, type LensOption } from "./LensTabs";
import { Modal } from "./Modal";
import { XIcon } from "./SocialIcons";

const styles: LensOption<CardStyle>[] = [
  { key: "paper", label: "Paper" },
  { key: "blue", label: "Blue" },
  { key: "ink", label: "Ink" },
];
const filename = "solcleanup.png";

type CardProps = CardFigures & { demo: boolean };

function CardEditor({ initialStyle, ...figures }: CardProps & { initialStyle: CardStyle }) {
  const [style, setStyle] = useState(initialStyle);
  const [photo, setPhoto] = useState<{ bitmap: ImageBitmap; id: number } | null>(null);
  const [emblem, setEmblem] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef(0);

  // Release decoded pixels on replacement or dismissal. A slow decode must
  // never replace a more recent choice or survive the modal closing.
  useEffect(() => () => { request.current++; }, []);
  useEffect(() => () => { photo?.bitmap.close(); }, [photo]);

  async function choose(file?: File) {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp|avif|gif)$/.test(file.type)) {
      setError("Choose a JPG, PNG, WebP, AVIF or GIF image.");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setError("Choose an image up to 20 MB.");
      return;
    }
    const id = ++request.current;
    setLoading(true);
    setError("");
    try {
      const bitmap = await createImageBitmap(file);
      if (request.current !== id) bitmap.close();
      else setPhoto({ bitmap, id });
    } catch {
      if (request.current === id) setError("Couldn’t open this image. Try another file.");
    } finally {
      if (request.current === id) setLoading(false);
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <LensTabs label="Card style" options={styles} value={style} onChange={setStyle} />
        <div className="flex items-center gap-1">
          <input ref={picker} type="file" hidden tabIndex={-1} disabled={loading}
            accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
            onChange={(event) => {
              void choose(event.currentTarget.files?.[0]);
              event.currentTarget.value = "";
            }} />
          <Button size="sm" className="max-[420px]:px-2" disabled={loading} onClick={() => picker.current?.click()}>
            <ImagePlus size={15} className="max-[420px]:hidden" aria-hidden />
            {photo ? "Change" : "Background"}
          </Button>
          {photo && <Button size="sm" variant="ghost" className="px-2" disabled={loading}
            title="Remove background" aria-label="Remove background"
            onClick={() => { setPhoto(null); setEmblem(false); setError(""); }}>
            <Trash2 size={15} aria-hidden />
          </Button>}
        </div>
      </div>
      {error && <p className="mb-3 text-14 text-danger" role="alert">{error}</p>}
      {photo && <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-12 text-mid">
        <label className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" className="accent-[var(--accent-ink)]" checked={emblem} onChange={(e) => setEmblem(e.target.checked)} />
          Show Solana emblem
        </label>
        <span className="text-meta">Processed on this device</span>
      </div>}
      {loading ? (
        <div role="status" className="flex aspect-video items-center justify-center rounded-xl bg-overlay text-14 text-mid">
          Loading background…
        </div>
      ) : (
        <CardPreview key={`${style}-${figures.amount}-${figures.detail}-${photo?.id}-${emblem}`}
          {...figures} style={style} photo={photo?.bitmap} emblem={!photo || emblem} />
      )}
    </>
  );
}

function CardPreview({ amount, detail, portfolio, style, demo, photo, emblem }: CardProps & {
  style: CardStyle; photo?: ImageBitmap; emblem: boolean;
}) {
  const [image, setImage] = useState<{ url: string; file: File; shareable: boolean } | null>(null);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Prepare the actual file ahead of the gesture. Native sharing requires a live user click.
  useEffect(() => {
    let cancelled = false;
    let url: string | undefined;
    import("@/lib/shareCard")
      .then(({ renderShareCard }) => cancelled ? null : renderShareCard({ amount, detail, portfolio }, style, photo, emblem))
      .then((blob) => {
        if (cancelled || !blob) return;
        const file = new File([blob], filename, { type: "image/png" });
        url = URL.createObjectURL(file);
        setImage({ url, file, shareable: !!navigator.share && !!navigator.canShare?.({ files: [file] }) });
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [amount, detail, portfolio, style, photo, emblem, attempt]);

  const caption = demo ? `I tried a simulated ${amount} SOL claim with SolCleanup.` :
    `I reclaimed ${amount} SOL${portfolio ? " in total" : ""} with SolCleanup.`;
  const post = new URLSearchParams({ text: caption, url: process.env.NEXT_PUBLIC_SITE_URL || "https://solcleanup.xyz" });
  const canCopy = typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write;
  const download = <><Download size={16} aria-hidden /> Download PNG</>;

  async function copy() {
    if (!image) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": image.file })]);
      setMessage("Image copied. Paste it into your post.");
    } catch {
      setMessage("Couldn’t copy the image. Download the PNG instead.");
    }
  }

  async function share() {
    if (!image) return;
    setMessage("");
    try {
      await navigator.share({ files: [image.file], title: "SolCleanup", text: caption });
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) {
        setMessage("Couldn’t open sharing. Download the PNG instead.");
      }
    }
  }

  return (
    <>
      <div className="flex aspect-video items-center justify-center overflow-hidden rounded-xl bg-overlay ring-1 ring-inset ring-line">
        {failed ? (
          <div className="px-4 text-center text-14 text-mid" role="alert">
            <p>Couldn’t create your image.</p>
            <Button className="mt-3" onClick={() => { setFailed(false); setAttempt((a) => a + 1); }}>Try again</Button>
          </div>
        ) : image ? (
          <img src={image.url} width={1600} height={900} className="block w-full" alt={`SolCleanup. ${caption} ${detail}.`} />
        ) : (
          <span role="status" className="flex items-center gap-2 text-14 text-mid">
            <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden />
            Creating image…
          </span>
        )}
      </div>
      <p className="mt-3 flex items-center justify-center gap-2 text-center text-12 text-meta">
        <LockKeyhole size={14} className="shrink-0" aria-hidden />
        {photo ? "Check your photo for private details before sharing" : "No wallet address or transaction IDs"}
        <span className="max-sm:hidden">· 1600 × 900 PNG</span>
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2 sm:mt-6">
        {image?.shareable && (
          <Button variant="primary" className="grow basis-full sm:basis-auto" onClick={share}>
            <Share2 size={16} aria-hidden /> Share image
          </Button>
        )}
        {image ? (
          <a className={buttonClass(image.shareable ? "secondary" : "primary", "md", "grow max-[380px]:px-2")} download={filename} href={image.url}>
            {download}
          </a>
        ) : (
          <Button variant="primary" className="grow max-[380px]:px-2" disabled>{download}</Button>
        )}
        {canCopy && (
          <Button disabled={!image} className="grow max-[380px]:px-2" onClick={copy}>
            <Copy size={16} aria-hidden /> <span>Copy<span className="max-[380px]:sr-only"> image</span></span>
          </Button>
        )}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-3 sm:mt-4 sm:pt-4">
        <p className="min-w-0 flex-1 basis-44 text-12 text-meta" role="status">
          {message || "Attach the image separately on X."}
        </p>
        <a className={buttonClass("ghost", "sm")} target="_blank" rel="noopener noreferrer" href={`https://x.com/intent/post?${post}`}>
          <XIcon size={14} /> Post on X <ArrowUpRight size={14} aria-hidden />
        </a>
      </div>
    </>
  );
}

export function ShareCard({ lamports, count, portfolio = false, demo = false, limited = false }: {
  lamports: number; count: number; portfolio?: boolean; demo?: boolean; limited?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CardStyle>("paper");
  const close = useCallback(() => setOpen(false), []);
  if (!Number.isFinite(lamports) || lamports <= 0 || count <= 0) return null;
  const amount = formatSol(lamports, lamports < 50_000 ? 9 : 4);
  const detail = portfolio
    ? limited ? "From " + plural(count, "transaction") : plural(count, "claim")
    : plural(count, demo ? "simulated transaction" : "confirmed transaction");

  return (
    <>
      <Button
        variant={portfolio ? "secondary" : "primary"}
        aria-haspopup="dialog"
        onClick={() => {
          setStyle(document.documentElement.dataset.theme === "dark" ? "ink" : "paper");
          setOpen(true);
        }}
      >
        <Share2 size={16} strokeWidth={1.75} aria-hidden />
        {portfolio ? "Share total" : "Share card"}
      </Button>
      {/* Glass panels create a containing block for fixed children. Keep the sheet outside them. */}
      {open && createPortal(
        <div data-lenis-prevent>
          <Modal open wide title={portfolio ? "Share your total" : "Share your claim"} onClose={close}>
            {/* A snapshot can be shared without claiming it's the all-time total. */}
            <CardEditor initialStyle={style} amount={amount} detail={detail} portfolio={portfolio && !limited} demo={demo} />
          </Modal>
        </div>,
        document.body,
      )}
    </>
  );
}
