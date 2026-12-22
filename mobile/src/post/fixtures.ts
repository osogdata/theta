import type { components, EntityId } from "@theta/api-client";

import { placeInThread } from "../../../next-app/lib/thread";
import { STORE_SHOTS, THETA_URL } from "../config";
import type { ApiRequest, ApiResponse } from "../dm/transport";
import type { GroupOverride, NotificationPreferences, ThetaEvent } from "../group/api";
import { plainText } from "./plainText";
import type { Attachment, Block, CardPost, Comment, Group, GroupRule, GroupSummary, Inline, LinkPreview, Poll, ReactionSummary, UserSummary } from "./types";

type CreatePostInput = components["schemas"]["CreatePostInput"];
type UpdatePostInput = components["schemas"]["UpdatePostInput"];

/**
 * The post card's side of fixture mode (`EXPO_PUBLIC_DM_FIXTURES=1`, `pnpm
 * web`): posts that cover every content type and state the card draws, and
 * answers for the reads the feed, post, group and event screens make and the
 * writes the card makes. src/dm/fixtures.ts hands every request it does not
 * know to `handlePostRequest`.
 *
 * The reader is "Jakob" (id 1, the DM fixtures' ME): an ADMIN of
 * Fælleshaven (so hide/unhide/delete show there) and a plain member
 * of Cykelværkstedet.
 */

const eid = <E extends string>(n: number) => n as EntityId<E>;

const av = (seed: string) => {
  // No photos of real people in the store screenshots: the app's own initials (STORE_SHOTS).
  const u = STORE_SHOTS ? "" : `https://i.pravatar.cc/128?u=${seed}`;
  return { small: u, medium: u, large: u };
};
const user = (id: number, name: string, isBot = false): UserSummary => ({ id: eid<"user">(id), name, avatar: av(name), isBot, nameVerified: false });
const ME = user(1, "Jakob Ørum");
const ANNA = user(2, "Anna Holm");
const JONAS = user(3, "Jonas Friis");
const MAJA = user(4, "Maja Lund");
const PETER = user(5, "Peter Vang");
const KAREN = user(6, "Karen Dahl");
const BOT = user(90, "Havebotten", true);

const HAVE: GroupSummary = { id: eid<"group">(71), slug: "faelleshaven", name: "Fælleshaven" };
const CYKEL: GroupSummary = { id: eid<"group">(72), slug: "cykelvaerkstedet", name: "Cykelværkstedet" };
const NABO: GroupSummary = { id: eid<"group">(70), slug: "groenne-gaardlaug", name: "Grønne Gårdlaug" };
const EVENT_ID = 501;

const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

// --- body blocks -------------------------------------------------------------
const txt = (text: string): Inline => ({ type: "text", text });
const p = (...content: (Inline | string)[]): Block => ({ type: "paragraph", content: content.map((c) => (typeof c === "string" ? txt(c) : c)) });
const strong = (s: string): Inline => ({ type: "strong", content: [txt(s)] });
const em = (s: string): Inline => ({ type: "em", content: [txt(s)] });
const link = (href: string, s = href): Inline => ({ type: "link", href, content: [txt(s)] });
const mention = (u: UserSummary | null, name = u?.name ?? "alle"): Inline => ({ type: "mention", userId: u?.id ?? null, name });
const TOMAT = "https://em-content.zobj.net/source/apple/391/tomato_1f345.png";

// --- attachments ---------------------------------------------------------------
let attachmentSeq = 7000;
function attachment(kind: Attachment["kind"], extra: Partial<Attachment>): Attachment {
  const id = attachmentSeq++;
  return {
    id: eid<"attachment">(id),
    uploadId: eid<"upload">(id),
    kind,
    position: 0,
    status: "ready",
    url: null,
    renditions: null,
    posterUrl: null,
    hlsUrl: null,
    durationSeconds: null,
    waveform: null,
    unplayable: false,
    filename: "fil",
    contentType: null,
    filesize: 0,
    width: null,
    height: null,
    altText: null,
    ...extra,
  };
}
/**
 * Fælleshaven's pictures are plants and a garden's harvest (they end up in the
 * store screenshots): fixed Picsum photos, which are Unsplash's, by id. Any
 * other seed stays a random Picsum picture.
 */
const PLANTS: Record<string, number> = {
  "cover-faelleshaven": 701, // a meadow of blue flowers
  "have-1": 627, // green beans in a wooden box
  "to-a": 696, // tulips
  "to-b": 159, // a leaf with a drop
  "tre-a": 530, // plants under glass
  "tre-b": 785, // seedlings in cupped hands
  "tre-c": 400, // a green shoot
  "seks-a": 1080, // strawberries
  "seks-b": 429, // raspberries in a cup
  "seks-c": 674, // grapes in hands
  "seks-d": 292, // vegetables and herbs
  "seks-e": 102, // raspberries on a plank
  "seks-f": 152, // petunias
  "blok-billede": 976, // tulips in low sun
  "theta-video": 360, // flowers
  hjoerne: 492, // dandelions
};
const pic = (seed: string, w: number, h: number) =>
  seed in PLANTS ? `https://picsum.photos/id/${PLANTS[seed]}/${w}/${h}` : `https://picsum.photos/seed/${seed}/${w}/${h}`;
const image = (seed: string, w = 1200, h = 900) =>
  attachment("image", {
    url: pic(seed, w, h),
    renditions: { thumb: pic(seed, 200, 150), grid: pic(seed, 600, 450), display: pic(seed, 1600, 1200) },
    filename: `${seed}.jpg`,
    contentType: "image/jpeg",
    width: w,
    height: h,
  });
const video = (status: Attachment["status"]) =>
  attachment("video", {
    status,
    url: null,
    posterUrl: status === "ready" ? pic("theta-video", 960, 540) : null,
    hlsUrl: status === "ready" ? "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8" : null,
    durationSeconds: status === "ready" ? 596 : null,
    filename: "plantedag.mov",
    contentType: "video/quicktime",
    width: status === "ready" ? 1920 : null,
    height: status === "ready" ? 1080 : null,
  });

// --- reactions -----------------------------------------------------------------
const reactions = (...rows: [string, number, boolean?, string?][]): ReactionSummary => ({
  counts: rows.map(([emoji, count, mine = false, url]) => ({ emoji, count, mine, url: url ?? null })),
  mine: rows.find(([, , mine]) => mine)?.[0] ?? null,
});
const NONE: ReactionSummary = { counts: [], mine: null };

// --- capabilities ----------------------------------------------------------------
const member = { edit: false, delete: false, hide: false, unhide: false, react: true, comment: true, flag: true, reportIllegal: true, pin: false, unpin: false, makePublic: false, makePrivate: false, addToDocuments: false, shareInChat: false, removalNotifiesAuthor: false, bookmark: true };
const own = { edit: true, delete: true, hide: false, unhide: false, react: true, comment: true, flag: false, reportIllegal: false, pin: false, unpin: false, makePublic: false, makePrivate: false, addToDocuments: false, shareInChat: false, removalNotifiesAuthor: false, bookmark: true };
// The admin of Fælleshaven (see `memberships`): moderation plus the pin.
const moderator = { edit: false, delete: true, hide: true, unhide: false, react: true, comment: true, flag: false, reportIllegal: false, pin: true, unpin: false, makePublic: false, makePrivate: false, addToDocuments: true, shareInChat: false, removalNotifiesAuthor: true, bookmark: true };
const canIn = (group: GroupSummary, author: UserSummary | null) => (author?.id === ME.id ? own : group.id === HAVE.id ? moderator : member);

// --- posts ---------------------------------------------------------------------
type FixturePost = CardPost & { comments: Comment[] };
const posts = new Map<number, FixturePost>();
const threads = new Map<number, Comment[]>();
let postSeq = 3000;
/** Posts that exist to test an edge case: left out of the store screenshots (STORE_SHOTS). */
const testCases = new Set<FixturePost>();
const testCase = (x: FixturePost) => (testCases.add(x), x);

function post(group: GroupSummary, author: UserSummary | null, minAgo: number, blocks: Block[] | null, extra: Partial<FixturePost> & { excerpt?: string } = {}): FixturePost {
  const id = postSeq++;
  const plain = plainText(blocks).replace(/\s+/g, " ").trim();
  const row: FixturePost = {
    id: eid<"post">(id),
    group,
    author,
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    title: null,
    bodyHtml: "",
    excerpt: plain.slice(0, 300),
    dismissedLinkPreviewUrl: null,
    attachments: [],
    polls: [],
    createdAt: ago(minAgo),
    publishedAt: ago(minAgo),
    bumpedAt: ago(minAgo),
    editedAt: null,
    replyCount: 0,
    topLevelCommentCount: 0,
    reactions: NONE,
    comments: [],
    isPinned: false,
    isPublic: false,
    isBookmarked: false,
    viewerLastSeenAt: ago(minAgo - 1),
    unreadCommentCount: 0,
    broadcast: null,
    isHidden: false,
    can: canIn(group, author),
    permalink: `/grupper/${group.slug}/opslag/${id}`,
    bodyFormat: 1,
    bodyBlocks: blocks,
    ...extra,
  };
  posts.set(id, row);
  return row;
}

