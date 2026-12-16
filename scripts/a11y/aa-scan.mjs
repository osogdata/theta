// WCAG 2.1 A/AA rules read from the source, web and Native, for the blocking
// "Accessibility AA" check. Each rule is narrow on purpose: it finds the plain
// form of a break and says how to fix it. Today's code is counted per file in
// scripts/a11y/aa-ratchets.json (known gaps among it), so new code fails and
// old code passes until it is fixed.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, sep, posix } from "node:path";
import { lineOf } from "./tokens.mjs";
import { sourceFiles, openingTags, classText, code } from "./scan.mjs";

export const AA_RATCHET_FILE = "scripts/a11y/aa-ratchets.json";

function nativeFiles(root) {
  const out = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) out.push(relative(root, p).split(sep).join("/"));
    }
  };
  walk(join(root, "mobile/src"));
  walk(join(root, "mobile/app"));
  return out.sort();
}

/** The text of a JSX attribute's `{…}` value starting at `i` (the `{`), or null. */
function braced(text, i) {
  if (text[i] !== "{") return null;
  let depth = 0;
  let quote = null;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (quote) {
      if (c === "\\") j++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(i + 1, j);
  }
  return null;
}

/** The body of a function named `name` in `text` (`const name = (…) => …` or `function name(…) {…}`), or null. */
function bodyOf(text, name) {
  const m = new RegExp(`(?:const|let)\\s+${name}\\s*=\\s*(?:async\\s*)?\\([^)]*\\)\\s*(?::[^=]+)?=>\\s*|function\\s+${name}\\s*\\([^)]*\\)\\s*(?::[^{]+)?`).exec(text);
  if (!m) return null;
  const at = m.index + m[0].length;
  if (text[at] === "{") return braced(text, at);
  return text.slice(at, text.indexOf("\n", at));
}

/**
 * HITS LOOKED AT AND FOUND NOT TO BREAK THE CRITERION, each with the reason.
 * Kept here, not in a ratchet, so a count in aa-ratchets.json is always a real
 * gap. Add one only after checking it, with the reason in the commit.
 */
const NOT_A_BREAK = [
  {
    rule: "actionOnPress",
    file: "mobile/src/Dock.tsx",
    line: /^\s*SLIDE_ON_TOUCH \? \(\) => slide\.to\(i\) : undefined\s*$/,
    why: "on iOS the highlight slides under the finger as it lands, feedback only: the tab opens on release, and the highlight goes back if the finger slides off",
  },
  {
    rule: "nativeFontScalingOff",
    file: "mobile/src/events/EventCard.tsx",
    line: /styles\.leaf(?:Month|Day)/,
    why: "the calendar leaf on the cover repeats the date the card writes out in words below it, in text that scales (1.4.4: no content is lost)",
  },
];
const notABreak = (rule, file, lineText) => NOT_A_BREAK.some((n) => n.rule === rule && n.file === file && n.line.test(lineText));

// ---------------------------------------------------------------------------
// The rules. Each: { id, crit, title, why, fix, scan(root) -> [{file, line, detail}] }
// ---------------------------------------------------------------------------

const FOCUSABLE_TAG = /^(?:button|a|Link|input|textarea|select|summary|iframe)$/;
const OUTLINE_OFF = /(?<![\w-])(?:[\w\-\[\]&:*]+:)?outline-(?:none|hidden)(?![\w-])/;
const FOCUS_REPLACED = /focus-visible:|focus-within:|has-\[:focus-visible\]|group-focus-visible|peer-focus-visible|\[&:focus-visible\]|FIELD_EDGE|focusRing|FOCUS_RING/;

