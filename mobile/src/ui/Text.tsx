import { createContext, forwardRef, useContext } from "react";
import {
  Platform,
  StyleSheet,
  Text as RNText,
  TextInput as RNTextInput,
  type TextInputProps,
  type TextProps,
  type TextStyle,
} from "react-native";

import { useTheme } from "./theme";
import { DEFAULT_LOOK, getLook, useLook, type Look } from "../settings/appearance";
import Constants from "expo-constants";

/**
 * The web's type (next-app/app/globals.css): Inter, running text at weight
 * 400, emphasis at 500/600 (700 renders as 600, below). The weights — and the italics below — are
 * separate font files embedded at build time (app.json → expo-font;
 * assets/fonts; fonts.web.ts for the web preview), named by PostScript name
 * so iOS and Android agree — which is why a weight becomes a file here
 * instead of `fontWeight` (Android would fake it from the wrong file).
 *
 * No Bold: 700 and up are SemiBold, as 600 is — the web's heaviest weight
 * read too heavy on the phone (OSO-969). 500 against 600 is kept: a chosen
 * tab or segment is told apart by it. Inter-Bold stays embedded — dropping
 * it from app.json would change the native fingerprint and need a store build
 * — and Ekstra tydelig tekst uses it (`INTER_BOLDER`).
 *
 * NO EXTRALIGHT, AND THAT IS LOAD-BEARING ON iOS (2026-11-30). iOS does not
 * draw the named file: React Native re-resolves it to its family at a weight
 * it reads off the file's NAME (RCTFont.mm, `RCTGetFontWeight`: the last word
 * of "Inter-ExtraLight" is "light"). With ExtraLight embedded, it and Light
 * both read as UIFontWeightLight, and the first in the family — ExtraLight —
 * won: every body text on iPhone was drawn a step thinner than Light, fainter
 * than the same page in Safari. So 100 and 200 are Light, and no file but
 * Inter-Light may end in "light".
 */
const INTER = {
  "100": "Inter-Light",
  "200": "Inter-Light",
  "300": "Inter-Light",
  "400": "Inter-Regular",
  normal: "Inter-Regular",
  "500": "Inter-Medium",
  "600": "Inter-SemiBold",
  "700": "Inter-SemiBold",
  bold: "Inter-SemiBold",
  "800": "Inter-SemiBold",
  "900": "Inter-SemiBold",
} as const;
/**
 * EKSTRA TYDELIG TEKST (OSO-1244): every weight one step heavier — the body's
 * 300 becomes Regular, 500 SemiBold, and 600 (and up) Inter-Bold, which is
 * embedded already. With the switch off 700 stays SemiBold, as above.
 */
const INTER_BOLDER = {
  "100": "Inter-Light",
  "200": "Inter-Light",
  "300": "Inter-Regular",
  "400": "Inter-Medium",
  normal: "Inter-Medium",
  "500": "Inter-SemiBold",
  "600": "Inter-Bold",
  "700": "Inter-Bold",
  bold: "Inter-Bold",
  "800": "Inter-Bold",
  "900": "Inter-Bold",
} as const satisfies Record<keyof typeof INTER, string>;
type InterFile = (typeof INTER)[keyof typeof INTER] | (typeof INTER_BOLDER)[keyof typeof INTER_BOLDER];

/**
 * The italic files shipped: one per upright a body can render in, Light
 * through Bold. Light, Regular and Bold italics came with OSO-1235's store
 * build: the Light body (OSO-1241), and Ekstra tydelig tekst's Regular body
 * and Bold emphasis (`INTER_BOLDER`).
 */
const ITALIC: Record<InterFile, string> = {
  "Inter-Light": "Inter-LightItalic",
  "Inter-Regular": "Inter-Italic",
  "Inter-Medium": "Inter-MediumItalic",
  "Inter-SemiBold": "Inter-SemiBoldItalic",
  "Inter-Bold": "Inter-BoldItalic",
};

