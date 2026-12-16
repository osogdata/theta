/**
 * PICTURES KEEP THEIR COLOURS UNDER SMART INVERT (OSO-1672). iPhone's Smart
 * Invert turns the interface dark and leaves alone only the views marked
 * `accessibilityIgnoresInvertColors`; a picture without the mark is shown as a
 * negative. This fails on:
 *
 *   1. any of these in src/ without the mark (bare or `={true}`; `={false}`
 *      or an expression counts as none), unless it has a `tintColor` that is
 *      always there (an icon drawn in the theme's colour; pictures only; one
 *      that may be `undefined`, `null` or `false`, or comes after `&&` or `||`,
 *      does not count):
 *      - expo-image's or react-native's Image or ImageBackground, under
 *        whatever name the file imports them (`Image as X`, single or double
 *        quotes, `import type` and a default import before the braces too),
 *        <Animated.Image>, and a component made by
 *        `createAnimatedComponent(<one of these>)` (ui/Gif's GifImage marks
 *        its own Image, so it is checked there);
 *      - expo-video's <VideoView> and react-native-webview's <WebView>,
 *        under whatever name the file imports them too (a default import of
 *        WebView included).
 *      A namespace import (`import * as M`) of expo-image, expo-video or
 *      react-native-webview fails: <M.Image> could not be checked.
 *      The mark may be on the element itself or on a <KeepColours> around it
 *      (ui/KeepColours, for a picture and what is drawn on it).
 *   2. the mark on any other element (a View, or a wrapper like KeepColours)
 *      without `collapsable={false}`: the new architecture flattens away a
 *      plain view whose only other prop is the mark, and the mark with it.
 *      KeepColours carries both (on iPhone), so the views wrapped in it pass.
 *
 * A deliberate exception to 1 says why in an `invert-ok: <reason>` comment in
 * the element or just above it: before it on its own line, on the last
 * non-blank line above, or in the block comment ending there. A bundled UI
 * picture that should turn dark with the screen gets such a comment too. It
 * reads the text, as the other checks do: a `tintColor` or mark that arrives
 * in a spread (`{...props}`) is not seen, nor one written in a comment.
 *
 * Run from mobile/: node scripts/check-smart-invert.cjs
 */
const fs = require("fs");
const path = require("path");

const files = [];
const walk = (dir) => {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.tsx$/.test(name) && !/\.test\./.test(name)) files.push(p);
  }
};
walk("src");

/**
 * The text of the opening tag starting at `from` (`<Name ... >` or `/>`): it
 * ends at the first `>` outside braces, strings and comments, so an `=>` in a
 * prop or an apostrophe in a line or block comment does not end or derail it.
 */
function tagAt(src, from) {
  let depth = 0;
  let quote = null;
  for (let i = from + 1; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      const end = src.indexOf("\n", i);
      if (end < 0) break;
      i = end;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 1;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return src.slice(from, i + 1);
  }
  return src.slice(from);
}

/** JSX in a braced value: a component's tag (`<Image`) or a self-closing end; a `<` comparison is not. */
const holdsJsx = (group) => /<[A-Z]|\/>/.test(group);

/**
 * The tag's own props: a braced value holding JSX (`head={<Image ... />}`) is
 * left out, so the props of an element passed in a prop are not read as its.
 * Any other braced value stays, `a < b ? x : y` included.
 */
function ownProps(tag) {
  let out = "";
  let depth = 0;
  let group = "";
  for (const c of tag) {
    if (depth === 0 && c !== "{") out += c;
    else {
      group += c;
      if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        if (!holdsJsx(group)) out += group;
        group = "";
      }
    }
  }
  return out + group;
}

/**
 * The tag's text without its comments (`// ...`, `/* ... *\/`, and so
 * `{/* ... *\/}`), strings left whole: a mark or `collapsable={false}` written
 * in a comment is not one.
 */
