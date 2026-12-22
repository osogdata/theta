/**
 * The comment box's mention serialisation (src/comments/mentions.ts) against
 * the web's rules: `@[id]` tokens, the word-start boundary, names that are
 * prefixes of others. No test runner in mobile/, so plain asserts; run from
 * mobile/:
 *
 *   node scripts/check-mentions.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "check-mentions-"));
const js = ts.transpileModule(fs.readFileSync("src/comments/mentions.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
fs.writeFileSync(path.join(out, "mentions.js"), js);
const m = require(path.join(out, "mentions.js"));
// The query across spaces (OSO-2363): the session, and the web's matcher it builds on, beside it.
const compile = (from, to, rewrite = (x) => x) =>
  fs.writeFileSync(path.join(out, to), rewrite(ts.transpileModule(fs.readFileSync(from, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText));
compile("../next-app/lib/peopleMatch.ts", "peopleMatch.js");
compile("src/comments/mentionSession.ts", "mentionSession.js", (x) => x.replace("../../../next-app/lib/peopleMatch", "./peopleMatch"));
const session = require(path.join(out, "mentionSession.js"));
const { mentionQueryAt } = require(path.join(out, "peopleMatch.js"));
const eq = (a, b) => assert.deepStrictEqual(a, b);

const ANNA = { id: 42, name: "Anna Holm" };
const ANN = { id: 7, name: "Anna" };

// Serialising.
eq(m.toMarkdown("Hej @Anna Holm, tak!", [ANNA]), "Hej @[42], tak!");
eq(m.toMarkdown("@Anna Holm", [ANNA]), "@[42]");
eq(m.toMarkdown("@Anna Holmsen er her", [ANNA]), "@Anna Holmsen er her"); // a longer name is not the chip
eq(m.toMarkdown("@Anna Holm og @Anna", [ANN, ANNA]), "@[42] og @[7]"); // longest first
eq(m.toMarkdown("Hej@Anna Holm", [ANNA]), "Hej @[42]"); // glued: the boundary space
eq(m.toMarkdown("må@Anna", [ANN]), "må @[7]"); // \p{L}, not just ASCII
eq(m.toMarkdown("Hej @alle", [{ id: "alle", name: "alle" }]), "Hej @[alle]");
eq(m.toMarkdown("Ingen her @Karen", [ANNA]), "Ingen her @Karen");

// Back into the box.
const labels = m.mentionLabels('<p>Hej <a href="/u/42" class="mention" data-user-id="42">@Anna Holm</a> og <span data-mention-all="true">@alle</span></p>');
eq([...labels], [["42", "Anna Holm"], ["alle", "alle"]]);
eq(m.fromMarkdown("Hej @[42] og @[alle] og @[99]", labels), { text: "Hej @Anna Holm og @alle og @[99]", mentions: [ANNA, { id: "alle", name: "alle" }] });
eq(m.fromMarkdown("Hej@[42]", labels).text, "Hej@[42]"); // literal on the page, literal in the box
// A round trip is byte-identical.
const back = m.fromMarkdown("Tak @[42]!", labels);
eq(m.toMarkdown(back.text, back.mentions), "Tak @[42]!");

// A trimmed mention (OSO-1127): Backspace inside one drops its last word.
const LISA = { id: 9, name: "Lisa Marie Hansen" };
const cut = m.trimMention("Hej @Lisa Marie Hansen!", "Hej @Lisa Marie Hanse!", [LISA]);
eq(cut, { text: "Hej @Lisa Marie!", mentions: [LISA, { id: 9, name: "Lisa Marie", short: true, full: "Lisa Marie Hansen" }], name: "Lisa Marie" });
const cut2 = m.trimMention(cut.text, "Hej @Lisa Mari!", m.keptMentions(cut.text, cut.mentions));
eq(cut2.text, "Hej @Lisa!");
eq(m.toMarkdown(cut2.text, m.keptMentions(cut2.text, cut2.mentions)), "Hej @[9|Lisa]!");
eq(m.trimMention("Hej @Lisa!", "Hej @Lis!", cut2.mentions), null); // one word: it breaks, as before
eq(m.trimMention("Hej @Lisa Hansen!", "Hej Lisa Hansen!", [LISA]), null); // the @ itself
eq(m.trimMention("Hej @Lisa Hansen!", "Hej @Lisa Hansen", [LISA]), null); // outside it
eq(m.trimMention("@alle x", "@all x", [{ id: "alle", name: "alle" }]), null);
// Opened for editing: a trimmed token is its trimmed name; the full one keeps the full name.
const both = m.mentionLabels('<a class="mention" data-user-id="9">@Lisa</a> <a class="mention" data-user-id="9">@Lisa Marie Hansen</a>');
eq(both.get("9"), "Lisa Marie Hansen");
const opened = m.fromMarkdown("@[9|Lisa] og @[9] og @[9|Chefen]", both);
eq(opened.text, "@Lisa og @Lisa Marie Hansen og @Lisa Marie Hansen"); // a label the page ignored goes
eq(m.toMarkdown(opened.text, opened.mentions), "@[9|Lisa] og @[9] og @[9]");

// Two people the box would show under the same name (review of #749): the box
// tells mentions apart by name, so a trim that collides is refused / undone.
const METTE_H = { id: 9, name: "Mette Hansen" };
const METTE_J = { id: 10, name: "Mette Jensen" };
const one = m.trimMention("@Mette Hansen og @Mette Jensen", "@Mette Hanse og @Mette Jensen", [METTE_H, METTE_J]);
eq(one.text, "@Mette og @Mette Jensen");
// A trim that would collide takes the whole mention instead, unannounced (Mette Jensen never reads as Mette Hansen).
eq(m.trimMention(one.text, "@Mette og @Mette Jense", one.mentions), { text: "@Mette og ", mentions: one.mentions });
eq(m.trimMention("@Mette og @Mette Hansen", "@Mette og @Mette Hanse", [{ id: 11, name: "Mette" }, METTE_H]).text, "@Mette og ");
// Trimmed, then a one-word Mette picked: the trimmed one gets her full name back.
const picked = m.pickMention("@Mette og @Me", { start: 10 }, 13, one.mentions.filter((x) => x.id === 9), { id: 11, name: "Mette" });
eq(picked.text, "@Mette Hansen og @Mette ");
eq(picked.caret, picked.text.length);
eq(m.toMarkdown(picked.text, m.keptMentions(picked.text, picked.mentions)), "@[9] og @[11] ");
eq(m.pickMention("Hej @An", { start: 4 }, 7, [], ANNA), { text: "Hej @Anna Holm ", caret: 15, mentions: [ANNA] });
const reopened = m.fromMarkdown("@[9|Mette] og @[10|Mette]", new Map([["9", "Mette Hansen"], ["10", "Mette Jensen"]]));
eq(m.toMarkdown(reopened.text, reopened.mentions), "@[9] og @[10]"); // each keeps their own person
// A label the server would refuse (over 80 characters, or a `]`/`|`) is not made.
eq(m.trimMention(`@${"a".repeat(81)} b`, `@${"a".repeat(81)} `, [{ id: 3, name: `${"a".repeat(81)} b` }]), null);
eq(m.trimMention("@Ann]a B", "@Ann]a ", [{ id: 3, name: "Ann]a B" }]), null);

// The autocomplete.
// Typing, one change at a time: the text and the caret, as the field reports them.
// A keystroke is two changes, in either order by platform: both are typed out.
const typeOut = (text, shown = () => true, caretFirst = false) => {
  let open = null;
  let prev = "";
  const drawn = () => (open ? { query: open.query, any: shown(open.query) } : null);
  for (const ch of text) {
    const next = prev + ch;
    if (caretFirst) {
      open = session.mentionStep(open, prev, next.length, drawn()); // the caret first, past the old text's end
      open = session.mentionStep(open, next, next.length, drawn()); // then the text
    } else {
      open = session.mentionStep(open, next, prev.length, null); // the text first
      open = session.mentionStep(open, next, next.length, drawn()); // then the caret
    }
    prev = next;
  }
  return open && open.query;
};
for (const caretFirst of [false, true]) {
  const typed = (text, shown) => typeOut(text, shown, caretFirst);
  eq(typed("Hej @An"), "An");
  eq(typed("@"), "");
  eq(typed("mail@an"), null);
  eq(typed("@chem niels"), "chem niels"); // past a space while somebody matches
  eq(typed("@chem niels ø"), "chem niels ø"); // three words
  eq(typed("@chem niels ørbæk "), null); // a fourth would start: closed
  eq(typed("@xyz q", (q) => !q.startsWith("xyz")), null); // nobody for "xyz": the space closes it
  eq(typed("Hej @Anna Holm "), "Anna Holm "); // typed, not picked: still open
}
// The caret moved away: a query with a space is not picked up again.
const typed = { start: 0, query: "chem ni", text: "@chem ni", caret: 8, typed: false };
const moved = session.mentionStep(typed, "@chem ni", 3, null);
eq(moved.query, "ch");
eq(session.mentionStep(moved, "@chem ni", 8, null), null); // and back: plain text now
// Typed into the middle of a text, in either order, then a tap elsewhere: the query closes.
const typeInto = (before, after, typedText, caretFirst) => {
  let open = null;
  let mid = before;
  for (const ch of typedText) {
    const next = mid + ch;
    if (caretFirst) {
      open = session.mentionStep(open, mid + after, next.length, open ? { query: open.query, any: true } : null);
      open = session.mentionStep(open, next + after, next.length, open ? { query: open.query, any: true } : null);
    } else {
      open = session.mentionStep(open, next + after, mid.length, null);
      open = session.mentionStep(open, next + after, next.length, open ? { query: open.query, any: true } : null);
    }
    mid = next;
  }
  return open;
};
for (const caretFirst of [false, true]) {
  const open = typeInto("Hej ", " og", "@chem ni", caretFirst);
  eq([caretFirst, open && open.query], [caretFirst, "chem ni"]);
  eq([caretFirst, session.mentionStep(open, open.text, open.text.length, { query: "chem ni", any: true })], [caretFirst, null]); // a tap at the end
  eq([caretFirst, session.mentionStep(open, open.text, 1, { query: "chem ni", any: true })], [caretFirst, null]); // a tap at the start
}
// The caret back one place inside a query, then typing there, in either order: the query follows the field.
const edit = (state, ins, caretFirst) => {
  let { open, t, car } = state;
  const next = t.slice(0, car) + ins + t.slice(car);
  if (caretFirst) {
    open = session.mentionStep(open, t, car + ins.length, open ? { query: open.query, any: true } : null);
    open = session.mentionStep(open, next, car + ins.length, open ? { query: open.query, any: true } : null);
  } else {
    open = session.mentionStep(open, next, car, null);
    open = session.mentionStep(open, next, car + ins.length, open ? { query: open.query, any: true } : null);
  }
  return { open, t: next, car: car + ins.length };
};
for (const caretFirst of [false, true]) {
  let st = { open: null, t: "", car: 0 };
  for (const ch of "Hej @chem") st = edit(st, ch, caretFirst);
  st = { ...st, car: st.car - 1, open: session.mentionStep(st.open, st.t, st.car - 1, null) };
  st = edit(st, "x", caretFirst);
  eq([caretFirst, st.t, st.open && st.open.query], [caretFirst, "Hej @chexm", "chex"]);
  st = edit(st, "y", caretFirst);
  eq([caretFirst, st.open && st.open.query], [caretFirst, "chexy"]);
  eq([caretFirst, session.mentionStep(st.open, st.t, 1, null)], [caretFirst, null]); // a tap at the start
}

// A small fuzz with a fixed seed: one-word edits (type, delete, a caret nudge) in either
// order, and after every keystroke the carried query equals the one the text and caret say.
let seed = 7;
const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
for (const caretFirst of [false, true]) {
  for (let run = 0; run < 400; run++) {
    let open = null;
    let t = "";
    let car = 0;
    const drawn = () => (open ? { query: open.query, any: true } : null);
    for (let k = 0; k < 12; k++) {
      const op = rnd(10);
      if (op < 7 || car === 0) {
        const ch = k === 0 ? "@" : "abc"[rnd(3)];
        const next = t.slice(0, car) + ch + t.slice(car);
        if (caretFirst) {
          open = session.mentionStep(open, t, car + 1, drawn());
          open = session.mentionStep(open, next, car + 1, drawn());
        } else {
          open = session.mentionStep(open, next, car, drawn());
          open = session.mentionStep(open, next, car + 1, drawn());
        }
        t = next;
        car++;
      } else if (op < 8) {
        const next = t.slice(0, car - 1) + t.slice(car);
        if (caretFirst) {
          open = session.mentionStep(open, t, car - 1, drawn());
          open = session.mentionStep(open, next, car - 1, drawn());
        } else {
          open = session.mentionStep(open, next, car, drawn());
          open = session.mentionStep(open, next, car - 1, drawn());
        }
        t = next;
        car--;
      } else {
        const nudged = Math.max(0, Math.min(t.length, car + (rnd(2) ? 1 : -1)));
        if (nudged !== car) open = session.mentionStep(open, t, (car = nudged), drawn());
        continue; // a nudge may be the first half of a keystroke: judged after the next one
      }
      const want = mentionQueryAt(t, car, null);
      eq([caretFirst, run, t, car, open && open.query], [caretFirst, run, t, car, want && want.query]);
    }
  }
}

// Caret first, then a second caret move with no text: that was the caret moving away.
const ahead = session.mentionStep(typed, "@chem ni", 7, null);
eq(ahead.query, "chem ni");
eq(session.mentionStep(ahead, "@chem ni", 6, null), null);
eq(session.mentionStep(null, "Hej @Anna Holm ", 15, null), null); // after a pick
eq(m.insertMention("Hej @An tak", { start: 4 }, 7, "Anna Holm"), { text: "Hej @Anna Holm  tak", caret: 15 });
eq(m.keptMentions("Hej @Anna Hol", [ANNA]), []);

// @alle in the suggestions (the web's ranking).
eq(m.mentionAllRank("alle", true, 0), "first");
eq(m.mentionAllRank("Al", true, 2), "last");
eq(m.mentionAllRank("al", true, 0), null); // the only row would be the default
eq(m.mentionAllRank("", true, 3), null);
eq(m.mentionAllRank("anna", true, 1), null);
eq(m.mentionAllRank("alle", false, 3), null); // not a moderator, or anonymous

console.log("mentions: all assertions passed");