/**
 * The web's body weight (`body { font-weight: 400 }`): text that names no
 * weight is Inter Regular, as on the web. It was ExtraLight (200) until the app
 * caught up with the web's 2026-09-28 step to 300; 200 read thin and tiring,
 * the chat above all (OSO-1241). Light (300) gave way to Regular on 2026-12-08.
 */
export const BODY_WEIGHT = "400";

/**
 * Høj kontrast lifts the body to 500, as the web's `.high-contrast body`
 * (OSO-1300). Ekstra tydelig tekst already draws a 400 body as Medium, so
 * with both on it stays Medium, as on the web.
 */
function bodyWeight(bolder: boolean, contrast: boolean): string {
  return contrast && !bolder ? "500" : BODY_WEIGHT;
}

export function interFamily(weight: TextStyle["fontWeight"] = BODY_WEIGHT, bolder = getLook().bold): string {
  const table: Record<string, InterFile> = bolder ? INTER_BOLDER : INTER;
  return table[String(weight)] ?? table[BODY_WEIGHT];
}

/**
 * Every weight × slant as a finished style, made once. The file is named on
 * every platform; what differs is `fontStyle`, because the resolvers differ:
 *
 * - iOS (RN's RCTFontWithFontProperties, new arch) re-resolves a named file to
 *   its FAMILY — all our Inter files are family "Inter" — at the named file's
 *   weight, keeping only fonts whose italic trait matches `fontStyle`. So an
 *   italic file must be asked for WITH `fontStyle: "italic"`, or it resolves to
 *   the upright of its weight.
 * - Android and web take the named file as it is; `fontStyle: "italic"` on top
 *   would slant it a second time (synthetically), so they get "normal".
 *
 * `fontWeight` is pinned to "normal", and the pin is load-bearing: "normal" is
 * UIFontWeightRegular, i.e. 0.0, and RCTFontWithFontProperties
 * (react-native/ReactCommon/react/renderer/textlayoutmanager/platform/ios/
 * react/renderer/textlayoutmanager/RCTFontUtils.mm, ~line 364) reads 0.0 as
 * "use the named file's weight": `fontWeight = (fontWeight != 0.0) ? fontWeight
 * : RCTGetFontWeight(font)`. Any other weight — one we set, or one inherited
 * from an ancestor span — would make iOS pick the family member nearest THAT
 * weight instead of the file named here. And
 * `fontStyle` is always stated, so a span never inherits a slant it did not ask for.
 */
const FACES: Record<string, TextStyle> = {};
for (const [bolder, table] of [[false, INTER], [true, INTER_BOLDER]] as const) {
  for (const [weight, family] of Object.entries(table) as [string, InterFile][]) {
    for (const italic of [false, true]) {
      FACES[`${weight}|${italic}|${bolder}`] = Object.freeze({
        fontFamily: italic ? ITALIC[family] : family,
        fontStyle: italic && Platform.OS === "ios" ? "italic" : "normal",
        fontWeight: "normal",
      });
    }
  }
}

/**
 * THE face for a weight and slant — every Text, body span and composer run
 * goes through here. `bolder`: Ekstra tydelig tekst, `contrast`: Høj kontrast
 * (it sets the body weight, `bodyWeight`), each read from the store when not given. A span drawn outside `Text` re-renders on a change because what
 * draws it reads the theme (`useTheme()` reads the same context).
 */
export function interFace(weight?: TextStyle["fontWeight"], italic = false, bolder = getLook().bold, contrast = getLook().contrast): TextStyle {
  const body = bodyWeight(bolder, contrast);
  return FACES[`${String(weight ?? body)}|${italic}|${bolder}`] ?? FACES[`${body}|${italic}|${bolder}`];
}