function withoutComments(tag) {
  let out = "";
  let quote = null;
  for (let i = 0; i < tag.length; i++) {
    const c = tag[i];
    if (quote) {
      out += c;
      if (c === "\\") out += tag[++i] ?? "";
      else if (c === quote) quote = null;
    } else if (c === "/" && tag[i + 1] === "/") {
      const end = tag.indexOf("\n", i);
      if (end < 0) break;
      i = end - 1;
    } else if (c === "/" && tag[i + 1] === "*") {
      const end = tag.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 1;
    } else {
      if (c === '"' || c === "'" || c === "`") quote = c;
      out += c;
    }
  }
  return out;
}

/**
 * The comment just before the element at `at`: what precedes it on its own
 * line and the last non-blank line above, or, when that line closes a block
 * comment, that whole comment. A reason further up does not count.
 */
function commentBefore(src, at) {
  const lines = src.slice(0, at).split("\n");
  const own = lines.pop();
  let i = lines.length - 1;
  while (i >= 0 && !lines[i].trim()) i--;
  if (i < 0) return own;
  let start = i;
  if (lines[i].includes("*/")) {
    while (start >= 0 && !lines[start].includes("/*")) start--;
    // A `*/` with no opener above is not a comment.
    if (start < 0) return own;
  }
  return [...lines.slice(start, i + 1), own].join("\n");
}

/**
 * The stretches of the file between a <KeepColours ...> and its own
 * </KeepColours>, nesting followed; a self-closing <KeepColours /> holds none.
 */
function keepColoursSpans(src) {
  const spans = [];
  const open = [];
  const re = /<(\/?)KeepColours\b/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1]) {
      const from = open.pop();
      if (from !== undefined) spans.push([from, m.index]);
      continue;
    }
    const tag = tagAt(src, m.index);
    if (!tag.endsWith("/>")) open.push(m.index + tag.length);
  }
  return spans;
}

/** The mark, bare or `={true}`: `={false}` or an expression is not it. */
const marked = (props) => /\baccessibilityIgnoresInvertColors\b(?!\s*=)|\baccessibilityIgnoresInvertColors\s*=\s*\{\s*true\s*\}/.test(props);

