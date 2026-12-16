import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";

/**
 * THE PALETTE PASSES AA, AND STAYS PASSING (OSO-636)
 *
 * `--subtle-foreground` shipped at gray-400 for a year: 2.54:1 on white, below
 * WCAG's 3:1 floor for anything at all, on every timestamp, byline, member
 * count and hint in the app. It was fixed once as an opt-in (OSO-304) and only
 * became the default when the accessibility review measured what the default
 * actually cost — 342 failing nodes in light, 346 in dark
 * (docs/a11y/2026-09-08-audit.md §2.4).
 *
 * Nothing stopped that, and nothing would stop it coming back: a token is one
 * hex value in one file, and "is this grey still readable" is not a question
 * anybody re-asks while retuning a palette. So it is asked here, from the
 * stylesheet itself rather than from a copy of the values — a test holding its
 * own duplicate of the palette would go green while the app went grey.
 *
 * THE RULE IS ink × EVERY ground it can land on, not ink × one nominal
 * background. `--muted` is the tightest for light text tokens and `--surface-2`
 * for dark ones, and neither is the page background — the pairing that actually
 * fails is rarely the one a designer pictures.
 */

/** WCAG 1.4.6, AAA: every look reaches it for text since OSO-1698. */
const AAA_BODY = 7;
/** WCAG 1.4.11: an edge or a control's outline. */
const NON_TEXT = 3;

const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf-8");