/**
 * The web's display face (the wordmark, the login's pitch): Neureal, one
 * weight. Page headings left it for Inter Semi Bold on 2026-12-08
 * (`PAGE_TITLE`). Pinned like `FACES` so iOS keeps the named file.
 * A build without Neureal (it is not in the public repo; app.config.js) says
 * so in `extra.displayFont`, and gets Inter.
 */
const DISPLAY_FAMILY: string =
  (Constants.expoConfig?.extra?.displayFont as string | undefined) ?? "Neureal-Regular";
export const DISPLAY: TextStyle = Object.freeze({ fontFamily: DISPLAY_FAMILY, fontWeight: "normal", fontStyle: "normal" });

/**
 * A PAGE'S HEADING — the web's `PAGE_TITLE` (components/ui/PageHeader.tsx) at a
 * phone's width: Inter Semi Bold 20/28, -0.02em (2026-12-08; it was Neureal 24).
 * Figma's "Heading/Page small". Drawn through `Text`, so Ekstra tydelig tekst
 * takes it to Bold.
 */
export const PAGE_TITLE: TextStyle = Object.freeze({ fontSize: 20, lineHeight: 28, fontWeight: "600", letterSpacing: -0.4 });

/**
 * A native stack header's title: the page titles' face and size (`PAGE_TITLE`)
 * — every header, so a pushed page's title (Administration, Indstillinger, a
 * group) reads as the tabs' own do (Thea, 2026-10-07). The system draws it, not
 * `Text`, so it names its file: Inter Semi Bold, whatever Udseende says.
 */
export const HEADER_TITLE = Object.freeze({ fontFamily: "Inter-SemiBold", fontWeight: "normal" as const, fontSize: 20, letterSpacing: -0.4 });

/** RN's own size for a Text that names none. */
const DEFAULT_SIZE = 14;

/**
 * A style in Inter, at Udseende's size and weight (OSO-1243, OSO-1244).
 *
 * TEKSTSTØRRELSE multiplies the size (and a line height with it) ON TOP of the
 * phone's own text size, which RN still applies after us. A label that caps
 * the phone's scale (`maxFontSizeMultiplier`) keeps its cap in total: our
 * factor is taken out of the cap, and where the factor alone is past it, the
 * factor is cut to the cap. `allowFontScaling={false}` is a fixed size, and
 * stays one.
 *
 * A NESTED Text that names no size inherits its parent's, already scaled; it
 * must not get RN's 14 × the factor of its own. Only the outermost one is
 * given that default.
 */
export function typeset(
  style: TextProps["style"],
  look: Pick<Look, "scale" | "bold" | "contrast"> = DEFAULT_LOOK,
  { nested = false, allowFontScaling = true, maxFontSizeMultiplier }: { nested?: boolean; allowFontScaling?: boolean; maxFontSizeMultiplier?: number | null } = {},
): { style: TextProps["style"]; maxFontSizeMultiplier?: number | null } {
  const flat = StyleSheet.flatten(style) ?? {};
  let factor = allowFontScaling ? look.scale : 1;
  let cap = maxFontSizeMultiplier;
  if (factor !== 1 && cap != null && cap > 0) {
    factor = Math.min(factor, cap);
    cap = cap / factor;
  }
  const sized: TextStyle | null =
    factor === 1 || (nested && flat.fontSize == null)
      ? null
      : {
          fontSize: (flat.fontSize ?? DEFAULT_SIZE) * factor,
          ...(typeof flat.lineHeight === "number" && { lineHeight: flat.lineHeight * factor }),
        };
  // An explicit face (icons, monospace) keeps its face; only its size follows.
  if (flat.fontFamily) return { style: sized ? [style, sized] : style, maxFontSizeMultiplier: cap };
  const { fontWeight, fontStyle, ...rest } = flat;
  return { style: [rest, interFace(fontWeight, fontStyle === "italic", look.bold, look.contrast), sized], maxFontSizeMultiplier: cap };
}

