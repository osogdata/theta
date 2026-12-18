import { useColorScheme } from "react-native";

import { useLook } from "../settings/appearance";

/**
 * Theta's tokens (next-app/app/globals.css) as the DM screens use them. Own
 * bubbles are the brand violet; theirs a neutral that holds contrast in both
 * schemes.
 */
const light = {
  bg: "#ffffff",
  surface: "#f3f4f6",
  surface2: "#e5e7eb",
  // The quoted message over a reply in a chat (the web's --quote): gray-200,
  // a step darker than their bubble, under gray-700 (8.3:1), as the web's.
  quote: "#e5e7eb",
  quoteText: "#374151",
  // The segmented control (the web's Segmented): gray-200 track, white chip.
  segTrack: "#e5e7eb",
  segChip: "#ffffff",
  // Unread rows (the web's UNREAD_ROW_BG): violet-100 — notifications and messages alike.
  unreadRow: "#e6e5ff",
  // A comment or reply new to the reader — the web's (globals.css
  // --highlight-muted): sky in both schemes, the tint alone.
  highlight: "#e0f2fe",
  // A new comment's dot by its time (the web's --new-dot): a mark that is not colour alone (WCAG 1.4.1).
  newDot: "#0369a1", // sky-700, as the web's: 5.4:1 on the grey fill, 5.2:1 on the tint
  // A searched word in a message (OSO-815): one marker on every bubble, own or not, with its own dark ink.
  searchMark: "#bae6fd",
  searchMarkText: "#030712",
  // A switch that is off (the web's Switch): gray-300, so it reads as a control, not as disabled.
  // 3:1 or more on white and the grey fill: a switch you can see is off (gray-300 was 1.5:1).
  switchOff: "#858d9a",
  // A switch that is on: the web's violet-600, in both schemes.
  switchOn: "#6e31ff",
  // A search field (SearchField): one look everywhere — a filled bar with an
  // edge, so it stands off the page in both schemes (Thea, 2026-10-07: "more
  // contrast vs background in dark mode").
  field: "#ffffff",
  fieldBorder: "#e5e7eb",
  // A form's text box (the web's FIELD_CLASS, border-border-strong): gray-300 / gray-600.
  inputBorder: "#d1d5db",
  // The page and its boxes, as on the web (Thea, 2026-10-07: "background
  // everywhere gray again like in web … the boxes white"): white cards on the
  // gray-100 page; dark: gray-900 cards on the gray-950 page.
  ground: "#f3f4f6",
  card: "#ffffff",
  cardBorder: "rgba(0,0,0,0.08)",
  // A borderless filled shape inside a post (comment bubble, code, an image's
  // placeholder): one step off both the card and the post screen.
  fill: "#f3f4f6",
  // A feed card with a group bar across its top: a darker edge than `cardBorder`, so the
  // card stands off the page (Thea, 2026-11-05, option J).
  feedEdge: "#c0c4cc",
  text: "#111827",
  // The two greys reach WCAG 1.4.6's 7:1 on every ground they are drawn on,
  // the grey bubble (#f3f4f6) included (OSO-1698): muted 9.4:1, subtle 7.9:1
  // there, as the web's --muted-foreground and --subtle-foreground.
  muted: "#374151",
  subtle: "#444c5a",
  // A text field's placeholder: the hint grey, 7:1 on the grey fields too
  // (7.9:1 on #f3f4f6, WCAG 1.4.6, OSO-1698), and still apart from what
  // was typed (Thea, 2026-10-07).
  placeholder: "#444c5a",
  // The send button before there is anything to send: a grey fill of its
  // own under the white arrow (4.8:1), not the text grey, which in dark
  // mode is too light to carry white.
  sendIdle: "#6b7280",
  border: "rgba(0,0,0,0.08)",
  // A link in a form ("Jeg har glemt min adgangskode") and a password
  // field's eye: the primary, as on the web's. Violet-700, 7:1 on the grey
  // page (OSO-1698); the brand violet-600 was 5.4:1 on white.
  link: "#5d17e0",
  // Violet text, and a fill for counts and the chosen pill (white on it 7.9:1).
  primary: "#5d17e0",
  primaryText: "#ffffff",
  // A FILLED BUTTON (Button's primary: Log ind, a swipe's action): the strong
  // violet under white, 7.9:1, as the web's --primary-solid (Figma "Login
  // screen tweaks", 2026-12-18; a pale violet-100 from 2026-12-03 until then).
  primarySolid: "#5d17e0",
  onPrimarySolid: "#ffffff",
  primaryMuted: "#f1f1fe",
  /** An edge round a solid fill that alone does not stand off the page
   *  (primarySolid, mineBubble, dangerSolid): only dark Høj kontrast's, where
   *  deep violet is 1.7:1 on the dark card. None elsewhere: Mørk's
   *  violet-300 button stands off the page by itself. */
  solidEdge: null as string | null,
  /** The login pitch's headline (the web's --accent): havgroen-900, 7:1 and more. */
  accent: "#014e3d",
  // Your own bubble: a saturated violet under white, the web's
  // --primary-strong (violet-700, 7.9:1), not the pale button fill.
  mineBubble: "#5d17e0",
  mineText: "#ffffff",
  theirBubble: "#f0f0f3",
  theirText: "#111827",
  // Red TEXT (errors, "Kan ikke"): red-800, 7:1 on the grey page (OSO-1698).
  danger: "#991b1b",
  // A red FILL (Button's destructive, a swipe's Slet), as the web's
  // --destructive-solid: a light fill under dark red (8.2:1).
  dangerSolid: "#fee2e2",
  onDanger: "#7f1d1d",
  scrim: "rgba(17,24,39,0.35)",
  menu: "#ffffff",
  // The reaction bar (post/Reactions) is `menu`, as the emoji drawer: its
  // shadow sets it apart. In dark mode a comment or bubble under it is that
  // same colour, and a soft shadow is lost on a dark page: a close dark halo
  // does it there. `barEdge` only without colour or with more contrast
  // (ui/useColourless).
  barShadow: "0 6px 16px rgba(0, 0, 0, 0.16)",
  barEdge: "rgba(0,0,0,0.4)",
  // A drawer's grab handle (Sheet): grey enough to see on the drawer in both schemes.
  handle: "#d1d5db",
  unreadDot: "#6e31ff",
  // Post chips (the web's grey / havgrøn / yellow): anonymous, a group
  // affiliation or broadcast, "Skjult".
  anon: "#374151",
  anonBg: "#f3f4f6",
  // Their inks at 7:1, as the web's --success- and --warning-muted-foreground.
  green: "#014e3d",
  greenBg: "#e7f9f2",
  warn: "#78350f",
  warnBg: "#fef9c3",
  // RSVP, as on the web: each answer a tinted ground, its own text colour and a border.
  dangerBg: "#fef2f2",
  greenBorder: "#afe7d3",
  warnBorder: "#fde68a",
  // "Navn bekræftet" (a confirmed name): the blue check beside a name and
  // its pill. Blue-900 on blue-100, 8.8:1; the icon alone is 10:1 on white.
  blue: "#1e3a8a",
  blueBg: "#dbeafe",
  blueBorder: "#93c5fd",
  dangerBorder: "#fecaca",
  primaryBorder: "#d1cffe",
  // "Kære <navn>" to a group DM's bot, in one colour where the web paints the
  // login hero's gradient (globals.css .theta-bot-address): violet on the
  // field and their bubble, amber on mine: amber-100, 7:1 or more on each
  // (WCAG 1.4.6).
  botAddress: "#3c04c8",
  mineBotAddress: "#fef3c7",
  // A document's file-type square (documents/DocumentBadge), as the web's
  // --file-*: PDF red, text blue, sheet green, slides orange, the letters
  // 7:1 or more on their fill. Any other file is `fill` under `muted`.
  filePdf: "#fee2e2",
  filePdfInk: "#7f1d1d",
  fileText: "#dbeafe",
  fileTextInk: "#1e3a8a",
  fileSheet: "#d3f4e8",
  fileSheetInk: "#014e3d",
  fileSlides: "#ffedd5",
  fileSlidesInk: "#7c2d12",
  /**
   * Høj kontrast is on (OSO-1245): for what a colour cannot say — a link in
   * running text underlined, an unread row with a bar.
   */
  contrast: false as boolean,
};