let commentSeq = 5000;
function comment(of: FixturePost, author: UserSummary | null, minAgo: number, text: (Inline | string)[], extra: Partial<Comment> = {}): Comment {
  const thread = threads.get(of.id) ?? [];
  const c: Comment = {
    id: eid<"post">(commentSeq++),
    parentId: null,
    author,
    authorAffiliation: null,
    isAnonymous: false,
    anonymousAuthorRef: null,
    bodyHtml: text.map((x) => (typeof x === "string" ? x : "")).join(""),
    bodyFormat: 1,
    bodyBlocks: [p(...text)],
    dismissedLinkPreviewUrl: null,
    attachments: [],
    createdAt: ago(minAgo),
    publishedAt: ago(minAgo),
    editedAt: null,
    reactions: NONE,
    replyCount: 0,
    isHidden: false,
    isBookmarked: false,
    can: { edit: author?.id === ME.id, delete: author?.id === ME.id, hide: false, unhide: false, react: true, reply: true, flag: author?.id !== ME.id, reportIllegal: author?.id !== ME.id, addToDocuments: of.group.id === HAVE.id, removalNotifiesAuthor: false, bookmark: true },
    depth: extra.parentId ? 1 : 0,
    state: "comment",
    ...extra,
  };
  thread.push(c);
  threads.set(of.id, thread);
  const parent = c.parentId ? thread.find((x) => x.id === c.parentId) : undefined;
  if (parent) parent.replyCount += 1;
  // The card embeds the oldest rows, as the feed's preview selection does since OSO-646.
  of.comments = thread.filter((x) => x.state === "comment").slice(0, 10);
  of.replyCount = thread.length;
  of.topLevelCommentCount = thread.filter((x) => x.parentId == null).length;
  return c;
}

const poll = (id: number, extra: Partial<Poll>): Poll => ({
  id: eid<"poll">(id),
  name: "Hvornår skal vi holde plantedag?",
  type: "regular",
  status: "open",
  closeAt: ago(-60 * 24 * 3),
  results: "always",
  chartType: "bar",
  votersVisible: true,
  min: null,
  max: null,
  voterCount: 7,
  options: [
    { digest: "lor", html: "Lørdag formiddag", voteCount: 4, voters: [ANNA, JONAS, MAJA, PETER] },
    { digest: "son", html: "Søndag formiddag", voteCount: 2, voters: [KAREN, ANNA] },
    { digest: "hverdag", html: "En hverdagsaften", voteCount: 1, voters: [JONAS] },
  ],
  myVotes: [],
  can: { vote: true },
  ...extra,
});

// 1 — plain text, reactions incl. a custom emoji, a thread with UNREAD comments.
const welcome = post(HAVE, ANNA, 240, [p("Tak til alle, der kom forbi i går! 🌱 Bedene er klar, og ", mention(JONAS), " har lovet at vande i weekenden.")], {
  reactions: reactions(["👍", 6], ["❤️", 3, true], ["tomat", 2, false, TOMAT]),
  viewerLastSeenAt: ago(120),
  unreadCommentCount: 3,
});
comment(welcome, MAJA, 200, ["Det var en skøn dag. Tak for kaffen!"], { reactions: reactions(["❤️", 2]) });
comment(welcome, JONAS, 90, ["Jeg vander lørdag og søndag morgen 💧"]);
// Long enough to fold behind "Vis mere" (OSO-955), with a reply under it (the thread line, OSO-954).
comment(welcome, KAREN, 30, ["Må jeg tage et par af de ekstra tomatplanter med hjem? Jeg har plads i vindueskarmen og et lille drivhus på altanen, som står næsten tomt efter sommeren. Jeg lover at passe godt på dem og tage frø med tilbage til næste år, så vi kan så dem i fællesbedet. Hvis der er nogen, der hellere vil have dem, så sig endelig til – jeg vil ikke snyde nogen. Og hvis I mangler en hånd til oprydningen i næste uge, kan jeg godt komme forbi tirsdag eller torsdag eftermiddag."]);
comment(welcome, ANNA, 10, ["Ja, tag bare! De står ved skuret."], { parentId: eid<"post">(commentSeq - 1), depth: 1 });

// 2 — the whole block vocabulary, long enough to fold, with a title.
testCase(post(CYKEL, PETER, 60 * 5, [
  { type: "heading", level: 2, content: [txt("Sådan skifter du en slange")] },
  p("Det er ", strong("nemmere end man tror"), ", og du sparer turen til cykelhandleren. Du skal bruge ", em("dækjern"), ", en ny slange og en pumpe. ", { type: "strike", content: [txt("Lim")] }, " Lappegrej er ikke nødvendigt."),
  { type: "list", ordered: true, items: [[p("Tag hjulet af.")], [p("Lirk dækket af med dækjernene."), { type: "list", ordered: false, items: [[p("Start overfor ventilen")], [p("Brug ", { type: "code", text: "to" }, " jern, ikke tre")]] }], [p("Læg den nye slange i og pump let op.")]] },
  { type: "blockquote", blocks: [p("Tjek altid dækket indvendigt for glasskår, ellers punkterer du igen med det samme.")] },
  { type: "code", lang: null, text: "Dæktryk: 4,5–6 bar (racer)\n         2,5–4 bar (by)" },
  { type: "rule" },
  p("Mere i vores guide: ", link("https://app.theta.dk/grupper/cykelvaerkstedet", "Cykelværkstedet"), ". Spørgsmål? Skriv til ", mention(PETER), " eller kom forbi torsdag.", { type: "break" }, "Vi ses ", { type: "emoji", shortcode: "tomat", url: TOMAT }),
  p("Et par ekstra tips, fordi det er det, folk oftest spørger om: pump aldrig slangen helt op, før dækket sidder rigtigt i fælgen hele vejen rundt. Kig langs kanten på begge sider – hvis slangen stikker ud et sted, så luk luften ud og skub den på plads. Og husk, at ventilen skal stå lige; står den skævt, har slangen flyttet sig i dækket, og så slides den op ved ventilen. Det tager fem minutter ekstra at gøre ordentligt, og det sparer dig for en ny punktering på vej hjem."),
  { type: "futureBlock", content: [txt("(en ukendt bloktype — kun teksten vises)")] } as unknown as Block,
], { title: "Værkstedets guide: punktering", editedAt: ago(60 * 4), reactions: reactions(["👍", 12], ["😮", 1], ["⚫", 1]) }));

// 3 — one picture and an external link preview.
const article = post(HAVE, KAREN, 60 * 8, [p("Artiklen om de nye cykelstier langs haven: ", link("https://www.dr.dk/nyheder/indland/cykelstier"))], {
  attachments: [image("have-1", 1200, 1500)],
  reactions: reactions(["😂", 2], ["👍", 1]),
  // Read since its last comment: the card folds (post 1 is the unread one).
  viewerLastSeenAt: ago(30),
});
// A thread with every comment state: anonymous, a picture, hidden, deleted, and mine —
// long enough to fold: "Vis svar (3)" under the picture, "⊕ 6 kommentarer" after the first 3.
comment(article, null, 60 * 7, ["Endelig! Det har vi ventet på."], { isAnonymous: true });
const corner = comment(article, PETER, 60 * 6, ["Sådan ser hjørnet ud nu:"], { attachments: [image("hjoerne", 1200, 900)], reactions: reactions(["😮", 3]) });
for (const [who, min, text] of [[MAJA, 60 * 5.5, "Hvor er det blevet flot!"], [ANNA, 60 * 5.2, "Er der også kommet lys?"], [PETER, 60 * 5.1, "Ikke endnu, det kommer til foråret."]] as const) {
  comment(article, who, min, [text], { parentId: corner.id });
}
comment(article, JONAS, 60 * 5, ["Køb billige cykellygter her!!"], { isHidden: true, can: { edit: false, delete: true, hide: false, unhide: true, react: true, reply: true, flag: false, reportIllegal: false, addToDocuments: false, removalNotifiesAuthor: false, bookmark: false } });
comment(article, null, 60 * 4, [], { state: "removed", attachments: [], can: { edit: false, delete: false, hide: false, unhide: false, react: false, reply: false, flag: false, reportIllegal: false, addToDocuments: false, removalNotifiesAuthor: false, bookmark: false } });
comment(article, ME, 60 * 3, ["Jeg tager det op på næste møde ", mention(KAREN)], { editedAt: ago(60 * 2) });
comment(article, MAJA, 60 * 2, ["Godt. Jeg kan tage billeder med af de farlige steder."]);
comment(article, ANNA, 60, ["Tak, begge to 🙏"]);
// A comment's link gets the post's card under it, a YouTube link a player (OSO-898) — both older than
// the post's `viewerLastSeenAt`, so the card still folds as read.
comment(article, PETER, 45, ["Læs resten her: ", link("https://www.dr.dk/nyheder/indland/cykelstier")]);
comment(article, MAJA, 40, ["Og her er indslaget: ", link("https://youtu.be/ScMzIvxBSi4")]);

