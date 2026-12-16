import axe from "axe-core";

/**
 * AXE ON THETA'S MAIN PARTS (the "Accessibility AA" check, scripts/a11y/wcag-map.mjs).
 *
 * Each file in this folder renders one part of the app the way its own tests
 * do (same providers, same fixtures) and asks axe-core for every WCAG 2.0/2.1
 * level A and AA rule. A violation fails with the rule, the criteria it maps to,
 * the element and axe's advice.
 *
 * jsdom draws nothing, so the rules that need a real layout are off:
 *   - color-contrast: no computed colours (the tokens' contrast is measured by
 *     scripts/a11y/check.mjs aa instead);
 *   - target-size: no box sizes;
 *   - region: a part rendered alone stands outside the page's landmarks.
 */
const OFF = ["color-contrast", "target-size", "region"];
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/** "wcag412" → "4.1.2". */
const criteria = (tags: string[]) =>
  tags.filter((t) => /^wcag\d{3,4}$/.test(t)).map((t) => t.slice(4).replace(/^(\d)(\d)(\d+)$/, "$1.$2.$3"));

/**
 * jsdom loads no stylesheet, so Tailwind's hiding classes hide nothing and axe
 * would judge, say, a file picker that a browser never shows. The few that
 * take an element out of the page are given their real rule here.
 */
function hideWhatTailwindHides() {
  if (document.getElementById("axe-tailwind-hiding")) return;
  const style = document.createElement("style");
  style.id = "axe-tailwind-hiding";
  style.textContent = ".hidden { display: none !important; } .invisible { visibility: hidden !important; }";
  document.head.appendChild(style);
}

/** Every A/AA violation axe finds in `node`, as readable lines (empty: none). */
export async function axeViolations(node: Element): Promise<string[]> {
  hideWhatTailwindHides();
  const results = await axe.run(node, {
    runOnly: { type: "tag", values: AXE_TAGS },
    rules: Object.fromEntries(OFF.map((id) => [id, { enabled: false }])),
    resultTypes: ["violations"],
  });
  return results.violations.flatMap((v) =>
    v.nodes.map((n) => `${v.id} (WCAG ${criteria(v.tags).join(", ") || v.tags.join(", ")}): ${v.help}. Element: ${n.html.slice(0, 160)}. ${n.failureSummary?.replace(/\n\s*/g, " ") ?? ""}`),
  );
}