/** The tokens declared inside one CSS block, as name → hex. */
function tokensIn(selector: string): Record<string, string> {
  // The block runs from the selector's `{` to the first `}` at depth zero.
  const start = css.indexOf(selector);
  expect(start, `${selector} is not in globals.css`).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  const body = css.slice(open + 1, css.indexOf("\n}", open));
  const out: Record<string, string> = {};
  for (const [, name, value] of body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    out[name] = value;
  }
  return out;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Text tokens, and every surface token a page can put them on. */
const INKS = ["foreground", "muted-foreground", "subtle-foreground", "primary", "destructive", "accent"];
const GROUNDS = ["background", "surface", "surface-2", "muted"];
/** A document's file-type square (components/DocumentBadge.tsx); "other" is --muted. */
const FILE_KINDS = ["pdf", "text", "sheet", "slides"];

describe.each([
  ["light", ":root {"],
  ["dark", ".dark {"],
])("%s palette", (mode, selector) => {
  const tokens = tokensIn(selector);

  it("declares every token this test reasons about", () => {
    // A renamed or removed token must fail loudly. Reading `undefined` into
    // the ratio maths below would otherwise produce NaN, and `NaN >= 4.5` is
    // false — which happens to fail here, but for the wrong reason and with an
    // unreadable message.
    for (const name of [...INKS, ...GROUNDS, "primary-foreground", "primary-muted", "primary-solid", "primary-solid-foreground"]) {
      expect(tokens[name], `--${name} missing from the ${mode} palette`).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  for (const ink of INKS) {
    it(`--${ink} reaches 7:1 on every surface`, () => {
      for (const ground of GROUNDS) {
        const r = ratio(tokens[ink], tokens[ground]);
        expect(
          r,
          `${mode}: --${ink} on --${ground} is ${r.toFixed(2)}:1, below ${AAA_BODY}:1`,
        ).toBeGreaterThanOrEqual(AAA_BODY);
      }
    });
  }

  /**
   * The pairs a filled thing is made of. --primary is the link colour and a
   * fill for counts and the chosen pill; a filled button has its own pair,
   * --primary-solid, because light mode's is a pale fill under dark ink.
   */
  it.each([
    ["primary-foreground", "primary"],
    ["primary-solid-foreground", "primary-solid"],
    ["destructive-foreground", "destructive-solid"],
    ["success-foreground", "success"],
    ["success-foreground", "success-hover"],
  ])("--%s reaches 7:1 on --%s", (ink, fill) => {
    const r = ratio(tokens[ink], tokens[fill]);
    expect(r, `${mode}: ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
  });

  it("--primary-strong-foreground reaches 7:1 on --primary-strong, your own message bubble", () => {
    const root = tokensIn(":root {");
    const fill = tokens["primary-strong"] ?? root["primary-strong"];
    const ink = tokens["primary-strong-foreground"] ?? root["primary-strong-foreground"];
    const r = ratio(ink, fill);
    expect(r, `${mode}: ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
  });

  it("--destructive reaches 7:1 as text on --destructive-muted, an error box", () => {
    const r = ratio(tokens["destructive"], tokens["destructive-muted"]);
    expect(r, `${mode}: ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
  });

  it("keeps a placeholder at 7:1 on every surface and every field, apart from the typed ink", () => {
    // A field is --surface (ui/Input, ui/Textarea) or --muted (the composers' grey pill).
    expect(tokens["placeholder-foreground"]).not.toBe(tokens["foreground"]);
    for (const ground of GROUNDS) {
      const r = ratio(tokens["placeholder-foreground"], tokens[ground]);
      expect(r, `${mode}: --placeholder-foreground on --${ground} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
    }
  });

  it("keeps a new comment's dot at 3:1 on the card and on its tint, the flash's peak included", () => {
    for (const ground of ["surface", "muted", "highlight-muted", "highlight"]) {
      const r = ratio(tokens["new-dot"], tokens[ground]);
      expect(r, `${mode}: --new-dot on --${ground} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(NON_TEXT);
    }
  });

  it("--primary reaches 7:1 as text on --primary-muted", () => {
    const r = ratio(tokens["primary"], tokens["primary-muted"]);
    expect(r, `${mode}: ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
  });

  it("puts each state's ink on its own ground at 7:1", () => {
    for (const state of ["primary", "destructive", "success", "warning"]) {
      const r = ratio(tokens[`${state}-muted-foreground`], tokens[`${state}-muted`]);
      expect(r, `${mode}: --${state}-muted-foreground on --${state}-muted is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
    }
  });

  it("puts a document's file-type letters on their fill at 7:1", () => {
    for (const kind of FILE_KINDS) {
      const r = ratio(tokens[`file-${kind}-foreground`], tokens[`file-${kind}`]);
      expect(r, `${mode}: --file-${kind}-foreground on --file-${kind} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
    }
  });

  /** "Navn bekræftet": the ID card beside a name on any ground, and the pill's words on its blue. */
  it("draws the confirmed name's blue at 7:1 on every surface, and its pill's words and edge on the pill", () => {
    for (const ground of [...GROUNDS, "info-muted"]) {
      const r = ratio(tokens["info"], tokens[ground]);
      expect(r, `${mode}: --info on --${ground} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
    }
    const ink = ratio(tokens["info-muted-foreground"], tokens["info-muted"]);
    expect(ink, `${mode}: --info-muted-foreground on --info-muted is ${ink.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
    for (const ground of ["background", "surface", "info-muted"]) {
      const r = ratio(tokens["info-border"], tokens[ground]);
      expect(r, `${mode}: --info-border on --${ground} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(NON_TEXT);
    }
  });

  it("keeps a green edge you can see (3:1) now that the green fill is pale", () => {
    for (const ground of ["background", "surface", "success-muted"]) {
      const r = ratio(tokens["success-border"], tokens[ground]);
      expect(r, `${mode}: --success-border on --${ground} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(NON_TEXT);
    }
  });
});

/**
 * HØJ KONTRAST (OSO-1245): the AA palette above is everybody's; this one goes
 * to AAA for whoever turns it on (or whose browser asks for more contrast).
 * Its blocks hold only what they change, so each is read over the palette it
 * changes: light over `:root`, dark over `:root` and `.dark`.
 */
describe.each([
  ["light", [":root {", ".high-contrast:not(.dark) {"]],
  ["dark", [":root {", ".dark {", ".dark.high-contrast {"]],
])("%s high-contrast palette", (mode, selectors) => {
  const tokens = Object.assign({}, ...selectors.map(tokensIn)) as Record<string, string>;

  for (const ink of INKS) {
    it(`--${ink} reaches 7:1 on every surface`, () => {
      for (const ground of GROUNDS) {
        const r = ratio(tokens[ink], tokens[ground]);
        expect(r, `${mode} HC: --${ink} on --${ground} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
      }
    });
  }

  it("draws all text in one ink, no grey levels (OSO-1300)", () => {
    const ink = mode === "light" ? "#000000" : "#ffffff";
    for (const name of ["foreground", "muted-foreground", "subtle-foreground"]) {
      expect(tokens[name], `${mode} HC: --${name}`).toBe(ink);
    }
  });

  it("keeps a placeholder at 7:1 on every surface, and apart from the typed ink (OSO-1300, OSO-1698)", () => {
    expect(tokens["placeholder-foreground"]).not.toBe(tokens["foreground"]);
    for (const ground of GROUNDS) {
      const r = ratio(tokens["placeholder-foreground"], tokens[ground]);
      expect(r, `${mode} HC: --placeholder-foreground on --${ground} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
    }
  });

  it("keeps the filled buttons readable", () => {
    for (const [ink, fill] of [["primary-foreground", "primary"], ["primary-solid-foreground", "primary-solid"], ["destructive-foreground", "destructive-solid"], ["success-foreground", "success"], ["success-foreground", "success-hover"]]) {
      const r = ratio(tokens[ink], tokens[fill]);
      expect(r, `${mode} HC: --${ink} on --${fill} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
    }
  });

  it("keeps the strong violet at 7:1: your own bubble, the audio player", () => {
    const r = ratio(tokens["primary-strong-foreground"], tokens["primary-strong"]);
    expect(r, `${mode} HC: --primary-strong-foreground on --primary-strong is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
  });

  it("edges the solid violets where their fill alone does not stand off the page (3:1)", () => {
    for (const fill of ["primary-solid", "primary-strong"]) {
      const fillOnPage = Math.min(...["background", "surface", "muted"].map((g) => ratio(tokens[fill], tokens[g])));
      if (fillOnPage >= NON_TEXT) continue;
      expect(css, `${mode} HC: --${fill} is ${fillOnPage.toFixed(2)}:1 on the page, so it needs an edge`).toMatch(
        new RegExp(`\\.dark\\.high-contrast :is\\([^)]*\\.bg-${fill}\\b[^)]*\\) \\{[^}]*inset 0 0 0 1px var\\(--foreground\\)`),
      );
      const r = ratio(tokens["foreground"], tokens[fill]);
      expect(r, `${mode} HC: the edge on --${fill} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(NON_TEXT);
    }
  });

  it("draws a switch not in effect at 7:1 for its tick and 3:1 for its track and knob", () => {
    const tick = ratio(tokens["control-muted"], tokens["control-muted-knob"]);
    expect(tick, `${mode} HC: the tick on its knob is ${tick.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
    for (const ground of GROUNDS) {
      const r = ratio(tokens["control-muted"], tokens[ground]);
      expect(r, `${mode} HC: --control-muted on --${ground} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(NON_TEXT);
    }
  });

  it("puts a document's file-type letters on their fill at 7:1", () => {
    for (const kind of FILE_KINDS) {
      const r = ratio(tokens[`file-${kind}-foreground`], tokens[`file-${kind}`]);
      expect(r, `${mode} HC: --file-${kind}-foreground on --file-${kind} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
    }
  });

  it("keeps red text at 7:1 on its own box", () => {
    const r = ratio(tokens["destructive"], tokens["destructive-muted"]);
    expect(r, `${mode} HC: --destructive on --destructive-muted is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
  });

  it("puts each state's ink on its own ground at 7:1", () => {
    for (const state of ["primary", "destructive", "success", "warning"]) {
      const r = ratio(tokens[`${state}-muted-foreground`], tokens[`${state}-muted`]);
      expect(r, `${mode} HC: --${state}-muted-foreground on --${state}-muted is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(AAA_BODY);
    }
  });

  it("draws borders you can see (3:1) on the page and on a card", () => {
    for (const ground of ["background", "surface"]) {
      const r = ratio(tokens["border"], tokens[ground]);
      expect(r, `${mode} HC: --border on --${ground} is ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(NON_TEXT);
    }
  });
});

/**
 * The setting OSO-304 shipped and OSO-636 retired. Left as a test because the
 * failure it guards is silent: re-adding the class without re-adding the
 * boot script, the storage key and the control would style nobody, and
 * re-adding the values as an opt-in would put the accessible palette back
 * behind a door. (Høj kontrast, OSO-1245, is a different thing: it goes past
 * AA, from a palette that already passes it.)
 */
it("has no .contrast-high opt-in — the raised values are the defaults", () => {
  expect(css).not.toContain("contrast-high {");
});