const dark: typeof light = {
  bg: "#030712",
  surface: "#111827",
  surface2: "#1f2937",
  // A hair under gray-700, under gray-300 (7.1:1), as the web's dark --quote.
  quote: "#36404f",
  quoteText: "#d1d5db",
  // gray-800 track, gray-700 chip.
  segTrack: "#1f2937",
  segChip: "#374151",
  // violet-950 at half strength.
  unreadRow: "rgba(30,27,75,0.5)",
  // A new comment's tint: a deep blue, so links (#a783ff) and grey text on it
  // pass AA (4.9 / 4.7:1). The web's #193951 was 4:1 under them.
  highlight: "#0a2856",
  newDot: "#38bdf8",
  searchMark: "#bae6fd",
  searchMarkText: "#030712",
  // An off switch you can see: 3:1 or more on the card and the grey fill.
  switchOff: "#6b7280",
  switchOn: "#7440ff",
  field: "#1f2937",
  fieldBorder: "#374151",
  inputBorder: "#4b5563",
  ground: "#030712",
  card: "#111827",
  cardBorder: "#374151",
  fill: "#1f2937",
  feedEdge: "#4b5563",
  text: "#f9fafb",
  // 7:1 or more on the page, a card and the grey fill (#1f2937: 10:1 and
  // 7.5:1), WCAG 1.4.6 (OSO-1698), as the web's dark greys.
  muted: "#d1d5db",
  subtle: "#b4bac5",
  // The hint grey: 7.5:1 on the grey field (OSO-1698).
  placeholder: "#b4bac5",
  // Gray-500, the white arrow 4.8:1 on it, 3:1 on the field.
  sendIdle: "#6b7280",
  border: "rgba(255,255,255,0.1)",
  // Violet-300: 7.3:1 on the grey fill, and gray-950 on it 10:1.
  link: "#b4affe",
  primary: "#b4affe",
  primaryText: "#0b0b1a",
  // The filled button is the primary itself here: it is already light.
  primarySolid: "#b4affe",
  onPrimarySolid: "#0b0b1a",
  // Solid: an 18% tint over the grey bubble put the @name's violet at 3.7:1;
  // on this it is 5.6:1 on any ground. Høj kontrast's #27046a is a step stronger.
  primaryMuted: "#1a1944",
  solidEdge: null,
  accent: "#66cbad", // havgroen-300, as the web's dark --accent
  // The same violet-700 as light (white 7.9:1), as the web's --primary-strong.
  mineBubble: "#5d17e0",
  mineText: "#ffffff",
  theirBubble: "#1f2937",
  theirText: "#f9fafb",
  // Red-300: 7.7:1 on the grey fill (OSO-1698).
  danger: "#fca5a5",
  // A deep red under white, as the web's dark --destructive-solid (8.3:1).
  dangerSolid: "#991b1b",
  onDanger: "#ffffff",
  scrim: "rgba(0,0,0,0.5)",
  menu: "#1f2937",
  barShadow: "0 0 2px 2px rgba(0, 0, 0, 0.55), 0 8px 24px 6px rgba(0, 0, 0, 0.7)",
  barEdge: "rgba(255,255,255,0.6)",
  handle: "#4b5563",
  unreadDot: "#a783ff",
  anon: "#d1d5db",
  anonBg: "rgba(55,65,81,0.5)",
  green: "#afe7d3",
  greenBg: "rgba(6,78,59,0.6)",
  warn: "#facc15",
  warnBg: "rgba(113,63,18,0.3)",
  dangerBg: "rgba(127,29,29,0.35)",
  greenBorder: "#166534",
  warnBorder: "#92400e",
  // Blue-200 on blue-950, 10:1.
  blue: "#bfdbfe",
  blueBg: "#172554",
  blueBorder: "#1e40af",
  dangerBorder: "#991b1b",
  primaryBorder: "#3c04c8",
  botAddress: "#d8b4fe",
  mineBotAddress: "#fef3c7",
  // A dark tint under light letters.
  filePdf: "#450a0a",
  filePdfInk: "#fecaca",
  fileText: "#172554",
  fileTextInk: "#bfdbfe",
  fileSheet: "#002d22",
  fileSheetInk: "#afe7d3",
  fileSlides: "#431407",
  fileSlidesInk: "#fed7aa",
  contrast: false,
};