// 4–7 — the grid: 2, 3, 4 and 6 pictures.
post(HAVE, MAJA, 60 * 10, [p("To fra i morges")], { attachments: [image("to-a"), image("to-b", 900, 1200)] });
post(HAVE, JONAS, 60 * 12, [p("Drivhuset er samlet!")], { attachments: [image("tre-a", 900, 1400), image("tre-b"), image("tre-c")] });
post(CYKEL, PETER, 60 * 14, [p("Værkstedet efter oprydningen")], { attachments: ["fire-a", "fire-b", "fire-c", "fire-d"].map((s) => image(s)) });
post(HAVE, ANNA, 60 * 16, [p("Høstfesten i billeder 🍎")], { attachments: ["seks-a", "seks-b", "seks-c", "seks-d", "seks-e", "seks-f"].map((s) => image(s)), reactions: reactions(["❤️", 9]) });

// 8 — a video (Bunny's public test stream).
post(HAVE, JONAS, 60 * 18, [p("Timelapse af plantedagen 🎥")], { attachments: [video("ready")] });
// 8b — pictures and a video share the grid (OSO-920).
const mixed = testCase(post(HAVE, MAJA, 60 * 19, [p("Plantedagen i billeder og video")], { attachments: [image("tre-a", 900, 1400), video("ready"), image("tre-b")] }));
// A comment's pictures and videos share the grid too — an empty box before OSO-1006.
comment(mixed, ANNA, 60 * 18, ["Jeg tog også et par stykker!"], { attachments: [image("seks-a"), video("ready"), image("seks-b", 900, 1200), video("ready")] });

// 9 — YouTube: every YouTube link a player (facade, then the nocookie embed);
// the preview card goes to the first OTHER link.
post(CYKEL, KAREN, 60 * 20, [
  p("God video om centrering af hjul: ", link("https://www.youtube.com/watch?v=aqz-KE-bpKQ")),
  p("Og del to: ", link("https://youtu.be/ScMzIvxBSi4"), " — baggrund her: ", link("https://www.dr.dk/nyheder/indland/cykelstier")),
]);

// 9b — a body with no text at all: a picture and a rule (it must still draw).
post(HAVE, ANNA, 60 * 21, [
  { type: "image", src: pic("blok-billede", 1200, 800), alt: "Bedene i solnedgang" },
  { type: "rule" },
]);