/** A tint that is always there: a value that may be missing (`cond ? c : undefined`, `cond && c`) is not one. */
function tinted(props) {
  const m = props.match(/\btintColor\s*(?:=\s*(?:"[^"]*"|'[^']*'|\{([^{}]*)\})|:\s*([^,}]+))/);
  if (!m) return false;
  return !/\bundefined\b|\bnull\b|\bfalse\b|&&|\|\|/.test(m[1] ?? m[2] ?? "");
}

/** Per module: the names it exports that are checked, which list they join, and its default export's, if any. */
const MODULES = {
  "expo-image": { names: ["Image", "ImageBackground"], kind: "pictures" },
  "react-native": { names: ["Image", "ImageBackground"], kind: "pictures" },
  "expo-video": { names: ["VideoView"], kind: "always" },
  "react-native-webview": { names: ["WebView"], kind: "always", default: "WebView" },
};
const namespaced = [];

/**
 * The local names of the checked components a file imports: `{ X }`,
 * `{ X as Y }`, `{ type X }` and `import type`, and a default import where the
 * module's default is one of them. A namespace import (`* as M`) of a module
 * of expo-image, expo-video or react-native-webview is refused: `<M.Image>`
 * would go unchecked.
 */
function importedNames(f, src) {
  const found = { pictures: [], always: [] };
  for (const imp of src.matchAll(/\bimport\s+(?:type\s+)?([^;]*?)\s*\bfrom\s*["']([^"']+)["']/g)) {
    const mod = MODULES[imp[2]];
    if (!mod) continue;
    const clause = imp[1];
    if (/\*\s*as\s+\w+/.test(clause) && imp[2] !== "react-native") {
      namespaced.push(`${f}:${src.slice(0, imp.index).split("\n").length} ${imp[2]}`);
    }
    const def = clause.match(/^\s*(\w+)\s*(?:,|$)/);
    if (def && mod.default) found[mod.kind].push(def[1]);
    const braces = clause.match(/\{([^}]*)\}/);
    for (const part of braces ? braces[1].split(",") : []) {
      const m = part.trim().match(/^(?:type\s+)?(\w+)(?:\s+as\s+(\w+))?$/);
      if (m && mod.names.includes(m[1])) found[mod.kind].push(m[2] || m[1]);
    }
  }
  return found;
}

const misses = [];
const flattened = [];
const exempted = [];
for (const f of files) {
  const src = fs.readFileSync(f, "utf8");
  // The names this file gives expo-image's and react-native's Image and
  // ImageBackground, expo-video's VideoView and react-native-webview's WebView,
  // from every import of them (a type-only import, an alias, a default import).
  const { pictures: images, always } = importedNames(f, src);
  const pictures = [...images, "Animated.Image"];
  // `const X = createAnimatedComponent(Image)`, or `Animated.createAnimatedComponent(Image)`.
  for (const made of src.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*(?:\w+\.)?createAnimatedComponent\(\s*([\w.]+)\s*\)/g)) {
    if (pictures.includes(made[2])) pictures.push(made[1]);
  }
  const names = [...pictures, ...always];

  // Rule 2: the mark on anything else needs collapsable={false}.
  for (const t of src.matchAll(/(?<![\w.])<([A-Z][\w.]*)\b/g)) {
    if (names.includes(t[1])) continue;
    const tag = withoutComments(ownProps(tagAt(src, t.index)));
    if (!marked(tag)) continue;
    if (/\bcollapsable\s*=\s*\{\s*false\s*\}/.test(tag)) continue;
    flattened.push(`${f}:${src.slice(0, t.index).split("\n").length} <${t[1]}>`);
  }

  // Not a type argument (`useRef<WebView>`): JSX follows a space, a bracket or an operator.
  const spans = keepColoursSpans(src);
  const re = new RegExp(`(?<![\\w.])<(${names.map((n) => n.replace(".", "\\.")).join("|")})\\b`, "g");
  let m;
  while ((m = re.exec(src))) {
    const tag = tagAt(src, m.index);
    const own = ownProps(tag);
    const bare = withoutComments(own);
    if (marked(bare)) continue;
    if (pictures.includes(m[1]) && tinted(bare)) continue;
    if (/invert-ok:/.test(own) || /invert-ok:/.test(commentBefore(src, m.index))) {
      exempted.push(`${f}:${src.slice(0, m.index).split("\n").length} <${m[1]}>`);
      continue;
    }
    if (spans.some(([from, to]) => from <= m.index && m.index < to)) continue;
    const line = src.slice(0, m.index).split("\n").length;
    misses.push(`${f}:${line} <${m[1]}>`);
  }
}

if (misses.length) {
  console.error(
    `Pictures shown as negatives under iPhone Smart Invert: add accessibilityIgnoresInvertColors, or wrap the picture and what lies on it in ui/KeepColours, or say why not in an "invert-ok: <reason>" comment.\n  ${misses.join("\n  ")}`,
  );
}
if (flattened.length) {
  console.error(
    `accessibilityIgnoresInvertColors on a view without collapsable={false}: the new architecture flattens the view away and the mark with it. Add collapsable={false}, or use ui/KeepColours.\n  ${flattened.join("\n  ")}`,
  );
}
if (namespaced.length) {
  console.error(
    `A namespace import (\`import * as M\`) of expo-image, expo-video or react-native-webview: this check cannot see <M.Image>, <M.VideoView> or <M.WebView>. Import the component by name instead.\n  ${namespaced.join("\n  ")}`,
  );
}
if (misses.length || flattened.length || namespaced.length) process.exit(1);
console.log(
  `smart invert: ${files.length} files checked; every picture, video and web view keeps its colours except ${exempted.length} with an invert-ok reason:\n  ${exempted.join("\n  ")}`,
);