export type Theme = typeof light;

/**
 * HØJ KONTRAST (OSO-1245), over either scheme — the web's `.high-contrast`
 * blocks (next-app/app/globals.css). All text is the one ink, pure black on
 * light and pure white on dark, grey text included (OSO-1300), all but a
 * placeholder, which stays a grey (7:1) so it does not read as typed text; borders and edges become lines you
 * can see; the pale grounds that carry a state go a step stronger, and their
 * ink and borders with them. scripts/check-appearance.cjs holds the ratios.
 */
const lightContrast: Theme = {
  ...light,
  // All text is the one ink, pure black: no grey levels left (OSO-1300).
  text: "#000000",
  theirText: "#000000",
  quoteText: "#000000",
  muted: "#000000",
  subtle: "#000000",
  // A placeholder alone stays grey (gray-700, 9.4:1 on the grey field), or it would read as typed text.
  placeholder: "#374151",
  // The idle send button: gray-600, the white arrow 7.6:1.
  sendIdle: "#4b5563",
  border: "#6b7280",
  cardBorder: "#6b7280",
  feedEdge: "#6b7280",
  fieldBorder: "#6b7280",
  inputBorder: "#6b7280",
  switchOff: "#6b7280",
  handle: "#6b7280",
  link: "#3c04c8",
  primary: "#3c04c8",
  primaryMuted: "#e6e5ff",
  accent: "#014e3d", // havgroen-900: 7.7:1, as the web's high-contrast --accent
  primaryBorder: "#6e31ff",
  unreadRow: "#d1cffe",
  highlight: "#bae6fd",
  newDot: "#000000",
  searchMark: "#7dd3fc",
  searchMarkText: "#030712",
  anon: "#111827",
  anonBg: "#e5e7eb",
  green: "#014e3d",
  greenBg: "#d3f4e8",
  greenBorder: "#2b7e65",
  // A step darker ink, and an edge you can see round the pill.
  blue: "#172554",
  blueBg: "#dbeafe",
  blueBorder: "#2563eb",
  warn: "#713f12",
  warnBg: "#fef08a",
  warnBorder: "#a16207",
  // Red text past 7:1, on its own box too, as the web's Høj kontrast.
  danger: "#7f1d1d",
  dangerBg: "#fee2e2",
  dangerBorder: "#dc2626",
  // White on red-800 at 8.3:1; red-600 was 4.8:1.
  dangerSolid: "#991b1b",
  onDanger: "#ffffff",
  // The filled buttons stay solid under white here, past 7:1, as the web's
  // Høj kontrast: the pale fills of the default look are this palette's chips.
  primarySolid: "#3c04c8",
  onPrimarySolid: "#ffffff",
  // Your own bubble at violet-800 (white 10.3:1, as the web's), and the bot
  // greeting at 7:1 or more on both bubbles.
  mineBubble: "#3c04c8",
  botAddress: "#3c04c8",
  // The file-type letters a step darker, edged in their own colour.
  filePdfInk: "#450a0a",
  fileTextInk: "#172554",
  fileSheetInk: "#002d22",
  fileSlidesInk: "#431407",
  contrast: true,
};