const focusVisible = {
  id: "focusOutlineRemoved",
  crit: "2.4.7",
  title: "Focus outline removed with nothing in its place",
  why: "A keyboard user cannot see where they are once the outline is gone.",
  fix: "Keep the outline, or add a `focus-visible:` ring/outline/border in the same className (`focus-visible:ring-2 focus-visible:ring-ring`, as ui/Input does).",
  scan(root) {
    const out = [];
    for (const file of sourceFiles(root)) {
      const text = code(readFileSync(join(root, file), "utf8"));
      for (const tag of openingTags(text)) {
        const focusable = FOCUSABLE_TAG.test(tag.name) || /\stabIndex=\{?["']?0/.test(tag.text) || /\scontentEditable/.test(tag.text) || /\srole=["']?(?:button|link|tab|option|menuitem|checkbox|radio|switch|textbox|combobox)/.test(tag.text);
        if (!focusable || /\stabIndex=\{?\s*-1/.test(tag.text)) continue;
        const cls = classText(tag.text);
        if (OUTLINE_OFF.test(cls) && !FOCUS_REPLACED.test(cls)) out.push({ file, line: lineOf(text, tag.index), detail: `<${tag.name}>` });
      }
    }
    return out;
  },
};

const singleKey = {
  id: "singleKeyShortcut",
  crit: "2.1.4",
  title: "Single-key shortcut on the whole page",
  why: "A one-letter shortcut listening on the whole page fires when speech-input users talk or when a key is hit by mistake, and cannot be turned off.",
  fix: "Require a modifier (Ctrl/⌘/Alt), or listen only while the widget has focus, or give a setting to turn it off.",
  scan(root) {
    const out = [];
    for (const file of sourceFiles(root)) {
      const text = code(readFileSync(join(root, file), "utf8"));
      if (!/(?:window|document)\.addEventListener\(\s*["']key(?:down|up|press)["']/.test(text)) continue;
      const lines = text.split("\n");
      const re = /\.key\s*===?\s*(["'])([^"'\\ ])\1|case\s+(["'])([^"'\\ ])\3\s*:/g;
      let m;
      while ((m = re.exec(text))) {
        const line = lineOf(text, m.index);
        const near = lines.slice(Math.max(0, line - 8), line + 4).join("\n");
        if (/ctrlKey|metaKey|altKey/.test(near)) continue;
        out.push({ file, line, detail: `key "${m[2] ?? m[4]}"` });
      }
    }
    return out;
  },
};

/**
 * WHAT A DOWN HANDLER MAY DO WITHOUT BEING AN ACTION (WCAG 2.5.2's own
 * exceptions): keep focus or stop the event; note something for the release
 * to use (`ref.current = …`); give feedback (a haptic, an animation, a pressed
 * look); pass the event on to a caller's handler of the same name; or start a
 * drag or a hold that the move or the release completes.
 */
const FEEDBACK_CALL = /^(?:(?:\w+\.)?(?:preventDefault|stopPropagation|setPointerCapture|catch)|Haptics\.\w+|with(?:Timing|Sequence|Spring|Delay)|Date\.now|performance\.now|set\w*Press\w*|\w+(?:\.current)?\??\.isFocused|on(?:PressIn|PointerDown|MouseDown|TouchStart))$/;
const GESTURE_NAME = /^(?:begin|start)|drag|turn|rotate|pan\b|grab|swipe|scrub|hold|longpress|doubletap/i;

/** Is this handler (an expression, or the body of a named one) free of actions? */
function harmless(expr, text, depth = 0) {
  const e = expr.trim();
  if (!e) return true;
  // A named handler: read its definition in the file.
  if (/^[\w.]+$/.test(e)) {
    if (GESTURE_NAME.test(e.split(".").pop())) return true;
    const body = bodyOf(text, e);
    return body !== null && depth < 2 && harmless(body, text, depth + 1);
  }
  if (/\.bind\.on\w+\(|\bhold\.on\w+\(/.test(e)) return true; // a hold / double-tap recogniser starting
  const calls = [...e.matchAll(/([\w.?]+)\s*\(/g)].map((m) => m[1].replace(/\?/g, "").replace(/^\.+|\.+$/g, "")).filter((c) => !/^(?:if|return|typeof)$/.test(c));
  return calls.every((c) => FEEDBACK_CALL.test(c) || GESTURE_NAME.test(c.split(".").pop()) || (depth < 2 && /^\w+$/.test(c) && bodyOf(text, c) !== null && harmless(bodyOf(text, c), text, depth + 1)));
}

const downEvent = {
  id: "actionOnPress",
  crit: "2.5.2",
  title: "Action on press, not on release",
  why: "An action that fires as the finger or button goes down cannot be cancelled by sliding away; a slip does something.",
  fix: "Use onClick on the web or onPress in Native (they fire on release). A down handler may keep focus, note something for the release, give feedback, or start a drag or hold that the move or release completes.",
  scan(root) {
    const out = [];
    const files = [...sourceFiles(root), ...nativeFiles(root)];
    for (const file of files) {
      const text = code(readFileSync(join(root, file), "utf8"));
      for (const tag of openingTags(text)) {
        const re = /\son(MouseDown|PointerDown|TouchStart|PressIn)=\{/g;
        let m;
        while ((m = re.exec(tag.text))) {
          const expr = braced(tag.text, m.index + m[0].length - 1) ?? "";
          // A drag: the same element follows the move.
          if (/\son(?:PointerMove|MouseMove|TouchMove)=/.test(tag.text)) continue;
          // Passed on from a prop of the same name (the caller is checked where it sets it).
          if (expr.trim() === `on${m[1]}`) continue;
          // A conditional: judge each arm (`ON_TOUCH_DOWN ? () => choose(i) : undefined`).
          const arms = expr.includes("?") && !expr.includes("=>") ? [expr] : expr.match(/^[^?]*\?\s*([\s\S]*?)\s*:\s*([\s\S]*)$/) && !/^\s*\(?[\w\s,:]*\)?\s*=>/.test(expr) ? expr.match(/^[^?]*\?\s*([\s\S]*?)\s*:\s*([\s\S]*)$/).slice(1) : [expr];
          const fn = (a) => a.trim().replace(/^\(?[\w\s,:<>]*\)?\s*(?::\s*\w+)?\s*=>\s*/, "").replace(/^\{([\s\S]*)\}$/, "$1");
          if (arms.every((a) => a.trim() === "undefined" || a.trim() === "null" || harmless(fn(a), text))) continue;
          if (notABreak("actionOnPress", file, expr)) continue;
          out.push({ file, line: lineOf(text, tag.index + m.index), detail: `on${m[1]}` });
        }
      }
    }
    return out;
  },
};

const TITLE_RE = /export\s+(?:const\s+metadata\b|(?:async\s+)?function\s+generateMetadata\b)|\buseTitle\(/;

const pageTitle = {
  id: "pageWithoutTitle",
  crit: "2.4.2",
  title: "Page without its own title",
  why: "Every page shows just \"Theta\" in the tab and to a screen reader, so nobody can tell pages apart.",
  fix: "Export `metadata` (or `generateMetadata`) with a title from page.tsx or its layout.tsx, or call `useTitle(…)` (lib/hooks/useTitle.ts) in the page's component.",
  scan(root) {
    const out = [];
    const pages = sourceFiles(root).filter((f) => f.startsWith("next-app/app/") && f.endsWith("/page.tsx"));
    const titledSelf = (rel) => existsSync(join(root, rel)) && TITLE_RE.test(readFileSync(join(root, rel), "utf8"));
    /** A file that sets the title, or a component it imports directly does (a layout drawing the page's client). */
    const titled = (rel) =>
      titledSelf(rel) ||
      (existsSync(join(root, rel)) &&
        [...readFileSync(join(root, rel), "utf8").matchAll(/from\s+["']((?:\.{1,2}\/|@\/)[^"']+)["']/g)].some(([, spec]) => {
          const base = spec.startsWith("@/") ? posix.join("next-app", spec.slice(2)) : posix.join(posix.dirname(rel), spec);
          return [".tsx", ".ts", "/index.tsx"].some((ext) => titledSelf(base + ext));
        }));
    for (const page of pages) {
      const text = readFileSync(join(root, page), "utf8");
      if (TITLE_RE.test(text) || /\b(?:redirect|permanentRedirect|notFound)\(/.test(text)) continue;
      // A file in the page's folder, or a layout.tsx above it (not the root one, whose title is "Theta").
      const dir = posix.dirname(page);
      const sameDir = readdirSync(join(root, dir)).filter((n) => /\.tsx?$/.test(n)).some((n) => titled(`${dir}/${n}`));
      let layout = false;
      for (let d = dir; d !== "next-app/app" && d.startsWith("next-app/app"); d = posix.dirname(d)) {
        if (titled(`${d}/layout.tsx`)) layout = true;
      }
      // A component the page imports directly.
      const imported = [...text.matchAll(/from\s+["']((?:\.{1,2}\/|@\/)[^"']+)["']/g)].some(([, spec]) => {
        const base = spec.startsWith("@/") ? posix.join("next-app", spec.slice(2)) : posix.join(dir, spec);
        return [".tsx", ".ts", "/index.tsx"].some((ext) => titled(base + ext));
      });
      if (!(sameDir || layout || imported)) out.push({ file: page, line: 1, detail: "page.tsx" });
    }
    return out;
  },
};

const autoplay = {
  id: "autoplayWithSound",
  crit: "1.4.2",
  title: "Video or sound that starts by itself with sound",
  why: "Sound that starts on its own drowns out a screen reader.",
  fix: "Remove autoPlay, or add `muted` (a call's own live video may autoplay muted; its sound goes through the call's controls).",
  scan(root) {
    const out = [];
    for (const file of sourceFiles(root)) {
      const text = code(readFileSync(join(root, file), "utf8"));
      for (const tag of openingTags(text)) {
        if (/^(?:video|audio)$/.test(tag.name) && /\sautoPlay\b/.test(tag.text) && !/\smuted\b/.test(tag.text)) out.push({ file, line: lineOf(text, tag.index), detail: `<${tag.name} autoPlay>` });
      }
    }
    return out;
  },
};

/** Is the View that holds line `line` (1-based) hidden from screen readers? Looks up to 10 lines up. */
function hiddenParent(lines, line) {
  let depth = 0;
  for (let i = line - 2; i >= Math.max(0, line - 11); i--) {
    depth += (lines[i].match(/<\/View>/g) ?? []).length;
    const opens = (lines[i].match(/<View\b[^>]*?(?<!\/)>|<View\b(?![^>]*>)/g) ?? []).length;
    depth -= opens;
    if (depth < 0) return /accessibilityElementsHidden|importantForAccessibility="no/.test(lines.slice(i, i + 4).join("\n").split(/(?<!=)>/)[0]);
  }
  return false;
}

const fontScaling = {
  id: "nativeFontScalingOff",
  crit: "1.4.4",
  title: "Text that does not grow with the phone's text size",
  why: "allowFontScaling={false} (or a maxFontSizeMultiplier under 2) keeps text small for people who set larger text.",
  fix: "Remove allowFontScaling={false}; let ui/Text scale it, and make the layout wrap instead.",
  scan(root) {
    const out = [];
    for (const file of nativeFiles(root)) {
      const text = code(readFileSync(join(root, file), "utf8"));
      const lines = text.split("\n");
      for (const m of text.matchAll(/allowFontScaling(?:=\{|:\s*)false\}?|maxFontSizeMultiplier(?:=\{|:\s*)(1(?:\.\d+)?|0?\.\d+)\b\}?/g)) {
        const line = lineOf(text, m.index);
        // Hidden from screen readers by the view around it (a file-type mark, a group's
        // initials standing in for its picture): a picture, not text to read.
        if (hiddenParent(lines, line)) continue;
        // An emoji drawn at its picture's size (post/Emoji's fallback for the picture).
        if (/EMOJI_FACE/.test(lines[line - 1])) continue;
        if (notABreak("nativeFontScalingOff", file, lines[line - 1])) continue;
        out.push({ file, line, detail: m[0] });
      }
    }
    return out;
  },
};

const PRESSABLE = /^(?:Pressable|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback)$/;

const pressableRole = {
  id: "nativePressableWithoutRole",
  crit: "4.1.2",
  title: "Native pressable without a role",
  why: "VoiceOver and TalkBack read a bare label, not \"button\", so nobody knows it can be pressed.",
  fix: "Add accessibilityRole (\"button\", \"link\", \"tab\" …) and accessibilityState for a chosen/checked one, or use ui/Button.",
  scan(root) {
    const out = [];
    for (const file of nativeFiles(root)) {
      const text = code(readFileSync(join(root, file), "utf8"));
      for (const tag of openingTags(text)) {
        if (!PRESSABLE.test(tag.name)) continue;
        if (/\s(?:accessibilityRole|role)=|\{\.\.\.\w/.test(tag.text) || /\saccessible=\{false\}/.test(tag.text)) continue;
        // Hidden from screen readers (a backdrop whose ✕ is the way out): no role to announce.
        if (/\saccessibilityElementsHidden\b|\simportantForAccessibility="no/.test(tag.text)) continue;
        out.push({ file, line: lineOf(text, tag.index), detail: `<${tag.name}>` });
      }
    }
    return out;
  },
};

const orientation = {
  id: "orientationLocked",
  crit: "1.3.4",
  title: "Screen locked to one orientation",
  why: "Someone with the phone mounted on its side (a wheelchair mount) cannot use a locked screen.",
  fix: "Remove the lock (app.json `orientation: \"default\"`, no ScreenOrientation.lockAsync, no manifest `orientation`) and make the layout work both ways.",
  scan(root) {
    const out = [];
    // app.json's lock is what a build installs with; an app that lifts it at start
    // (expo-screen-orientation's unlockAsync, mobile/src/shell/orientation.ts) turns.
    const unlocked = nativeFiles(root).some((f) => /\bunlockAsync\(/.test(code(readFileSync(join(root, f), "utf8"))));
    for (const rel of ["mobile/app.json", "next-app/public/manifest.json", "next-app/public/manifest.webmanifest", "next-app/app/manifest.ts"]) {
      if (!existsSync(join(root, rel))) continue;
      const text = readFileSync(join(root, rel), "utf8");
      if (rel === "mobile/app.json" && unlocked) continue;
      for (const m of text.matchAll(/["']?orientation["']?\s*:\s*["'](portrait|landscape)[\w-]*["']/g)) out.push({ file: rel, line: lineOf(text, m.index), detail: m[0] });
    }
    for (const file of [...sourceFiles(root), ...nativeFiles(root)]) {
      const text = code(readFileSync(join(root, file), "utf8"));
      for (const m of text.matchAll(/\block(?:Async|PlatformAsync)\(\s*ScreenOrientation\.OrientationLock\.(?!DEFAULT|ALL)\w+|screen\.orientation\.lock\(/g)) out.push({ file, line: lineOf(text, m.index), detail: m[0] });
    }
    return out;
  },
};

const motion = {
  id: "motionActuation",
  crit: "2.5.4",
  title: "Motion sensors used",
  why: "Shaking or tilting cannot be done by someone whose phone is mounted, and it can fire by accident.",
  fix: "Give the same action a button, and a setting to turn the motion off; then raise the count in scripts/a11y/aa-ratchets.json saying so.",
  scan(root) {
    const out = [];
    for (const file of [...sourceFiles(root), ...nativeFiles(root)]) {
      const text = code(readFileSync(join(root, file), "utf8"));
      for (const m of text.matchAll(/from\s+["']expo-sensors["']|["']device(?:motion|orientation)["']|DeviceMotionEvent|DeviceOrientationEvent/g)) out.push({ file, line: lineOf(text, m.index), detail: m[0] });
    }
    return out;
  },
};

/** Rules with a hard answer: no counting, they hold or they fail. */
const viewportZoom = {
  id: "zoomBlocked",
  crit: "1.4.4",
  hard: true,
  title: "Pinch-zoom blocked",
  why: "A phone browser that cannot zoom leaves people with low vision unable to enlarge text.",
  fix: "Keep `maximumScale` at 2 or more (it is 5) and never set `userScalable: false` in app/layout.tsx's viewport.",
  scan(root) {
    const rel = "next-app/app/layout.tsx";
    const text = readFileSync(join(root, rel), "utf8");
    const out = [];
    for (const m of text.matchAll(/maximumScale:\s*([\d.]+)|userScalable:\s*false|user-scalable=no/g)) {
      if (m[1] !== undefined && Number(m[1]) >= 2) continue;
      out.push({ file: rel, line: lineOf(text, m.index), detail: m[0] });
    }
    return out;
  },
};

const skipLink = {
  id: "skipLink",
  crit: "2.4.1",
  hard: true,
  title: "Skip link missing",
  why: "Without \"Spring til indhold\" a keyboard user tabs through the whole header on every page.",
  fix: "Keep the first link in app/layout.tsx pointing at `#indhold`, and `<main id=\"indhold\" tabIndex={-1}>`.",
  scan(root) {
    const rel = "next-app/app/layout.tsx";
    const text = readFileSync(join(root, rel), "utf8");
    const m = text.match(/<a\s[^>]*href="#([\w-]+)"/);
    if (m && new RegExp(`<main[^>]*id="${m[1]}"[^>]*tabIndex=\\{-1\\}`).test(text)) return [];
    return [{ file: rel, line: 1, detail: "no skip link to <main>" }];
  },
};

const htmlLang = {
  id: "pageLanguage",
  crit: "3.1.1",
  hard: true,
  title: "Page language not set",
  why: "A screen reader reads Danish with an English voice when <html> does not say lang.",
  fix: "Keep `<html lang={…}>` in app/layout.tsx, set from the reader's language.",
  scan(root) {
    const rel = "next-app/app/layout.tsx";
    const text = readFileSync(join(root, rel), "utf8");
    return /<html[^>]*\slang=/.test(text) ? [] : [{ file: rel, line: 1, detail: "<html> without lang" }];
  },
};

export const AA_RULES = [focusVisible, singleKey, downEvent, pageTitle, autoplay, fontScaling, pressableRole, orientation, motion, viewportZoom, skipLink, htmlLang];

/** Every rule's hits, by rule id then file. */
export function scanAA(root) {
  const out = {};
  for (const rule of AA_RULES) {
    const byFile = {};
    for (const h of rule.scan(root)) (byFile[h.file] ??= []).push(h);
    out[rule.id] = byFile;
  }
  return out;
}