/** Inside a Text: tells a nested one it inherits its size (see `typeset`). */
const InsideText = createContext(false);

export const Text = forwardRef<RNText, TextProps>(function Text({ style, children, ...props }, ref) {
  const look = useLook();
  const nested = useContext(InsideText);
  const set = typeset(style, look, { nested, allowFontScaling: props.allowFontScaling, maxFontSizeMultiplier: props.maxFontSizeMultiplier });
  const text = (
    <RNText ref={ref} {...props} maxFontSizeMultiplier={set.maxFontSizeMultiplier} style={set.style}>
      {children}
    </RNText>
  );
  // Plain words cannot hold a nested Text, so they need no provider: most Texts are that.
  return nested || typeof children === "string" || typeof children === "number" ? text : <InsideText.Provider value>{text}</InsideText.Provider>;
});

/**
 * A FIELD'S NAME, ABOVE IT: a placeholder goes when you type or when the phone
 * fills the field in (WCAG 3.3.2). The field carries the same name for a
 * screen reader (`accessibilityLabel`), so this one is seen and not said, or
 * it would be read twice.
 */
export function FieldName({ style, children }: Pick<TextProps, "style" | "children">) {
  return (
    <Text style={style} accessibilityElementsHidden importantForAccessibility="no">
      {children}
    </Text>
  );
}

/**
 * A HEADING ONLY A SCREEN READER HEARS (WCAG 1.3.1), the web's `sr-only` h1:
 * a page whose content says what it is to the eye (the feed, a post) still
 * has a heading to find it by. One point, absolute and see-through: it takes
 * no room and nothing is drawn.
 */
export function HiddenHeading({ children }: { children: string }) {
  return (
    <RNText accessibilityRole="header" style={styles.hidden}>
      {children}
    </RNText>
  );
}

/**
 * A text field in Inter, its words — and its placeholder — centred in a
 * one-line field (Thea, 2026-10-07: "Skriv et navn" sat low). Android pads
 * the text with the font's extra leading and, in a field with a fixed height,
 * its own vertical padding; neither is wanted. A field that sets its own
 * vertical padding keeps it; a multiline one starts at the top. Its
 * placeholder is the theme's `placeholder` grey.
 */
export const TextInput = forwardRef<RNTextInput, TextInputProps>(function TextInput({ style, placeholderTextColor, ...props }, ref) {
  // Every field's placeholder in the one readable grey, unless it says otherwise.
  const theme = useTheme();
  const look = useLook();
  const flat = StyleSheet.flatten(style) ?? {};
  const ownPadding = flat.padding != null || flat.paddingVertical != null || flat.paddingTop != null || flat.paddingBottom != null;
  const base = props.multiline ? inputs.multiline : flat.height != null && !ownPadding ? [inputs.line, inputs.unpadded] : inputs.line;
  const set = typeset(style as TextProps["style"], look, { allowFontScaling: props.allowFontScaling, maxFontSizeMultiplier: props.maxFontSizeMultiplier });
  return (
    <RNTextInput
      ref={ref}
      placeholderTextColor={placeholderTextColor ?? theme.placeholder}
      // Sideways, Android otherwise swaps the whole app for its own black
      // typing field with a "DONE" button, hiding the field's own buttons and
      // what is being answered (WCAG 1.3.4).
      disableFullscreenUI
      {...props}
      maxFontSizeMultiplier={set.maxFontSizeMultiplier}
      style={[base, set.style] as TextInputProps["style"]}
    />
  );
});
export type TextInput = RNTextInput;

const styles = StyleSheet.create({
  hidden: { position: "absolute", top: 0, left: 0, width: 1, height: 1, overflow: "hidden", color: "transparent" },
});

const inputs = StyleSheet.create({
  line: { includeFontPadding: false, textAlignVertical: "center" },
  unpadded: { paddingVertical: 0 },
  multiline: { includeFontPadding: false, textAlignVertical: "top" },
});