const darkContrast: Theme = {
  ...dark,
  text: "#ffffff",
  theirText: "#ffffff",
  quoteText: "#ffffff",
  muted: "#ffffff",
  subtle: "#ffffff",
  // Mørk's hint grey, 7.5:1 on the grey field, not the white of typed text.
  placeholder: "#b4bac5",
  // The idle send button: gray-600 under the white arrow (7.6:1), not the
  // white text colour it would vanish into; solidEdge rings it on the page.
  sendIdle: "#4b5563",
  border: "#9ca3af",
  cardBorder: "#9ca3af",
  feedEdge: "#9ca3af",
  fieldBorder: "#9ca3af",
  inputBorder: "#9ca3af",
  switchOff: "#9ca3af",
  handle: "#9ca3af",
  link: "#b4affe",
  primary: "#b4affe",
  primaryMuted: "#27046a",
  // A solid violet under white (10.3:1), as light Høj kontrast and the web.
  primarySolid: "#3c04c8",
  onPrimarySolid: "#ffffff",
  accent: "#66cbad", // havgroen-300: 8:1, as the web's
  primaryBorder: "#a783ff",
  unreadRow: "#40189d",
  // The web's .dark.high-contrast --highlight-muted.
  highlight: "#0c4a6e",
  newDot: "#ffffff",
  searchMark: "#bae6fd",
  searchMarkText: "#030712",
  anon: "#f3f4f6",
  anonBg: "#374151",
  green: "#d3f4e8",
  greenBg: "#014e3d",
  greenBorder: "#66cbad",
  blue: "#dbeafe",
  blueBg: "#172554",
  blueBorder: "#60a5fa",
  warn: "#fef9c3",
  warnBg: "#713f12",
  warnBorder: "#facc15",
  // Red text past 7:1, on dangerBg (#7f1d1d) too, as the web's Høj kontrast.
  danger: "#fee2e2",
  dangerBg: "#7f1d1d",
  dangerBorder: "#f87171",
  // White on red-800 at 8.3:1; red-700 was 6.5:1.
  dangerSolid: "#991b1b",
  // White on violet-800 at 10.3:1 (the light bubble was 5.3:1); the greeting
  // 7.3:1 on their bubble, amber-100 9.2:1 on mine.
  mineBubble: "#3c04c8",
  botAddress: "#b4affe",
  // Deep violet and dark red are under 3:1 on the dark grounds, so a button,
  // your own bubble and the send button get an edge in the text colour.
  solidEdge: "#ffffff",
  // The file-type letters a step lighter, edged in their own colour.
  filePdfInk: "#fee2e2",
  fileTextInk: "#dbeafe",
  fileSheetInk: "#d3f4e8",
  fileSlidesInk: "#ffedd5",
  contrast: true,
};

/** One of the four: light or dark, with or without Høj kontrast. */
export function palette(isDark: boolean, contrast: boolean): Theme {
  if (isDark) return contrast ? darkContrast : dark;
  return contrast ? lightContrast : light;
}

export function useTheme(): Theme {
  return palette(useColorScheme() === "dark", useLook().contrast);
}

/** Messenger's six, in its order. */
export const QUICK_REACTIONS = ["❤️", "😂", "😮", "😢", "😡", "👍"];

/** The least a tap target is across (OSO-1339): Android's 48 dp, above Apple's 44 pt. */
export const TAP_TARGET = 48;
