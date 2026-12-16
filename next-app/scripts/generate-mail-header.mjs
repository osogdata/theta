// Regenerates `public/email-header-2.png` — the ONE image that stands above the
// card in every system email — and `public/email-header-dark-2.png`, the same
// lockup for the digest's dark mode (OSO-1130). Run:
//
//   cd next-app && node scripts/generate-mail-header.mjs
//
// WHY AN IMAGE AND NOT TEXT (OSO-459). The header used to be `favicon.png`
// beside the word "Theta" as live text in a system sans. Neureal is the brand
// display face and it cannot be used in mail — webfonts do not load in most
// clients — so the only way to get the real typeface into the header is to
// rasterise it. Same reasoning, and very nearly the same picture, as
// `app/opengraph-image.tsx`. The og:image stacks the mark above the word; this
// keeps the horizontal lockup the mail header already had, which is what fits
// above a 520px card.
//
// THE HEADER IS STATIC, ON PURPOSE. The og:image is generated per request from
// a route; this is not. A route would put a live dependency on the frontend in
// the path of every mail *open*, for an image that is identical in all of
// them, and it caches badly at the image proxies Gmail and Outlook fetch
// through. So: one file in `public/`, served like any other asset, addressed
// by `appUrl()` from `backend/src/modules/mail/templates.ts`.
//
// RENDERED AT 3x, TAGGED AT 1x. Mail clients do not support `srcset`, so the
// only way to be sharp on a phone is to ship the big one and pin `width`/
// `height` to the small size in the HTML. Those 1x numbers are printed at the
// end of a run and MUST match `HEADER_W`/`HEADER_H` in `templates.ts` —
// nothing checks this for you.
//
// ON THE PAGE GROUND, NOT ON TRANSPARENCY. The mail is a deliberate light-mode
// document (`color-scheme: light`). Baking `BRAND.page` into the PNG means a
// client that inverts anyway gets a grey plate with a legible wordmark on it,
// not indigo glyphs glowing on a black page.
//
// THE NAME IS NOT CONTENT-ADDRESSED, SO REGENERATING DOES NOT REPUBLISH. The
// flip side of caching well at Gmail's and Outlook's image proxies is that
// they keep serving the lockup they already have, at the same URL, after a
// deploy. If the brand actually changes, give the new file a suffixed name
// (`email-header-3.png`) and move `HEADER_PATH` in `templates.ts` with it,
// rather than overwriting this one and waiting for a cache to expire.
//
// THE PATH IS EXEMPTED IN `middleware.ts`, AND HAS TO BE. Any top-level
// `public/` file not named in that matcher is answered with a 307 to /login
// for a cookieless request whose UA looks like a browser — which is exactly
// what a mail image proxy sends. See the comment on `config.matcher`.
//
// THE FONT IS REQUIRED, NOT OPTIONAL. `opengraph-image.tsx` falls back to
// `sans-serif` when the font file cannot be read, which produces a picture
// that looks almost right and is wrong. Here Neureal is the ONLY font handed
// to satori and a missing file throws: there is no arrangement of this script
// that quietly emits a system-sans wordmark.
import { ImageResponse } from "next/og.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** `BRAND.page` in `backend/src/modules/mail/templates.ts` — gray-100. */
const GROUND = "#f3f4f6";
/** `BRAND.primary` — violet-600 (Deep Violet), the colour of every link and button in the mail. */
const INK = "#6e31ff";
/**
 * THE DARK LOCKUP (OSO-1130): the digest opts into dark mode, and there the
 * light plate above would be a grey box on a black page. `--background` and
 * `--primary` of the dark theme in `app/globals.css`; the mark, which is black
 * in `favicon.png`, is drawn in `--foreground` from the ident's outline.
 */
