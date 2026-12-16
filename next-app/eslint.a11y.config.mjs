// THE ACCESSIBILITY HALF OF LINT, ON ITS OWN (the "Accessibility AA" check,
// .github/workflows/ci-a11y.yml). The app's own config (eslint.config.mjs)
// with every rule but jsx-a11y's turned off, so this run says only what
// breaks WCAG A/AA: a picture without alt, a click with no keyboard, a field
// with no label, an aria attribute that does not exist ... The rules are the
// app config's, so `pnpm lint` and this check never disagree.
//
//   pnpm exec eslint --config eslint.a11y.config.mjs --suppressions-location eslint-suppressions.json --pass-on-unpruned-suppressions .
import eslintConfig from "./eslint.config.mjs";

export default eslintConfig.map((block) =>
  block.rules
    ? { ...block, rules: Object.fromEntries(Object.entries(block.rules).filter(([name]) => name.startsWith("jsx-a11y/"))) }
    : block,
);
