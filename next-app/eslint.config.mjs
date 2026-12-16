import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import jsxA11y from "eslint-plugin-jsx-a11y";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  /**
   * ACCESSIBILITY, CHECKED ON EVERY PUSH (WCAG, OSO-1339): jsx-a11y's
   * recommended rules as errors, not the six warnings `next` turns on. What
   * was there when they were turned on is listed in eslint-suppressions.json
   * and may only shrink: a new click on a div, a picture without `alt` or a
   * label without its field fails lint. Fix one that is listed, then run
   * `pnpm exec eslint --prune-suppressions`.
   *
   * Not `no-autofocus`: the field a dialog opens on is focused on purpose,
   * the keyboard user's next step, as WAI-ARIA's dialog pattern asks.
   */
  {
    files: ["**/*.tsx"],
    rules: {
      ...jsxA11y.flatConfigs.recommended.rules,
      "jsx-a11y/no-autofocus": "off",
      // A choice card's label wraps its radio with the words three levels in.
      "jsx-a11y/label-has-associated-control": ["error", { depth: 3 }],
      // Beyond recommended (the "Accessibility AA" check, 2026-12): a `lang`
      // that is a real language (3.1.2), nothing focusable hidden from a
      // screen reader (4.1.2), and no link that only says "here" (2.4.4).
      "jsx-a11y/lang": "error",
      "jsx-a11y/no-aria-hidden-on-focusable": "error",
      "jsx-a11y/anchor-ambiguous-text": "error",
    },
  },
  // A test's fixture link is not a page's: "her" in a test of double taps reads to nobody.
  {
    files: ["**/__tests__/**/*.tsx", "**/*.test.tsx"],
    rules: { "jsx-a11y/anchor-ambiguous-text": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated, not hand-written — `ds-bundle/` is emitted by /design-sync
    // (its `_vendor/react.js` alone accounted for 1194 of 1309 lint problems,
    // which buried every real finding in this repo).
    "ds-bundle/**",
    ".ds-sync/**",
    // `pnpm test:coverage` writes its HTML report here (gitignored, but
    // eslint does not read .gitignore) — linting it added warnings that
    // came and went with whether you had run the tests.
    "coverage/**",
  ]),
]);

export default eslintConfig;
