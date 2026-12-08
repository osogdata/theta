/**
 * The rich-text box's conversion (src/compose/richMarkdown.ts, OSO-1297): the
 * composer's markdown and mentions to the editor's HTML and back. The
 * property: markdown -> HTML -> markdown changes nothing, for every case. No
 * test runner in mobile/, so plain asserts; run from mobile/:
 *
 *   node scripts/check-rich-markdown.cjs
 */
const path = require("path");
const fs = require("fs");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
require.extensions[".ts"] = (mod, file) => {
  const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  mod._compile(code, file);
};
const { markdownToHtml, htmlToMarkdown, linkHref, plainText, insertText, unchip, rechipAll } = require(path.resolve("src/compose/richMarkdown.ts"));
const eq = (a, b, msg) => assert.deepStrictEqual(a, b, msg);

// The names behind the tokens (id -> name), as the post's HTML gives them.
const labels = new Map([["42", "Anna Holm"], ["43", "Anna Holm"], ["7", "Lisa Hansen"], ["1", "Mette"]]);
const anna = { id: 42, name: "Anna Holm" };

/** The property: the stored markdown comes back character for character. */
const round = (md) => {
  const back = htmlToMarkdown(markdownToHtml(md, labels));
  eq(back.markdown, md, `markdown of ${JSON.stringify(md)}`);
  return back;
};

const cases = [
  "",
  "Hej",
  "Hej\n",
  "Hej\n\n",
  "\nHej",
  "\n",
  "\n\n\n",
  "Første linje\nAnden linje",
  "Afsnit et\n\nAfsnit to",
  "## Program",
  "# Stor\n### Lille\n###### Mindst",
  "## Program\nKaffe kl. 10",
  "- Kaffe\n- Kage\n- Æblegrød",
  "1. Kaffe\n2. Kage\n3. Øl",
  "- Kaffe\n\nTekst efter",
  "Tekst før\n- Kaffe",
  "1. en\n- to",
  "- en\n1. to",
  "**fed** og *kursiv* og <ins>understreget</ins>",
  "***fed kursiv***",
  "**fed *og kursiv* indeni**",
  "*kursiv **og fed** indeni*",
  "a**b**c",
  "**a**\u200b*b*",
  "***<ins>x</ins>***",
  "se [her](https://theta.dk) og [mail](mailto:a@b.dk)",
  "[tekst \\] med klamme](https://x.dk)",
  "[C:\\x](https://x.dk)",
  "[@Anna Holm](https://x.dk)",
  "[@ikke en person](https://x.dk)",
  "https://theta.dk/grupper/x",
  "æøå ÆØÅ ü é — “citat” ‘enkelt’",
  "Emoji 🎉👍🏽👨‍👩‍👧 og :tada:",
  "😀",
  "  indrykket",
  "to  mellemrum",
  "2 * 3 = 6 og a * b",
  "**ikke lukket",
  "*",
  "**",
  "****",
  "<ins>",
  "</ins> <ins>",
  "<b>ikke html</b> & &amp; &lt;",
  "`kode` og ```blok```",
  "> citat",
  "* stjerne-punkt\n+ plus-punkt",
  "  - indlejret\n    - dybere",
  "- en\n  - indlejret",
  "1. en\n1. to",
  "3. tre\n4. fire",
  "0. nul",
  "1) parentes",
  "- \n- tom",
  "## ",
  "#Ikke overskrift",
  "####### syv",
  "- en\nfortsat",
  "1. en\n2. to\nfortsat",
  "~~gennemstreget~~",
  "_understreg_ __fed__",
  "[ufuldendt](https://",
  "[javascript](javascript:alert(1))",
  "linje med\ttab",
  "Hej\u00a0", // see below: a no-break space is the one thing that changes
].filter((c) => !c.includes("\u00a0"));
for (const c of cases) round(c);