// `-2` since the violet palette (2026-12-02): the indigo lockups keep their old
// names in `public/`, because mail already sent still points at them.
const DARK = { ground: "#030712", ink: "#a783ff", mark: "#f3f4f6", file: "email-header-dark-2.png" };
const LIGHT = { ground: GROUND, ink: INK, mark: null, file: "email-header-2.png" };
/** The og:image's tracking, as a fraction of the size: -4px at 160px. */
const TRACKING = -0.025;
/** Device-pixel multiplier. See "RENDERED AT 3x" above. */
const SCALE = 3;

/**
 * The lockup, at 1x. The box is a little larger than the ink so the wordmark
 * cannot be clipped by a rounding difference; the surplus is `GROUND`, which
 * is the colour of the page it lands on, so it is invisible. 36 is the size
 * the mark was at when it stood beside live text, and 34 sets the word to the
 * same cap height the 32px system sans reached.
 */
const WIDTH = 156;
const HEIGHT = 40;
const MARK_SIZE = 36;
const FONT_SIZE = 34;
const GAP = 12;

const fontPath = join(root, "public/fonts/neureal-regular.woff");
if (!existsSync(fontPath)) {
  throw new Error(
    `${fontPath} is missing. Neureal is not in the public repo; fetch it with ` +
      "scripts/fetch-private-fonts.sh (needs THETA_FONTS_TOKEN) before regenerating the header.",
  );
}
const font = readFileSync(fontPath);
const fontData = new ArrayBuffer(font.byteLength);
new Uint8Array(fontData).set(font);
const mark = `data:image/png;base64,${readFileSync(join(root, "public/favicon.png")).toString("base64")}`;
// The mark's outline lives in `lib/qr/mark.ts` (the ident and the QR code both
// import it from there), as `export const MARK_OUTER =\n  "…";`.
const markSource = readFileSync(join(root, "lib/qr/mark.ts"), "utf8");
const identPath = (name) => {
  const found = markSource.match(new RegExp(`export const ${name} =\\s*"([^"]+)"`));
  if (!found) throw new Error(`lib/qr/mark.ts has no ${name} path`);
  return found[1];
};
const identPaths = `${identPath("MARK_OUTER")} ${identPath("MARK_HOLE")}`;

async function render({ ground, ink, mark: markColour, file }) {
  const size = MARK_SIZE * SCALE;
  // The dark mark is the ident's own outline (`components/LogoIdent.tsx`, the
  // drawing `favicon.png` was made from), filled light. Its 512 box frames the
  // mark as the favicon does.
  const markNode = markColour
    ? {
        type: "svg",
        props: {
          width: size,
          height: size,
          viewBox: "0 0 512 512",
          style: { marginRight: GAP * SCALE },
          children: { type: "path", props: { d: identPaths, fill: markColour, fillRule: "evenodd" } },
        },
      }
    : { type: "img", props: { src: mark, width: size, height: size, style: { marginRight: GAP * SCALE } } };
  const image = new ImageResponse(
    {
      type: "div",
      props: {
        style: {
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: WIDTH * SCALE,
          height: HEIGHT * SCALE,
          backgroundColor: ground,
        },
        children: [
          markNode,
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                fontFamily: "Neureal",
                fontSize: FONT_SIZE * SCALE,
                letterSpacing: TRACKING * FONT_SIZE * SCALE,
                lineHeight: 1,
                color: ink,
              },
              children: "Theta",
            },
          },
        ],
      },
    },
    {
      width: WIDTH * SCALE,
      height: HEIGHT * SCALE,
      fonts: [{ name: "Neureal", data: fontData, weight: 400, style: "normal" }],
    },
  );

  const png = Buffer.from(await image.arrayBuffer());
  writeFileSync(join(root, "public", file), png);
  console.log(
    `${file}  ${WIDTH * SCALE}x${HEIGHT * SCALE} rendered  ->  ` +
      `width="${WIDTH}" height="${HEIGHT}"  (${(png.length / 1024).toFixed(1)} kB)`,
  );
}

await render(LIGHT);
await render(DARK);