// 10 — audio and a file.
post(HAVE, MAJA, 60 * 22, [p("Referat fra mødet og lydoptagelsen")], {
  attachments: [
    attachment("audio", { url: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3", filename: "moede-oktober.mp3", contentType: "audio/mpeg", filesize: 3_400_000 }),
    attachment("file", { url: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf", filename: "Referat oktober.pdf", contentType: "application/pdf", filesize: 13_264 }),
  ],
});

// 11 — polls: single choice not yet voted; multiple choice already voted.
post(HAVE, ANNA, 60 * 24, [p("Stem om datoen 👇")], { polls: [poll(801, {})] });
post(CYKEL, PETER, 60 * 26, [p("Hvilke kurser vil I have?")], {
  polls: [
    poll(802, {
      name: "Vælg op til to",
      type: "multiple",
      max: 2,
      votersVisible: false,
      myVotes: ["bremser"],
      voterCount: 5,
      options: [
        { digest: "bremser", html: "Bremser", voteCount: 3, voters: [] },
        { digest: "gear", html: "Gear", voteCount: 4, voters: [] },
        { digest: "lys", html: "Lys og el", voteCount: 1, voters: [] },
      ],
    }),
  ],
});

// 12–13 — held back for a video: encoding, and failed.
testCase(post(HAVE, ME, 5, [p("Video fra i dag kommer her")], { publishedAt: null, attachments: [video("processing")] }));
testCase(post(CYKEL, ME, 60 * 30, null, { publishedAt: null, excerpt: "", attachments: [video("failed")] }));

// 14 — hidden, as its moderator sees it.
testCase(post(HAVE, PETER, 60 * 32, [p("Sælger billige cykler, skriv privat")], { isHidden: true, can: { ...moderator, hide: false, unhide: true, bookmark: false } }));

// 15–17 — the three anonymous cases.
const compost = post(HAVE, null, 60 * 34, [p("Er der andre, der synes, at kompostbunken lugter lidt meget?")], { isAnonymous: true, can: moderator });
post(CYKEL, ME, 60 * 36, [p("Jeg har selv aldrig lært at skifte kæde…")], { isAnonymous: true, can: own });
post(HAVE, MAJA, 60 * 38, [p("Kan vi tale om vandregningen på næste møde?")], { isAnonymous: true, can: moderator });

// 18 — a bot, with an affiliation chip; 19 — a broadcast from the parent group.
testCase(post(HAVE, BOT, 60 * 40, [p("Vejrudsigten for weekenden: sol lørdag, regn søndag. God dag til at så gulerødder.")], { authorAffiliation: NABO }));
testCase(post(HAVE, KAREN, 60 * 42, [p("Fælles indkøb af frø – frist fredag.")], { broadcast: { id: eid<"broadcast">(1), parent: NABO }, authorAffiliation: NABO }));

// 20 — pinned (the group page labels it); 21 — a dismissed preview; 22 — no blocks yet (excerpt).
post(HAVE, ME, 60 * 60 * 24 * 3, [p("Velkommen til gruppen! Læs reglerne før du slår op.")], { isPinned: true, title: "Velkommen", can: { ...own, unpin: true } });
testCase(post(CYKEL, JONAS, 60 * 44, [p("Uden kort, tak: ", link("https://www.dr.dk/nyheder/indland/cykelstier"))], { dismissedLinkPreviewUrl: "https://www.dr.dk/nyheder/indland/cykelstier" }));
// 23 — OSO-931: my post made public in a private group (badge, Gør privat igen); 24 — one that could be.
testCase(post(CYKEL, ME, 60 * 48, [p("Loppemarked på lørdag — alle er velkomne!")], { isPublic: true, can: { ...own, makePrivate: true } }));
testCase(post(CYKEL, ME, 60 * 50, [p("Hvem har en ekstra cykelpumpe?")], { can: { ...own, makePublic: true } }));
testCase(post(CYKEL, MAJA, 60 * 46, null, { excerpt: "Et opslag fra før blokkene: kun uddraget vises, indtil OSO-777's backfill har været forbi.", bodyHtml: "<p>Et opslag fra før blokkene: kun uddraget vises, indtil OSO-777's backfill har været forbi.</p>" }));

// The event's discussion.
// A group event's posts carry `discussionEvent` too, with `groupless: false` (only `true` changes anything).
// Both authors are in HAVE, so `moderator`; never saveable in an event's discussion.
const inEvent = { permalink: `/begivenheder/${EVENT_ID}`, discussionEvent: { id: eid<"event">(EVENT_ID), groupless: false }, can: { ...moderator, bookmark: false } };
const eventPosts = [
  post(HAVE, ANNA, 60 * 3, [p("Jeg tager kage med til arbejdsdagen 🍰")], { ...inEvent, reactions: reactions(["👍", 2]) }),
  post(HAVE, PETER, 60 * 2, [p("Hvem har en trillebør, vi kan låne?")], inEvent),
];
// An event's discussion is the event's, never a feed's: 501's here, and the groupless one's (OSO-1643) further down.
const inFeed = (x: FixturePost) => !x.permalink.startsWith("/begivenheder/") && !x.thetaNews && !(STORE_SHOTS && testCases.has(x));

// Emphasis in every weight it can sit in — the faces differ per platform
// (interFace, src/ui/Text.tsx), so 07-feed screenshots this card. Made last so
// no earlier post's id moves; dated just after the welcome post, so it is on
// the feed's first screens.
testCase(post(CYKEL, JONAS, 245, [
  p("Kursivprøve: brødtekst med ", em("kursiv"), ", ", strong("fed"), " og ", { type: "em", content: [strong("fed kursiv")] }, "."),
  { type: "heading", level: 3, content: [txt("Overskrift med "), em("kursiv"), txt(" indeni")] },
  p("En omtale i kursiv: ", { type: "em", content: [txt("hej "), mention(ANNA)] }),
]));

// A link to a post gets the post's own card (OSO-760/929) — with its author and
// picture, and in the comment an anonymous one. Made last so no id moves.
const shareUrl = (x: FixturePost) => `https://app.theta.dk${x.permalink}`;
const sharing = testCase(post(CYKEL, ANNA, 60 * 9, [p("Har I set det her fra Fælleshaven? ", link(shareUrl(article)))]));
comment(sharing, JONAS, 60 * 8.5, ["Og den her: ", link(shareUrl(compost))]);

// OSO-1192: a post Anna wrote through a connected app, with the app's card
// (two columns of facts, a badge, three buttons with confirms, a link), and a
// comment written through it. A test case: no app's card in the store
// screenshots. "Godkend" answers with a new card; "Afvis" is refused (409),
// "Spørg" gets no answer (502), so the card's three outcomes can be pressed.
// Made last so no id moves; dated just after the welcome post, on the first screens.
const VORES_DN = { name: "Vores DN", logoUrl: null };
const booking = testCase(post(HAVE, ANNA, 236, [p("Jeg har søgt om at låne festsalen til høstfesten. Godkend gerne, hvis det passer.")], {
  viaApp: { ...VORES_DN, postedAsApp: false },
  appCard: {
    externalId: "booking-118",
    title: "Lån af festsalen",
    subtitle: "Høstfest for Fælleshaven",
    badge: { text: "Afventer", tone: "warning" },
    fields: [
      { label: "Dato", value: "Lørdag 14. november" },
      { label: "Tid", value: "17.00 til 23.00" },
      { label: "Antal", value: "40 personer" },
      { label: "Ansvarlig", value: "Anna Holm" },
    ],
    body: "Nøglen hentes hos viceværten fredag.\nHusk at rydde op inden kl. 12 søndag.",
    actions: [
      { id: "godkend", label: "Godkend", style: "primary", confirm: null },
      { id: "afvis", label: "Afvis", style: "danger", confirm: "Afvis lånet af festsalen?" },
      { id: "spoerg", label: "Spørg", style: "secondary", confirm: null },
    ],
    link: { label: "Åbn i Vores DN", url: "https://example.org/vores-dn/booking/118" },
    app: VORES_DN,
    updatedAt: ago(236),
  },
}));
comment(booking, KAREN, 200, ["Det ser fint ud fra min side."], { viaApp: { ...VORES_DN, postedAsApp: false } });
// …and the app writing AS ITSELF, a post and a comment by its bot account: drawn
// as the app (its logo and name, no profile, no AI badge), as on the web.
const VORES_DN_BOT = user(91, "Vores DN", true);
const AS_APP = { viaApp: { ...VORES_DN, postedAsApp: true } };
testCase(post(HAVE, VORES_DN_BOT, 234, [p("Festsalen er ledig lørdag 14. november. Book den i Vores DN.")], AS_APP));
comment(booking, VORES_DN_BOT, 190, ["Anna får besked, når lånet er behandlet."], AS_APP);

// --- groups ----------------------------------------------------------------------
// The group page's cases: Fælleshaven (Jakob is its ADMIN: Invitér, Administrer,
// the requests badge), Cykelværkstedet (private, a plain member), Grønne
// Gårdlaug (public, not a member: Bliv medlem) and Lastcykellauget
// (private, not a member, with application questions: header + Om only).
const LAST: GroupSummary = { id: eid<"group">(73), slug: "lastcykellauget", name: "Lastcykellauget" };
const GROUPS = [HAVE, CYKEL, NABO, LAST];
export const findGroup = (raw: string) => {
  const ref = decodeURIComponent(raw);
  return GROUPS.find((g) => g.slug === ref || String(g.id) === ref);
};
type Role = "member" | "moderator" | "admin";
const memberships = new Map<number, { status: "active" | "pending"; role: Role; isFavourite: boolean } | null>([
  [HAVE.id, { status: "active", role: "admin", isFavourite: true }],
  [CYKEL.id, { status: "active", role: "member", isFavourite: false }],
]);
const PRIVATE = new Set<number>([CYKEL.id, LAST.id]);
const ABOUT: Record<number, string> = {
  [HAVE.id]: "Vi dyrker grøntsager sammen på hjørnet af Jagtvej.",
  [CYKEL.id]: "Gør-det-selv cykelreparation hver torsdag.",
  [NABO.id]: "Paraplyen for de grønne nabofællesskaber i København.",
  [LAST.id]: "Vi deler tre lastcykler mellem 40 husstande.",
};

function group(g: GroupSummary): Group {
  const m = memberships.get(g.id) ?? null;
  const active = m?.status === "active";
  const mod = active && m.role !== "member";
  const priv = PRIVATE.has(g.id);
  return {
    ...g,
    description: ABOUT[g.id],
    descriptionHtml: `<p>${ABOUT[g.id]}</p>`,
    descriptionBlocks: [{ type: "paragraph", content: [{ type: "text", text: ABOUT[g.id]! }] }],
    privacyLevel: priv ? "private_group" : "public_group",
    welcomeGreeting: null,
    requiresApproval: priv,
    applicationQuestions: g.id === LAST.id ? ["Hvor bor du?", "Hvad skal du bruge en lastcykel til?"] : [],
    sidebarCards: [],
    memberCount: g.id === HAVE.id ? 48 : g.id === NABO.id ? 1204 : 23,
    memberCountBasis: "live",
    coverImageUrl: g.id === LAST.id ? null : pic(`cover-${g.slug}`, 1200, 400),
    coverThumbUrl: g.id === LAST.id ? null : pic(`cover-${g.slug}`, 96, 32),
    coverThumbUrl2x: g.id === LAST.id ? null : pic(`cover-${g.slug}`, 240, 80),
    coverSquareUrl: g.id === LAST.id ? null : pic(`cover-${g.slug}`, 96, 96),
    coverSquareUrl2x: g.id === LAST.id ? null : pic(`cover-${g.slug}`, 192, 192),
    baseLocation: g.id === NABO.id ? null : "Nørrebro",
    point: null,
    // The store screenshots show Fælleshaven on its own, without its umbrella group.
    parentGroup: g.id === NABO.id || (STORE_SHOTS && g.id === HAVE.id) ? null : NABO,
    ancestors: g.id === NABO.id || (STORE_SHOTS && g.id === HAVE.id) ? [] : [{ ...NABO, depth: 1 }],
    depth: g.id === NABO.id ? 1 : 2,
    audience: g.id === NABO.id ? null : "open",
    subGroupCount: g.id === NABO.id ? 3 : 0,
    moderationMode: "flag_mode",
    allowAnonymousPosts: true,
    allowPublicPosts: true,
    customEmojisEnabled: true,
    customEmojisWhoCanAdd: "members",
    sharePostsInChat: false,
    shareEventsInChat: false,
    documentsWhoCanUpload: "members",
    whoCanInvite: "admins",
    documentCount: g.id === HAVE.id ? 3 : 0,
    customEmojiCount: g.id === HAVE.id ? 2 : 0,
    isFavourite: !!m?.isFavourite,
    unreadCount: active ? 2 : 0,
    hiddenTabs: g.id === CYKEL.id ? ["medier"] : null,
    viewerMembership: m ? { ...m, showWelcome: false, suspendedUntil: null, suspensionReason: null } : null,
    can: {
      readContent: active || !priv,
      createPost: active,
      comment: active,
      react: active,
      join: !m,
      leave: active,
      withdraw: m?.status === "pending",
      uploadDocument: active,
      invite: active && (!priv || m.role === "admin"),
      moderate: mod,
      administer: active && m.role === "admin",
      // D2/D13: an admin may make sub-groups below the deepest level, and move the group.
      createSubGroup: active && m.role === "admin" && (g.id === NABO.id ? 1 : 2) < 3,
      move: active && m.role === "admin",
    },
    pendingCounts: mod ? { requests: 2, flags: 1, spamReports: 0 } : null,
    createdAt: ago(60 * 24 * 400),
  };
}

const membership = (u: UserSummary, g: GroupSummary, role: Role) => ({
  id: eid<"membership">(u.id * 100 + g.id),
  groupId: g.id,
  user: u,
  role,
  status: "active" as const,
  isInherited: false,
  inheritedFrom: null,
  joinedAt: ago(60 * 24 * 90),
  createdAt: ago(60 * 24 * 90),
  applicationAnswers: null,
  banReason: null,
  bannedUntil: null,
  notifyOnFlags: false,
  isFavourite: false,
  can: { approve: false, reject: false, ban: false, expel: false, changeRole: false, readApplicationAnswers: false },
});
function members(g: GroupSummary) {
  const own = memberships.get(g.id);
  return [
    ...(own?.status === "active" ? [membership(ME, g, own.role)] : []),
    membership(ANNA, g, g.id === HAVE.id ? "moderator" : "admin"),
    ...[JONAS, MAJA, PETER, KAREN].map((u) => membership(u, g, "member")),
  ];
}

const EVENT: ThetaEvent = {
  id: eid<"event">(EVENT_ID),
  title: "Arbejdsdag i haven",
  description: "Vi luger, planter og spiser kage.",
  descriptionHtml: "<p>Vi luger, planter og spiser kage.</p>",
  descriptionBlocks: [{ type: "paragraph", content: [{ type: "text", text: "Vi luger, planter og spiser kage." }] }],
  faq: [
    {
      question: "Skal jeg have redskaber med?",
      answer: "Nej, vi har **handsker og spader**.",
      answerHtml: "<p>Nej, vi har <strong>handsker og spader</strong>.</p>",
      answerBlocks: [
        { type: "paragraph", content: [{ type: "text", text: "Nej, vi har " }, { type: "strong", content: [{ type: "text", text: "handsker og spader" }] }, { type: "text", text: "." }] },
      ],
    },
  ],
  location: "Jagtvej 12",
  locationUrl: null,
  point: null,
  address: null,
  mapPoint: null,
  distanceKm: null,
  startsAt: new Date(now + 3 * 24 * 60 * 60_000).toISOString(),
  endsAt: null,
  isPrivate: false,
  isPubliclyVisible: true,
  isPublic: false,
  openSignup: false,
  inviteOnly: false,
  series: null,
  groupless: false,
  listed: false,
  viewerRemoved: false,
  requestQuestion: null,
  myAttendanceRequest: null,
  pendingRequestCount: null,
  signupGroup: null,
  capacity: null,
  coverUploadId: null,
  coverUrl: null,
  coverSquareUrl: null,
  coverSquareUrl2x: null,
  createdAt: ago(60 * 24 * 7),
  createdBy: ANNA,
  editors: [],
  // OSO-1228: the gardening group organizes it, so the page names the group.
  hostGroup: { ...HAVE, imageUrl: null },
  muted: false,
  groups: [HAVE],
  discussionGroupId: HAVE.id,
  rsvpSummary: { goingCount: 6, interestedCount: 3, notGoingCount: 0 },
  myRsvp: "going" as const,
  goingAvatars: [ANNA, JONAS],
  commentCount: 2,
  postCount: 2,
  can: { edit: false, delete: false, manageEditors: false, rsvp: true, rsvpGoing: true, comment: true, commentWithAttachment: true, readDiscussion: true, requestAttendance: false, manageAttendance: false, removeAttendees: false },
};

// OSO-1610: what Fælleshaven's chat shows as cards (src/dm/fixtures.ts) — a post with a picture, one with unread
// comments, an anonymous one, and the event's own card post (OSO-1209: no text, nothing to react to or comment on).
// The event's is made last so no id moves, and is a test case: no event card in the store screenshots' feed.
const NOTHING = Object.fromEntries(Object.keys(member).map((k) => [k, false])) as typeof member;
const eventCard = testCase(
  post(HAVE, ANNA, 50, null, {
    excerpt: "",
    can: NOTHING,
    event: { id: EVENT.id, title: EVENT.title, startsAt: EVENT.startsAt, endsAt: EVENT.endsAt, location: EVENT.location, coverUrl: EVENT.coverUrl, inviteOnly: EVENT.inviteOnly, series: EVENT.series, rsvpSummary: EVENT.rsvpSummary, myRsvp: EVENT.myRsvp, can: { rsvp: true, rsvpGoing: true } },
  }),
);
export const CHAT_CARDS = { picture: article, unread: welcome, anonymous: compost, event: eventCard };

/**
 * OSO-1643: a GROUPLESS event's discussion (src/group/fixtures-tabs.ts's 510,
 * the reader's own). It is filed under the server's hidden host group, which
 * answers 404 to everybody and is named as the event on the card: nothing may
 * open it or ask for it (the fixtures do not answer for it). The reader
 * organizes, so moderates; reports go to Theta alone (`flag` false). Made last
 * so no id moves.
 */
export const GROUPLESS_EVENT_ID = 510;
const EVENT_HOST: GroupSummary = { id: eid<"group">(990), slug: "begivenhedsvaert", name: "Loppemarked i gården" };
const organizing = { ...member, delete: true, hide: true, flag: false, reportIllegal: true, removalNotifiesAuthor: true, bookmark: false };
const grouplessPosts = [
  testCase(post(EVENT_HOST, MAJA, 60 * 5, [p("Jeg kommer med en kasse børnebøger. Er der borde nok til alle?")], { can: organizing, reactions: reactions(["👍", 3]) })),
  testCase(post(EVENT_HOST, KAREN, 60, [p("Må man komme med kage og sælge kaffe?")], { can: organizing })),
];
// `discussionEvent`: how the server tells the app a post is a groupless event's (src/events/discussion.ts).
for (const x of grouplessPosts) Object.assign(x, { permalink: `/begivenheder/${GROUPLESS_EVENT_ID}/opslag/${x.id}`, discussionEvent: { id: GROUPLESS_EVENT_ID, groupless: true } });

/**
 * OSO-2326: NYHEDER FRA THETA, the team's articles. Filed under the server's
 * hidden system group, which nothing may open or ask for; an article is the
 * web's page (`thetaNews`, `/om/nyheder/N`). No comments, no reactions. The
 * newest is the feed's slim card until opened or closed. Made last so no id
 * moves (the notification fixture's `theta_news` opens the newest, 3037).
 */
const NEWS_GROUP: GroupSummary = { id: eid<"group">(991), slug: "nyheder-fra-theta", name: "Nyheder fra Theta" };
const reader = { ...member, flag: false, comment: false, react: false };
const newsMeta = (headline: string, minAgo: number) => ({ headline, publishAt: ago(minAgo), published: true, commentsClosed: false, canManage: false });
const newsPosts = [
  testCase(post(NEWS_GROUP, PETER, 60 * 24 * 9, [p("Fra i dag står de ændringer, vi laver, på en side for sig. Der er link til den nederst på Nyheder fra Theta.")], { can: reader, thetaNews: newsMeta("Alle ændringer har fået deres egen side", 60 * 24 * 9) })),
  testCase(post(NEWS_GROUP, MAJA, 90, [p("Nu kan vi fortælle jer om det, vi arbejder på, her i appen."), p("Vil du ikke have besked, når vi skriver nyt? Slå det fra øverst på siden.")], { can: reader, attachments: [image("theta-nyt", 1200, 800)], thetaNews: newsMeta("Velkommen til Nyheder fra Theta", 90) })),
];
for (const x of newsPosts) x.permalink = `/om/nyheder/${x.id}`;
newsPosts.reverse(); // newest first, as the server lists them
const newsState: { push: boolean; inFeed: boolean; seen: number | null } = { push: true, inFeed: true, seen: null };

export const PREFS: NotificationPreferences = {
  pushActivity: true, pushReactions: true, pushMentions: true, pushGroups: true, pushEvents: true, pushModeration: true, pushMessages: true, pushPosts: true, pushInvites: true,
  inAppActivity: true, inAppReactions: true, inAppMentions: true, inAppGroups: true, inAppEvents: true, inAppModeration: true, inAppPosts: true, inAppInvites: true,
  emailActivity: true, emailReactions: false, emailMentions: true, emailGroups: true, emailEvents: true, emailModeration: true, emailMessages: true, emailPosts: false, emailInvites: false, emailNews: false,
  staffReports: true,
  dailyDigest: true,
  digestHour: 7,
  quietHoursStart: null,
  quietHoursEnd: null,
  timezone: "Europe/Copenhagen",
  groupOverrides: [],
  can: { update: true },
};

let inviteLink: { id: number; groupId: number; createdBy: UserSummary; createdAt: string; joinCount: number } | null = null;

/**
 * The post composer's writes (src/compose/fixtures.ts routes them here, where
 * the posts live): a new post at the top of its group, or an edit of one.
 */
let pollSeq = 850;
export function fixtureCreatePost(g: GroupSummary, b: CreatePostInput): CardPost {
  const at = new Date().toISOString();
  const created = post(g, ME, 0, null, {
    ...rendered(b.bodyMarkdown),
    excerpt: b.bodyMarkdown.slice(0, 300),
    title: b.title ?? null,
    isAnonymous: !!b.isAnonymous,
    dismissedLinkPreviewUrl: b.dismissedLinkPreviewUrl ?? null,
    attachments: attach(b.attachments),
    polls: (b.polls ?? []).map((d) =>
      poll(pollSeq++, {
        name: d.name,
        type: d.type ?? "regular",
        votersVisible: d.votersVisible ?? true,
        results: d.results ?? "always",
        closeAt: d.closeAt ?? null,
        voterCount: 0,
        options: d.options.map((o, i) => ({ digest: `o${i}`, html: o, voteCount: 0, voters: [] })),
      }),
    ),
    createdAt: at,
    publishedAt: at,
    bumpedAt: at,
    viewerLastSeenAt: at,
  });
  markdownOf.set(created.id, b.bodyMarkdown);
  return created;
}

export function fixtureUpdatePost(id: number, b: UpdatePostInput) {
  const x = posts.get(id);
  if (!x) return null;
  const md = b.bodyMarkdown ?? markdownOf.get(id) ?? "";
  markdownOf.set(id, md);
  Object.assign(x, rendered(md), { excerpt: md.slice(0, 300), editedAt: new Date().toISOString() }, b.attachments ? { attachments: attach(b.attachments) } : {});
  return detail(x);
}

const RULES: GroupRule[] = ["Vær venlig", "Ingen salg", "Hold det relevant"].map((title, i) => ({
  id: eid<"groupRule">(900 + i),
  position: i + 1,
  title,
  body: null,
  createdAt: ago(60 * 24 * 100),
  can: { edit: false, delete: false },
}));

/** A post's card as the server resolves it for this reader: no author for an anonymous one. */
const postPreview = (x: FixturePost): LinkPreview => ({
  url: shareUrl(x),
  kind: "post",
  id: x.id,
  excerpt: x.excerpt,
  author: x.isAnonymous ? null : x.author,
  authorName: x.isAnonymous ? "" : (x.author?.name ?? ""),
  isAnonymous: x.isAnonymous,
  groupName: x.group.name,
  groupSlug: String(x.group.id),
  imageUrl: x.attachments.find((a) => a.kind === "image")?.renditions?.grid ?? null,
  createdAt: x.createdAt,
  isPublic: x.isPublic,
});

const PREVIEWS: Record<string, LinkPreview> = {
  [shareUrl(article)]: postPreview(article),
  [shareUrl(compost)]: postPreview(compost),
  // An event's link (OSO-1610: in a message it is drawn live, with the answer).
  [`https://app.theta.dk/begivenheder/${EVENT_ID}`]: { url: `https://app.theta.dk/begivenheder/${EVENT_ID}`, kind: "event", id: EVENT_ID, title: EVENT.title, startsAt: EVENT.startsAt, location: EVENT.location, imageUrl: null },
  "https://www.dr.dk/nyheder/indland/cykelstier": {
    url: "https://www.dr.dk/nyheder/indland/cykelstier",
    kind: "external",
    title: "Nye cykelstier skal gøre Nørrebro grønnere",
    description: "Kommunen afsætter 40 millioner til bredere stier og flere træer langs Jagtvej.",
    imageUrl: "https://picsum.photos/seed/dr-cykel/1200/630",
    siteName: "DR",
  },
  // A Theta post link, as a DM shares one (src/dm/fixtures.ts, OSO-933).
  [`${THETA_URL}/grupper/${HAVE.slug}/opslag/${welcome.id}`]: {
    url: `${THETA_URL}/grupper/${HAVE.slug}/opslag/${welcome.id}`,
    kind: "post",
    id: welcome.id,
    excerpt: welcome.excerpt,
    author: ANNA,
    authorName: ANNA.name ?? "",
    isAnonymous: false,
    groupName: HAVE.name,
    groupSlug: HAVE.slug,
    imageUrl: null,
    createdAt: welcome.createdAt,
    isPublic: false,
  },
};

// --- comment writes ---------------------------------------------------------------
const PEOPLE = [ME, ANNA, JONAS, MAJA, PETER, KAREN];

/** A written body as the server would render it: `@[id]` a mention, the rest text. */
function rendered(md: string): { bodyHtml: string; bodyFormat: 1; bodyBlocks: Block[] } {
  const parts = md.split(/(@\[\d+(?:\|[^\]]*)?\])/).filter(Boolean);
  // `@[42|Anna]` is a mention trimmed to its first word (OSO-1127).
  const who = (x: string) => {
    const [, id, short] = x.match(/^@\[(\d+)(?:\|([^\]]*))?\]$/) ?? [];
    const u = PEOPLE.find((person) => String(person.id) === id);
    return u && { u, name: short && u.name?.startsWith(short) ? short : (u.name ?? undefined) };
  };
  const inlines = parts.map((x): Inline => {
    const w = who(x);
    return w ? mention(w.u, w.name) : txt(x);
  });
  const html = parts.map((x) => {
    const w = who(x);
    return w ? `<a class="mention" data-user-id="${w.u.id}">@${w.name}</a>` : x.replace(/</g, "&lt;");
  });
  return { bodyHtml: `<p>${html.join("")}</p>`, bodyFormat: 1, bodyBlocks: md ? [p(...inlines)] : [] };
}

const markdownOf = new Map<number, string>();
/** Which post's thread a comment is in. */
const rootOf = (commentId: number) => [...threads].find(([, t]) => t.some((c) => c.id === commentId))?.[0];

function attach(ids: { uploadId: number }[] | undefined): Attachment[] {
  return (ids ?? []).map((a, i) => ({ ...image(`upload-${a.uploadId}`), uploadId: eid<"upload">(a.uploadId), position: i }));
}

// --- Gemte (OSO-2354) ---------------------------------------------------------------
/** What Jakob saved, newest first: seeded at the first read (every post and thread is in by then). */
let saves: { id: number; savedAt: string }[] | null = null;
const commentById = (id: number) => {
  const root = rootOf(id);
  return root === undefined ? undefined : threads.get(root)!.find((c) => c.id === id);
};
function seededSaves() {
  const byText = (text: string) => [...threads.values()].flat().find((c) => plainText(c.bodyBlocks).startsWith(text));
  const picked = [byText("Godt. Jeg kan tage billeder"), byText("Endelig!"), [...posts.values()].find((x) => x.isAnonymous && x.group.id === HAVE.id), byText("Hvor er det blevet flot")];
  return picked.filter((x) => !!x).map((x, i) => {
    x.isBookmarked = true;
    return { id: x.id, savedAt: ago(10 + i * 90) };
  });
}

/** `GET /me/saved` in the server's shape: a post's card, or a comment with its post's id and text start, its group and its link. */
function savedItems(raw: string) {
  const q = raw.trim().toLocaleLowerCase("da");
  saves ??= seededSaves();
  return saves.flatMap(({ id, savedAt }): components["schemas"]["SavedItem"][] => {
    const card = posts.get(id);
    const text = (x: { bodyBlocks: Block[] | null; author: UserSummary | null; isAnonymous: boolean }) =>
      `${plainText(x.bodyBlocks)} ${x.isAnonymous ? "" : (x.author?.name ?? "")}`.toLocaleLowerCase("da");
    if (card) return !q || text(card).includes(q) ? [{ kind: "post", savedAt, post: card }] : [];
    const c = commentById(id);
    const root = c && posts.get(rootOf(id)!);
    if (!c || !root || c.state === "removed" || (q && !text(c).includes(q))) return [];
    const { state: _state, depth: _depth, ...rest } = c;
    return [{ kind: "comment", savedAt, comment: { ...rest, post: { id: root.id, excerpt: plainText(root.bodyBlocks).replace(/\s+/g, " ").trim().slice(0, 80) || null }, group: root.group, permalink: `${root.permalink}#kommentar-${c.id}` } }];
  });
}

// --- search (OSO-973) ----------------------------------------------------------------
/**
 * `GET /search` over the fixtures, in the server's shape (OSO-499): a name
 * match on groups and the event, a word match in post bodies with the matched
 * passage as text plus ranges. No rank formula — groups, then the event, then
 * posts — which is all fixture mode needs to draw every kind of row.
 * `inGroup` (OSO-1282): that group's posts and events, and no groups.
 */
function searchHits(raw: string, types: unknown, inGroup: unknown) {
  const q = raw.trim().toLocaleLowerCase("da");
  if (q.length < 1) return [];
  const scope = inGroup == null ? null : Number(inGroup);
  const inScope = (id: number) => scope == null || id === scope;
  const want = (t: string) => (!types || String(types).split(",").includes(t)) && !(scope != null && t === "groups");
  // The server's rule: names that START with the term before those that only contain it; under
  // three letters a post matches by a word's start, newest first, and from three by the text.
  const full = q.length >= 3;
  const lower = (name: string) => name.toLocaleLowerCase("da");
  const matches = (name: string) => lower(name).includes(q);
  const startsFirst = <T extends { title: string }>(list: T[]) =>
    [...list].sort((a, b) => Number(lower(b.title).startsWith(q)) - Number(lower(a.title).startsWith(q)));
  const hits: unknown[] = [];
  // People only when asked for, as the server (OSO-1427); the fixture puts them first.
  if (types && String(types).split(",").includes("users") && scope == null) {
    for (const u of PEOPLE.filter((p) => p.id !== ME.id && matches(p.name ?? "")).slice(0, 3)) {
      hits.push({ resultType: "user", id: u.id, title: u.name, user: u, sharedGroups: { groups: [HAVE], total: 1 }, permalink: `/profil/${u.id}` });
    }
  }
  if (want("groups")) {
    const found = GROUPS.map(group)
      .filter((g) => matches(g.name) && g.privacyLevel !== "secret_group")
      .map((g) => ({ ...g, title: g.name }));
    for (const g of startsFirst(found)) {
      hits.push({ resultType: "group", id: g.id, title: g.name, slug: g.slug, privacyLevel: g.privacyLevel, coverImageUrl: g.coverImageUrl, memberCount: g.memberCount, permalink: `/grupper/${g.slug}`, createdAt: g.createdAt });
    }
  }
  if (want("events") && matches(EVENT.title) && inScope(HAVE.id)) {
    hits.push({ resultType: "event", id: EVENT.id, title: EVENT.title, startsAt: EVENT.startsAt, isPrivate: EVENT.isPrivate, group: HAVE, permalink: `/begivenheder/${EVENT.id}`, createdAt: EVENT.createdAt });
  }
  if (want("posts")) {
    // A word starting with the term: after the text's start or a character that is not a letter or digit.
    const wordStart = new RegExp(`(^|[^\\p{L}\\p{N}])${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u");
    const found = [...posts.values()].filter((x) => inFeed(x) && inScope(x.group.id));
    if (!full) found.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    for (const x of found) {
      const text = plainText(x.bodyBlocks).replace(/\s+/g, " ").trim();
      const m = full ? null : wordStart.exec(lower(text));
      const at = full ? lower(text).indexOf(q) : m ? m.index + m[1]!.length : -1;
      if (at < 0) continue;
      // Up to 60 characters either side, cut with "…" as `ts_headline`'s fragment is.
      const from = Math.max(0, at - 60);
      const lead = from > 0 ? "… " : "";
      const body = text.slice(from, at + q.length + 60);
      const start = lead.length + at - from;
      hits.push({
        resultType: "post",
        id: x.id,
        title: x.title ?? text.slice(0, 80),
        postTitle: x.title,
        group: x.group,
        groupCoverImageUrl: group(x.group).coverImageUrl,
        author: x.isAnonymous ? null : x.author,
        snippet: { text: `${lead}${body}${at + q.length + 60 < text.length ? " …" : ""}`, highlights: [{ start, end: start + q.length }] },
        permalink: x.permalink,
        createdAt: x.createdAt,
      });
    }
  }
  return hits;
}

// --- the handler ------------------------------------------------------------------
const ok = (data: unknown, extra: object = {}): ApiResponse => ({ status: 200, body: { data, meta: { pollAfterMs: 10000 }, ...extra } });
const notFound = (): ApiResponse => ({ status: 404, body: { title: "Ikke fundet" } });

/** A post or a comment (a comment is a post row) by id. */
function anyPost(id: number): (FixturePost | Comment) | undefined {
  return posts.get(id) ?? [...threads.values()].flat().find((c) => c.id === id);
}
const detail = (x: FixturePost) => {
  const { comments: _omit, ...rest } = x;
  // Only for whoever may edit it (the API's rule); a seeded post's is its plain text.
  return { ...rest, bodyMarkdown: x.can.edit ? (markdownOf.get(x.id) ?? plainText(x.bodyBlocks)) : null };
};

/** The server's rule since OSO-1242: one row per emoji per person, PUT adds, DELETE takes `emoji` off. */
function react(target: FixturePost | Comment, emoji: string, add: boolean) {
  const s = target.reactions;
  const hit = s.counts.find((c) => c.emoji === emoji);
  const url = emoji === "tomat" ? TOMAT : emoji === "spade" ? "https://em-content.zobj.net/source/apple/391/shovel_1fa8f.png" : null;
  const counts =
    hit && hit.mine !== add
      ? s.counts.map((c) => (c === hit ? { ...c, count: c.count + (add ? 1 : -1), mine: add } : c)).filter((c) => c.count > 0)
      : !hit && add
        ? [...s.counts, { emoji, count: 1, mine: true, url }]
        : s.counts;
  target.reactions = { counts, mine: add ? emoji : ([...counts].reverse().find((c) => c.mine)?.emoji ?? null) };
  return ok({ postId: target.id, reactions: target.reactions });
}

export function handlePostRequest({ method, path, query, body }: ApiRequest): ApiResponse | null {
  const b = (body ?? {}) as Record<string, unknown>;
  let m: RegExpMatchArray | null;

  if (method === "GET" && path === "/feed") {
    const rows = [...posts.values()].filter(inFeed).sort((x, y) => y.bumpedAt.localeCompare(x.bumpedAt));
    return ok(rows.map((x) => ({ sortedAt: x.bumpedAt, post: x })), { page: {} });
  }
  if (method === "GET" && (m = path.match(/^\/groups\/([^/]+)$/))) {
    const g = findGroup(m[1]);
    return g ? ok(group(g)) : notFound();
  }
  if (method === "GET" && (m = path.match(/^\/groups\/([^/]+)\/posts$/))) {
    const g = findGroup(m[1]);
    if (!g || !group(g).can.readContent) return notFound();
    const rows = [...posts.values()].filter((x) => inFeed(x) && x.group.id === g.id).sort((x, y) => Number(y.isPinned) - Number(x.isPinned) || y.bumpedAt.localeCompare(x.bumpedAt));
    return ok(rows, { page: {} });
  }
  if (method === "GET" && (m = path.match(/^\/groups\/([^/]+)\/rules$/))) return ok(RULES, { page: {} });
  // The group page's member lists; the @-mention search (`?q=`) is answered further down.
  if (method === "GET" && !(query && "q" in query) && (m = path.match(/^\/groups\/([^/]+)\/members$/))) {
    const g = findGroup(m[1]);
    if (!g || !group(g).can.readContent) return notFound();
    const role = query?.role;
    return ok(members(g).filter((x) => !role || x.role === role).slice(0, Number(query?.limit ?? 20)), { page: {} });
  }
  if ((m = path.match(/^\/groups\/([^/]+)\/membership$/))) {
    const g = findGroup(m[1]);
    if (!g) return notFound();
    const own = memberships.get(g.id) ?? null;
    if (method === "PUT") memberships.set(g.id, own ?? { status: PRIVATE.has(g.id) ? "pending" : "active", role: "member", isFavourite: false });
    else if (method === "DELETE") memberships.set(g.id, null);
    else if (method === "PATCH" && own && typeof b.isFavourite === "boolean") own.isFavourite = b.isFavourite;
    return method === "DELETE" ? { status: 204, body: null } : ok(null);
  }
  if ((m = path.match(/^\/groups\/([^/]+)\/invite-link$/))) {
    const g = findGroup(m[1]);
    if (!g || !group(g).can.administer) return notFound();
    if (method === "POST") inviteLink ??= { id: 1, groupId: g.id, createdBy: ME, createdAt: new Date().toISOString(), joinCount: 0 };
    return ok(inviteLink);
  }
  if (method === "GET" && path === "/me/notification-preferences") return ok(PREFS);
  if ((m = path.match(/^\/me\/notification-preferences\/groups\/([^/]+)$/))) {
    const g = findGroup(m[1]);
    if (!g) return notFound();
    PREFS.groupOverrides = PREFS.groupOverrides.filter((o) => o.groupId !== g.id);
    if (method === "DELETE") return { status: 204, body: null };
    const row = { groupId: g.id, group: g, muted: false, pushOverride: null, emailOverride: null, postsOverride: null, commentsOverride: null, eventsOverride: null, digestOverride: null, aboutMeOverride: null, can: { update: true, remove: true }, ...b };
    PREFS.groupOverrides.push(row as GroupOverride);
    return ok(row);
  }
  if (method === "POST" && path === "/invite-links/1/link") return ok({ url: "https://app.theta.dk/invitationer/link/fixture" });
  if (method === "GET" && path === "/me/saved") return ok(savedItems(String(query?.q ?? "")), { page: {} });
  if ((m = path.match(/^\/posts\/(\d+)\/bookmark$/)) && (method === "PUT" || method === "DELETE")) {
    const id = +m[1];
    const target = posts.get(id) ?? commentById(id);
    if (!target) return notFound();
    saves = (saves ?? seededSaves()).filter((x) => x.id !== id);
    if (method === "PUT") saves.unshift({ id, savedAt: new Date().toISOString() });
    target.isBookmarked = method === "PUT";
    return { status: 204, body: null };
  }
  if (method === "GET" && path === "/search") return ok(searchHits(String(query?.q ?? ""), query?.types, query?.inGroup), { page: {} });
  // The directory's count (Udforsk grupper): the groups found, and those of them with no place.
  if (method === "GET" && path === "/group-count") return ok({ total: 847, withoutLocation: 812 });
  if (method === "GET" && (m = path.match(/^\/events\/(\d+)$/))) return +m[1] === EVENT_ID ? ok(EVENT) : notFound();
  if (method === "GET" && (m = path.match(/^\/events\/(\d+)\/posts$/))) return ok(+m[1] === EVENT_ID ? eventPosts : +m[1] === GROUPLESS_EVENT_ID ? grouplessPosts : [], { page: {} });

  // OSO-2326: Nyheder fra Theta.
  if (method === "GET" && path === "/theta-news") return ok(newsPosts, { page: {} });
  if (method === "GET" && path === "/theta-news/top") {
    const top = newsState.inFeed && newsState.seen !== newsPosts[0].id ? newsPosts[0] : null;
    // The whole card plus the slim fields, as the server answers (v1 bundles draw the card).
    return ok({ post: top && { ...top, headline: top.thetaNews!.headline, publishAt: top.thetaNews!.publishAt } });
  }
  if (method === "POST" && path === "/theta-news/seen") {
    newsState.seen = Number(b.postId);
    return { status: 204, body: null };
  }
  if (path === "/me/theta-news") {
    if (method === "PUT") Object.assign(newsState, typeof b.push === "boolean" ? { push: b.push } : {}, typeof b.inFeed === "boolean" ? { inFeed: b.inFeed } : {});
    return ok({ push: newsState.push, inFeed: newsState.inFeed });
  }
  if ((m = path.match(/^\/posts\/(\d+)$/)) && !posts.has(+m[1])) {
    // A comment by its own id: its document (for editing), an edit, a delete.
    const root = rootOf(+m[1]);
    const thread = root === undefined ? undefined : threads.get(root)!;
    const c = thread?.find((x) => x.id === +m![1]);
    if (!c || !thread) return notFound();
    if (method === "GET") return ok({ ...c, group: HAVE, bodyMarkdown: markdownOf.get(c.id) ?? c.bodyHtml });
    if (method === "PATCH") {
      const md = String(b.bodyMarkdown ?? "");
      markdownOf.set(c.id, md);
      Object.assign(c, rendered(md), { editedAt: new Date().toISOString(), attachments: attach(b.attachments as { uploadId: number }[]) });
      return ok({ ...c, group: HAVE, bodyMarkdown: md });
    }
    if (method === "DELETE") {
      if (c.replyCount > 0) Object.assign(c, { state: "removed", attachments: [] });
      else thread.splice(thread.indexOf(c), 1);
      return { status: 204, body: null };
    }
  }
  if ((m = path.match(/^\/posts\/(\d+)\/comments$/)) && method === "POST") {
    const to = +m[1];
    const root = posts.has(to) ? to : rootOf(to);
    if (root === undefined) return notFound();
    const md = String(b.bodyMarkdown ?? "");
    const created: Comment = {
      id: eid<"post">(commentSeq++),
      parentId: null,
      author: b.isAnonymous ? null : ME,
      authorAffiliation: null,
      isAnonymous: !!b.isAnonymous,
      anonymousAuthorRef: null,
      ...rendered(md),
      dismissedLinkPreviewUrl: (b.dismissedLinkPreviewUrl as string | undefined) ?? null,
      attachments: attach(b.attachments as { uploadId: number }[]),
      createdAt: new Date().toISOString(),
      publishedAt: new Date().toISOString(),
      editedAt: null,
      reactions: NONE,
      replyCount: 0,
      isHidden: false,
      isBookmarked: false,
      can: { edit: true, delete: true, hide: false, unhide: false, react: true, reply: true, flag: false, reportIllegal: false, addToDocuments: false, removalNotifiesAuthor: false, bookmark: true },
      depth: 0,
      state: "comment",
    };
    markdownOf.set(created.id, md);
    threads.set(root, placeInThread(threads.get(root) ?? [], created, to, root));
    const parent = threads.get(root)!.find((x) => x.id === to);
    if (parent) parent.replyCount += 1;
    posts.get(root)!.replyCount += 1;
    if (!parent) posts.get(root)!.topLevelCommentCount += 1;
    // The route answers the row as the root of what was asked for (lib/thread.ts).
    return { status: 201, body: { data: { ...created, parentId: null, depth: 0 }, meta: {} } };
  }
  if (method === "GET" && (m = path.match(/^\/groups\/([^/]+)\/members$/))) {
    const q = String(query?.q ?? "").toLowerCase();
    const g = findGroup(m[1]) ?? HAVE;
    return ok(PEOPLE.filter((u) => (u.name ?? "").toLowerCase().includes(q)).map((u) => ({ id: null, groupId: g.id, user: u, role: "member", status: "active" })), { page: {} });
  }
  if ((m = path.match(/^\/posts\/(\d+)$/))) {
    const x = posts.get(+m[1]);
    if (!x) return notFound();
    if (method === "GET") return ok(detail(x));
    if (method === "DELETE") {
      posts.delete(x.id);
      return { status: 204, body: null };
    }
  }
  if (method === "GET" && (m = path.match(/^\/posts\/(\d+)\/comments$/))) return ok(threads.get(+m[1]) ?? [], { page: {} });
  if ((m = path.match(/^\/posts\/(\d+)\/(hide|unhide)$/)) && method === "POST") {
    const x = posts.get(+m[1]);
    if (!x) return notFound();
    const hidden = m[2] === "hide";
    Object.assign(x, { isHidden: hidden, can: { ...x.can, hide: !hidden, unhide: hidden } });
    return ok(detail(x));
  }
  if ((m = path.match(/^\/posts\/(\d+)\/(pin|unpin)$/)) && method === "POST") {
    const x = posts.get(+m[1]);
    if (!x) return notFound();
    const pinned = m[2] === "pin";
    Object.assign(x, { isPinned: pinned, can: { ...x.can, pin: !pinned, unpin: pinned } });
    return ok(detail(x));
  }
  if ((m = path.match(/^\/posts\/(\d+)\/(make-public|make-private)$/)) && method === "POST") {
    const x = posts.get(+m[1]);
    if (!x) return notFound();
    const isPublic = m[2] === "make-public";
    Object.assign(x, { isPublic, can: { ...x.can, makePublic: !isPublic, makePrivate: isPublic } });
    return ok(detail(x));
  }
  if ((m = path.match(/^\/posts\/(\d+)\/flags$/)) && method === "POST") return { status: 201, body: { data: { id: 1 }, meta: {} } };
  if ((m = path.match(/^\/posts\/(\d+)\/reaction$/))) {
    const x = anyPost(+m[1]);
    if (!x) return notFound();
    return method === "PUT" ? react(x, String(b.emoji), true) : react(x, String(query?.emoji ?? x.reactions.mine), false);
  }
  if (method === "GET" && (m = path.match(/^\/posts\/(\d+)\/reactions$/))) {
    const x = anyPost(+m[1]);
    const people = [ANNA, JONAS, MAJA, PETER, KAREN];
    const rows = (x?.reactions.counts ?? []).flatMap((c) =>
      Array.from({ length: c.count }, (_, i) => ({ user: c.mine && i === 0 ? ME : people[i % people.length], emoji: c.emoji, url: c.url, createdAt: ago(60) })),
    );
    return ok(rows, { page: {} });
  }
  if ((m = path.match(/^\/posts\/(\d+)\/polls\/(\d+)\/vote$/))) {
    const x = posts.get(+m[1]);
    const pl = x?.polls.find((q) => q.id === +m![2]);
    if (!x || !pl) return notFound();
    const next = method === "PUT" ? (b.optionDigests as string[]) : [];
    const options = pl.options.map((o) => {
      const was = pl.myVotes.includes(o.digest);
      const is = next.includes(o.digest);
      return { ...o, voteCount: (o.voteCount ?? 0) + (is ? 1 : 0) - (was ? 1 : 0), voters: is && !was ? [ME, ...o.voters] : was && !is ? o.voters.filter((v) => v.id !== ME.id) : o.voters };
    });
    const voterCount = (pl.voterCount ?? 0) + (next.length ? 1 : 0) - (pl.myVotes.length ? 1 : 0);
    const updated: Poll = { ...pl, options, myVotes: next, voterCount };
    x.polls = x.polls.map((q) => (q.id === pl.id ? updated : q));
    return ok(updated);
  }
  // OSO-1192: the booking card's buttons (above): an answer, a refusal, no answer.
  if (method === "POST" && (m = path.match(/^\/posts\/(\d+)\/card\/actions\/([^/]+)$/))) {
    const x = posts.get(+m[1]);
    if (!x?.appCard) return notFound();
    if (m[2] === "afvis") return { status: 409, body: { error: { code: "appRefused", message: "Lånet er allerede behandlet af Karen Dahl." } } };
    if (m[2] === "spoerg") return { status: 502, body: { error: { code: "appUnavailable", message: `${x.appCard.app.name} svarede ikke. Prøv igen.` } } };
    x.appCard = { ...x.appCard, badge: { text: "Godkendt", tone: "success" }, fields: [...x.appCard.fields, { label: "Godkendt af", value: ME.name ?? "" }], actions: [], updatedAt: new Date().toISOString() };
    return ok({ appCard: x.appCard, message: "Lånet er godkendt. Anna får besked." });
  }
  if (method === "POST" && path === "/posts/read") {
    const marks = (b.marks as { id: number }[]) ?? [];
    return ok({ results: marks.map((x) => ({ id: x.id, status: "marked" })), okCount: marks.length, failedCount: 0 });
  }
  if (method === "GET" && path === "/link-previews") {
    const preview = PREVIEWS[String(query?.url)];
    return preview ? ok(preview) : notFound();
  }
  // One of the two videos above has a title and channel, the other shows the bare poster.
  if (method === "GET" && path.startsWith("/link-previews/youtube/")) {
    return ok(path.endsWith("aqz-KE-bpKQ") ? { title: "Big Buck Bunny 60fps 4K - Official Blender Foundation Short Film", channel: "Blender" } : null);
  }
  return null;
}