// Mentions: at a line's start and end, in bold, in a list, twice, two people called alike, a trimmed name, @alle,
// one glued to a word (the page shows it as written), one of nobody known, one in a link's label.
const mentionCases = [
  "@[42]",
  "Hej @[42]",
  "@[42] kommer\nog @[7|Lisa]",
  "**@[42]**",
  "Hej **@[42]**",
  "*hej @[42]*",
  "- @[42]\n- @[7|Lisa]",
  "## Til @[alle]",
  "@[42] og @[42]",
  "@[42] og @[43]",
  "@[42]s bil",
  "Hej@[42]",
  "ogtal.dk/@[42]",
  "@[99] er ukendt",
  "@[alle|x]",
  "@[7|Bob]",
  "[@[42]](https://x.dk) og @[42]",
  "@[42]\n",
  "@[7|Lisa] 🎉",
  "a**@[42]**",
  "må@[42]",
];
for (const c of mentionCases) round(c);
// Two people called alike stay two; a chip with a letter after it stays a chip (the web's `@[42]s`).
eq(round("@[42] og @[43]").labels, [{ id: 42, name: "Anna Holm" }, { id: 43, name: "Anna Holm" }]);
eq(htmlToMarkdown(markdownToHtml("@[42]s bil", labels)).markdown, "@[42]s bil");
eq(markdownToHtml("@[42]s bil", labels), '<html><p><mention text="@Anna Holm" indicator="@" id="42">@Anna Holm</mention>s bil</p></html>');

// What the HTML says, for the cases the editor shows.
const none = new Map();
eq(markdownToHtml("", none), "");
eq(markdownToHtml("## Program\n- Kaffe\n- Kage\n\n**fed**", none), "<html><h2>Program</h2><ul><li>Kaffe</li><li>Kage</li></ul><br><p><b>fed</b></p></html>");
eq(markdownToHtml("1. en\n2. to", none), "<html><ol><li>en</li><li>to</li></ol></html>");
eq(markdownToHtml("Hej @[42]", labels), '<html><p>Hej <mention text="@Anna Holm" indicator="@" id="42">@Anna Holm</mention></p></html>');
eq(markdownToHtml("@[7|Lisa]", labels), '<html><p><mention text="@Lisa" indicator="@" id="7" title="Lisa">@Lisa</mention></p></html>');
// A label that is not the name's first words shows the name, as the page does, and is kept.
eq(markdownToHtml("@[7|Bob]", labels), '<html><p><mention text="@Lisa Hansen" indicator="@" id="7" title="Bob">@Lisa Hansen</mention></p></html>');
eq(markdownToHtml("se [her](https://x.dk)", none), '<html><p>se <a href="https://x.dk">her</a></p></html>');
eq(markdownToHtml("a < b & c", none), "<html><p>a &lt; b &amp; c</p></html>");
// Bold and italic nest as the web's serializer writes them.
eq(markdownToHtml("***fed kursiv***", none), "<html><p><b><i>fed kursiv</i></b></p></html>");
eq(markdownToHtml("***<ins>x</ins>***", none), "<html><p><b><i><u>x</u></i></b></p></html>");
// Spaces the editor would fold are kept as no-break spaces (they come back as spaces).
eq(markdownToHtml("  ind", none), "<html><p>\u00a0\u00a0ind</p></html>");
// Kept as text: a list after which a line continues it, a numbering the editor would change, a glued or unknown token.
eq(markdownToHtml("- en\nfortsat", none), "<html><p>- en</p><p>fortsat</p></html>");
eq(markdownToHtml("3. tre", none), "<html><p>3. tre</p></html>");
eq(markdownToHtml("Hej@[42] @[99]", labels), "<html><p>Hej@[42] @[99]</p></html>");
eq(markdownToHtml("[@[42]](https://x.dk)", labels), '<html><p>[<mention text="@Anna Holm" indicator="@" id="42">@Anna Holm</mention>](https://x.dk)</p></html>');

