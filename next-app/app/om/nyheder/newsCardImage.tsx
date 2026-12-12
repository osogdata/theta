import { ImageResponse } from "next/og";
import { loadFont, publicFileDataUri } from "@/lib/api/og-image";

/**
 * THE LINK PREVIEW OF "NYHEDER FRA THETA" (OSO-2326 v2): a drawn card, not
 * the site's generic one. Theta's mark and the violet "Nyt fra Theta" label,
 * the headline large, who wrote it and when, and the article's first picture
 * on the right when it has one. The index and "Alle ændringer" draw the same
 * card with their own title.
 *
 * Danish whoever asks: link previews are (docs/i18n/README.md).
 */
export const NEWS_CARD_SIZE = { width: 1200, height: 630 };

const VIOLET = "#6d28d9";
const VIOLET_EDGE = "#c4b5fd";
const VIOLET_GROUND = "#f5f3ff";
const INK = "#111827";
const MUTED = "#4b5563";

export interface NewsCard {
  label: string;
  title: string;
  /** Under the title: the byline, or the page's description. */
  footer: string | null;
  /** A data URI (`backendImageDataUri`), drawn on the right. */
  picture: string | null;
}

/** Long headlines step down, so the 80 characters a headline may have still fit. */
function titleSize(title: string, narrow: boolean): number {
  const n = title.length;
  if (narrow) return n <= 30 ? 64 : n <= 55 ? 54 : 46;
  return n <= 40 ? 76 : n <= 60 ? 66 : 58;
}

export function newsCardImage({ label, title, footer, picture }: NewsCard): ImageResponse {
  const mark = publicFileDataUri("favicon.png", "image/png");
  const fonts: { name: string; data: ArrayBuffer; weight: 400 | 700; style: "normal" }[] = [];
  const regular = loadFont("inter-400.woff");
  const bold = loadFont("inter-700.woff");
  if (regular) fonts.push({ name: "Inter", data: regular, weight: 400, style: "normal" });
  if (bold) fonts.push({ name: "Inter", data: bold, weight: 700, style: "normal" });
  const fontFamily = fonts.length > 0 ? "Inter" : "sans-serif";
  const textWidth = picture ? 640 : 1040;

  return new ImageResponse(
    <div style={{ display: "flex", width: 1200, height: 630, backgroundColor: VIOLET_GROUND, padding: 24, fontFamily }}>
      <div
        style={{
          display: "flex",
          flex: 1,
          backgroundColor: "white",
          borderRadius: 24,
          border: `3px solid ${VIOLET_EDGE}`,
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: textWidth + 96, padding: "44px 48px" }}>
          <div style={{ display: "flex", alignItems: "center" }}>
            {mark && <img src={mark} style={{ width: 52, height: 52, marginRight: 18 }} alt="" />}
            <div style={{ display: "flex", fontSize: 32, fontWeight: 700, color: VIOLET }}>{label}</div>
            <div style={{ display: "flex", fontSize: 32, color: VIOLET, marginLeft: 12 }}>→</div>
          </div>
          <div
            style={{
              display: "flex",
              width: textWidth,
              fontSize: titleSize(title, !!picture),
              fontWeight: 700,
              color: INK,
              lineHeight: 1.12,
              letterSpacing: "-1px",
            }}
          >
            {title}
          </div>
          <div style={{ display: "flex", fontSize: 28, color: MUTED, width: textWidth }}>{footer ?? ""}</div>
        </div>
        {picture && (
          <img src={picture} style={{ width: 410, height: 576, objectFit: "cover" }} alt="" />
        )}
      </div>
    </div>,
    { ...NEWS_CARD_SIZE, fonts },
  );
}