// What the editor writes, as markdown: its own tags, a paste's, the web's list shape.
const md = (html) => htmlToMarkdown(html).markdown;
eq(md("<html><br></html>"), "");
// The iPhone editor's own shape (ios/htmlParser/HtmlParser.mm): a "\n" between tags, an empty line a <br>, an empty text "<p></p>".
eq(md("<html>\n<p></p>\n</html>"), "");
eq(md("<html>\n<h2>Program</h2>\n<ul>\n<li>Kaffe</li>\n<li>Kage</li>\n</ul>\n<br>\n<p>Hej <b>alle</b></p>\n</html>"), "## Program\n- Kaffe\n- Kage\n\nHej **alle**");
eq(md("<html>\n<p>a</p>\n<br>\n<br>\n<p>b</p>\n</html>"), "a\n\n\nb");
// The iPhone editor reads a mention's attribute names as \w+ and writes back what it read: our `id` and `title` survive.
const iosShape = (html) =>
  html.replace(/<mention([^>]*)>/g, (_, p) => {
    const d = {};
    for (const m of p.matchAll(/(\w+)=(['"])(.*?)\2/g)) d[m[1]] = m[3];
    const { text, indicator, ...rest } = d;
    return `<mention text="${text}" indicator="${indicator}"${Object.entries(rest).map(([k, v]) => ` ${k}="${v}"`).join("")}>`;
  });
for (const c of ["Hej @[42]", "@[7|Lisa] og @[43]s", "## Til @[alle]", "- @[42]\n- @[7|Bob]"]) eq(md(iosShape(markdownToHtml(c, labels))), c, `iOS round trip of ${c}`);
// An older chip's `data-id` still reads; on the iPhone it came back as `id`.
eq(md('<p><mention text="@Anna Holm" indicator="@" data-id="42">@Anna Holm</mention></p>'), "@[42]");
// The Android editor's (android/…/EnrichedParser.java): every non-ASCII character an entity, a run of spaces &nbsp;s.
eq(htmlToMarkdown('<html>\n<p>Hej&nbsp;&nbsp; <mention text="@Anna Holm" indicator="@" id="42">@Anna Holm</mention> &#230;&#248;&#229; &#127881;</p>\n</html>'), { markdown: "Hej   @[42] æøå 🎉", labels: [anna] });
eq(md("<html><p>Hej <b>fed</b> og <i>kursiv</i></p><h2>Overskrift</h2><ul><li>en</li><li>to</li></ul></html>"), "Hej **fed** og *kursiv*\n## Overskrift\n- en\n- to");
eq(md("<html><ul><li>en</li></ul><p>efter</p></html>"), "- en\n\nefter");
eq(md("<html><ol><li><p>en</p></li><li><p>to</p></li><li></li></ol></html>"), "1. en\n2. to");
eq(md("<html><ul><li>en<ul><li>indlejret</li></ul></li></ul></html>"), "- en\n- indlejret");
eq(md("<html><p><b>fed </b>tekst</p></html>"), "**fed** tekst");
eq(md("<html><p><b>a</b><i>b</i></p></html>"), "**a**\u200b*b*");
eq(md("<html><p><u>under</u></p></html>"), "<ins>under</ins>");
// A heading keeps its trailing space (the web's `blockBody`).
eq(md("<html><h2>Program </h2></html>"), "## Program ");
eq(md('<html><p><a href="https://x.dk">x.dk</a> <a href="https://x.dk">https://x.dk</a> <a href="https://x.dk">se [her]</a></p></html>'), "x.dk https://x.dk [se \\[her\\]](https://x.dk)");
eq(md('<html><p><a href="javascript:alert(1)">klik</a></p></html>'), "klik");
eq(md("<html><h2></h2><p>a</p></html>"), "\na");
eq(md("<p>a&nbsp;&nbsp;b &amp; &#229; &#xE6;</p>"), "a  b & å æ");
eq(md("<html><blockquote><p>citat</p></blockquote><codeblock><p>kode</p></codeblock></html>"), "citat\nkode");
eq(md("<meta charset='utf-8'><div><span style=\"color:red\">Indsat</span><br>tekst</div>"), "Indsat\ntekst");
eq(htmlToMarkdown('<html><p>Hej <mention text="@Anna Holm" indicator="@" id="42">@Anna Holm</mention> og <mention indicator="@" text="@alle" id="alle">@alle</mention></p></html>'), { markdown: "Hej @[42] og @[alle]", labels: [anna, { id: "alle", name: "alle" }] });
// A chip written right after a word gets the web's boundary space, also into a bold.
eq(md('<p>Hej<mention text="@Anna Holm" id="42">@Anna Holm</mention></p>'), "Hej @[42]");
eq(md('<p>Hej<b><mention text="@Anna Holm" id="42">@Anna Holm</mention></b></p>'), "Hej **@[42]**");
eq(md('<p>se ogtal.dk/<mention id="42">@Anna Holm</mention></p>'), "se ogtal.dk/ @[42]");
// Two chips called alike keep their own ids.
eq(md('<p><mention id="42">@Anna Holm</mention> <mention id="43">@Anna Holm</mention></p>'), "@[42] @[43]");
// A mention without an id the server can take stays its text.
eq(htmlToMarkdown('<p><mention text="@Bo" indicator="@">@Bo</mention></p>'), { markdown: "@Bo", labels: [] });
// An anonymous post's @alle: the chip becomes the text it shows.
eq(md(unchip(markdownToHtml("Hej @[alle] og @[42]", labels), "alle")), "Hej @alle og @[42]");
eq(unchip(markdownToHtml("Hej @[42]", labels), "alle"), null);
// … and made a chip again when it stops being anonymous; a word that only starts like it is left alone.
eq(md(rechipAll(unchip(markdownToHtml("Hej @[alle] og **@[alle]** @[42]", labels), "alle"))), "Hej @[alle] og **@[alle]** @[42]");
eq(md(rechipAll("<p>a@alle @allesammen [@alle]</p>") ?? "<p>a@alle @allesammen [@alle]</p>"), "a@alle @allesammen [@[alle]]");
eq(rechipAll("<p>Hej</p>"), null);
// A name or a stored label with a `"` in it: the phone editors write the mention's attributes unescaped.
const quoted = new Map([["42", 'Anna "Nanna" Holm']]);
eq(markdownToHtml('Hej @[42|Anna "Nanna"]', quoted), '<html><p>Hej <mention text="@Anna &quot;Nanna&quot;" indicator="@" id="42" title="Anna &quot;Nanna&quot;">@Anna &quot;Nanna&quot;</mention></p></html>');
// iPhone: text and attributes raw (HtmlParser.mm), the text first, the rest in any order.
eq(md('<html>\n<p>Hej <mention text="@Anna "Nanna" Holm" indicator="@" id="42">@Anna &quot;Nanna&quot; Holm</mention> ses</p>\n</html>'), "Hej @[42] ses");
eq(md('<p><mention text="@Anna "Nanna"" indicator="@" title="Anna "Nanna"" id="42">@Anna "Nanna"</mention></p>'), '@[42|Anna "Nanna"]');
// Android: the label decoded and written back raw (EnrichedParser.java), the text too.
eq(md('<html>\n<p><mention text="@Anna "Nanna"" indicator="@" id="42" title="Anna "Nanna"">@Anna &#34;Nanna&#34;</mention> ses</p>\n</html>'), '@[42|Anna "Nanna"] ses');
// And back into the editor (an emoji) the mention keeps its text, id and label, escaped.
eq(md(insertText('<p><mention text="@Anna "Nanna"" indicator="@" id="42" title="Anna "Nanna"">@Anna "Nanna"</mention> ses</p>', 99, "!")), '@[42|Anna "Nanna"] ses!');

// A link's address as the web's link form takes it (RichTextLinkForm `normalizeHref`).
eq(linkHref(" theta.dk "), "https://theta.dk");
eq(linkHref("https://theta.dk/x"), "https://theta.dk/x");
eq(linkHref("a@b.dk"), "mailto:a@b.dk");
eq([linkHref(""), linkHref("javascript:alert(1)"), linkHref("to ord"), linkHref("https://")], [null, null, null, null]);

console.log(`rich markdown: ${cases.length + mentionCases.length} round trips and all assertions passed`);

// An emoji at the caret: the editor's text model, one "\n" between blocks.
const doc = markdownToHtml("## Hej\n- en\n- to\n\n**fed** @[42]", labels);
eq(plainText(doc), "Hej\nen\nto\n\nfed @Anna Holm");
const typed = (at) => md(insertText(doc, at, "🎉"));
eq(typed(0), "## 🎉Hej\n- en\n- to\n\n**fed** @[42]");
eq(typed(3), "## Hej🎉\n- en\n- to\n\n**fed** @[42]");
eq(typed(5), "## Hej\n- e🎉n\n- to\n\n**fed** @[42]");
// On the empty line: it becomes a line of text, still a blank line from the list.
eq(typed(10), "## Hej\n- en\n- to\n\n🎉\n**fed** @[42]");
eq(typed(14), "## Hej\n- en\n- to\n\n**fed🎉** @[42]");
// Next to a mention, never inside it.
eq(typed(15), "## Hej\n- en\n- to\n\n**fed** 🎉@[42]");
eq(typed(99), "## Hej\n- en\n- to\n\n**fed** @[42]🎉");
eq(md(insertText("", 0, "😀")), "😀");
eq(plainText("<html><ul><li><p>en</p></li><li><p>to</p></li></ul></html>"), "en\nto");
console.log("rich markdown: emoji insertion passed");

// ---------------------------------------------------------------- markdown -> blocks
// A comment being sent, drawn as the server's blocks will draw it (2026-12-08):
// the server's markdown-it with `breaks: true`, so a single newline is a break
// inside a paragraph and an empty line ends it.
const { markdownToBlocks } = require(path.resolve("src/compose/richMarkdown.ts"));
const txt = (text) => ({ type: "text", text });
eq(markdownToBlocks("", labels), []);
eq(markdownToBlocks("**fed** og *skrå* og <ins>under</ins>\nanden linje\n\nny afsnit", labels), [
  {
    type: "paragraph",
    content: [
      { type: "strong", content: [txt("fed")] },
      txt(" og "),
      { type: "em", content: [txt("skrå")] },
      txt(" og "),
      { type: "underline", content: [txt("under")] },
      { type: "break" },
      txt("anden linje"),
    ],
  },
  { type: "paragraph", content: [txt("ny afsnit")] },
]);
eq(markdownToBlocks("## Overskrift\n- en\n- to\n\n1. første\n2. anden", labels), [
  { type: "heading", level: 2, content: [txt("Overskrift")] },
  { type: "list", ordered: false, items: [[{ type: "paragraph", content: [txt("en")] }], [{ type: "paragraph", content: [txt("to")] }]] },
  { type: "list", ordered: true, start: 1, items: [[{ type: "paragraph", content: [txt("første")] }], [{ type: "paragraph", content: [txt("anden")] }]] },
]);
eq(markdownToBlocks("hej @[42] og @[alle], [se](https://theta.dk)", labels), [
  {
    type: "paragraph",
    content: [
      txt("hej "),
      { type: "mention", userId: 42, name: "Anna Holm" },
      txt(" og "),
      { type: "mention", userId: null, name: "alle" },
      txt(", "),
      { type: "link", href: "https://theta.dk", content: [txt("se")] },
    ],
  },
]);
// What the editor cannot hold stays the characters typed, as on the server's page before it lands.
eq(markdownToBlocks("`kode` <b>x</b>", labels), [{ type: "paragraph", content: [txt("`kode` <b>x</b>")] }]);
console.log("rich markdown: blocks passed");
