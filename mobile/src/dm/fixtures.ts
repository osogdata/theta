import { handleAdminSettingsRequest } from "../admin/settings/fixtures";
import { handleComposeRequest } from "../compose/fixtures";
import { handleNewsRequest } from "../experiments/news/fixtures";
import { handleTabRequest } from "../group/fixtures-tabs";
import { handleAdminRequest } from "../admin/fixtures";
import { handleNotificationRequest } from "../notifications/fixtures";
import { CHAT_CARDS, handlePostRequest } from "../post/fixtures";
import { fixtureGate, handleProfileRequest } from "../profile/fixtures";
import { handleSettingsRequest } from "../settings/fixtures";
import type { ApiRequest, ApiResponse, Transport } from "./transport";
import type { EntityId } from "@theta/api-client";

import type { Attachment, Conversation, Message, MessageReaction, UserSummary } from "./types";
import { STORE_SHOTS, THETA_URL } from "../config";

/** Fixture ids are plain numbers; the API's are branded per entity. */
const eid = <E extends string>(n: number) => n as EntityId<E>;

/**
 * An in-memory `/api/v1` for the web preview (`pnpm web`), so the DM screens
 * can be looked at and clicked through without a phone or a session. It
 * answers the calls `api.ts` makes, with the envelope shapes the server uses;
 * the posts, groups and feed are src/post/fixtures.ts's, the notifications
 * src/notifications/fixtures.ts's, `/meta` and the composer's writes
 * src/compose/fixtures.ts's, profiles and the group lists src/profile/fixtures.ts's.
 * Never used on a device.
 */

const av = (seed: string) => {
  const u = STORE_SHOTS ? "" : `https://i.pravatar.cc/128?u=${seed}`; // initials in the store screenshots
  return { small: u, medium: u, large: u };
};
const ME: UserSummary = { id: eid<"user">(1), name: "Jakob Ørum", avatar: av("jakob"), isBot: false, nameVerified: false };
const ANNA: UserSummary = { id: eid<"user">(2), name: "Anna Holm", avatar: av("anna"), isBot: false, nameVerified: false };
const JONAS: UserSummary = { id: eid<"user">(3), name: "Jonas Friis", avatar: av("jonas"), isBot: false, nameVerified: false };
const MAJA: UserSummary = { id: eid<"user">(4), name: "Maja Lund", avatar: av("maja"), isBot: false, nameVerified: false };
const KAREN: UserSummary = { id: eid<"user">(6), name: "Karen Dahl", avatar: av("karen"), isBot: false, nameVerified: false };
const PETER: UserSummary = { id: eid<"user">(5), name: "Peter Vang", avatar: av("peter"), isBot: false, nameVerified: false };
const HJAELPEREN: UserSummary = { id: eid<"user">(7), name: "Hjælperen", avatar: av("hjaelperen"), isBot: true, nameVerified: false };

const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

const can = { react: true, quote: true, delete: false, edit: false };
let nextId = 1000;

function msg(conversationId: number, author: UserSummary, minAgo: number, text: string, extra: Partial<Message> = {}): Message {
  const mine = author.id === ME.id;
  return {
    id: eid<"message">(nextId++),
    conversationId: eid<"conversation">(conversationId),
    kind: "regular",
    post: null,
    sharedBy: null,
    importedAuthorName: null,
    call: null,
    actionCode: null,
    actionText: null,
    author,
    bodyHtml: null,
    bodyMarkdown: text,
    bodyFormat: 1,
    bodyBlocks: null,
    createdAt: ago(minAgo),
    publishedAt: ago(minAgo),
    updatedAt: ago(minAgo),
    editedAt: null,
    replyToMessageId: null,
    replyTo: null,
    reactions: [],
    attachments: [],
    isMine: mine,
    can: mine ? { react: true, quote: true, delete: true, edit: true } : can,
    ...extra,
  };
}
const r = (emoji: string, count: number, mine = false): MessageReaction => ({ emoji, count, mine, url: null });

const messages = new Map<number, Message[]>();

// 1:1 with Anna — clusters, a reply, reactions, a day break, an edit.
/** A Bunny video attachment: `processing` until the transcode is done, then poster + HLS (a public test stream). */
function fixtureVideo(id: number, status: "processing" | "ready", filename = "fællesspisning.mov"): Attachment {
  const ready = status === "ready";
  return {
    id: eid<"attachment">(id),
    uploadId: eid<"upload">(id),
    kind: "video",
    position: 0,
    status,
    url: null,
    renditions: null,
    posterUrl: ready ? "https://picsum.photos/seed/theta-video/960/540" : null,
    hlsUrl: ready ? "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8" : null,
    durationSeconds: ready ? 596 : null,
    waveform: null,
    unplayable: false,
    filename,
    contentType: "video/quicktime",
    filesize: 0,
    width: ready ? 1920 : null,
    height: ready ? 1080 : null,
    altText: null,
  };
}

/** A picture attachment (picsum, so it differs per seed). */
function fixtureImage(id: number, width: number, height: number): Attachment {
  return {
    id: eid<"attachment">(id),
    uploadId: eid<"upload">(id),
    kind: "image",
    position: 0,
    status: "ready",
    url: `https://picsum.photos/seed/theta-${id}/${width}/${height}`,
    renditions: null,
    posterUrl: null,
    hlsUrl: null,
    durationSeconds: null,
    waveform: null,
    unplayable: false,
    filename: "billede.jpg",
    contentType: "image/jpeg",
    filesize: 0,
    width,
    height,
    altText: null,
  };
}

/** A message whose body links `url`, rendered as the server sends it (the card reads the anchors). */
function linked(author: UserSummary, minAgo: number, text: string, url: string): Message {
  return msg(11, author, minAgo, text ? `${text} ${url}` : url, { bodyHtml: `<p>${text ? `${text} ` : ""}<a href="${url}">${url}</a></p>` });
}

const a: Message[] = [
  msg(11, ANNA, 60 * 26, "Hej! Er du med til fællesspisningen på fredag? 🍲"),
  msg(11, ME, 60 * 26 - 2, "Ja, helt sikkert!"),
  msg(11, ME, 60 * 26 - 2, "Skal jeg tage noget med?", { reactions: [r("👍", 1)] }),
  msg(11, ANNA, 60 * 25, "Måske en salat? Vi er vist 14 i alt"),
  msg(11, ME, 95, "Jeg har købt ind til en stor bulgursalat med granatæble"),
  msg(11, ANNA, 90, "Lyder fantastisk ❤️", { reactions: [r("❤️", 1, true)] }),
  msg(11, ANNA, 89, "Og tusind tak fordi du hjalp med at sætte bordene op sidst"),
  msg(11, ANNA, 89, "Det betød virkelig meget for Karen"),
  msg(11, ANNA, 88, "Her er fra sidst 🎥", { attachments: [fixtureVideo(9001, "ready")] }),
  // A Theta link and an external one, each with its card (OSO-933) — not in the store screenshots.
  ...(STORE_SHOTS ? [] : [linked(ANNA, 87, "Og mit opslag om plantedagen:", `${THETA_URL}/grupper/faelleshaven/opslag/3000`), linked(ME, 86, "Har du set den her?", "https://www.dr.dk/nyheder/indland/cykelstier")]),
  // A post's and an event's link, each drawn as the live card (OSO-1610): its reactions, Kommenter, the answer.
  ...(STORE_SHOTS ? [] : [linked(ANNA, 86, "Har du set Karens opslag?", `https://app.theta.dk${CHAT_CARDS.picture.permalink}`), linked(ME, 86, "Kommer du?", `https://app.theta.dk/begivenheder/${CHAT_CARDS.event.event!.id}`)]),
  // Pictures and a bare link, each joined under its bubble or alone (OSO-936).
  ...(STORE_SHOTS
    ? []
    : [
        msg(11, ME, 85, "Bordene fra sidst", { attachments: [fixtureImage(9101, 1200, 900)] }),
        msg(11, ANNA, 84, "", { attachments: [fixtureImage(9102, 900, 1200)] }),
        // Several in one message: the posts' grid and lightbox (OSO-998), a video among them.
        msg(11, ME, 84, "", { attachments: [fixtureImage(9115, 600, 1500)] }),
        msg(11, ANNA, 84, "", { attachments: [fixtureVideo(9116, "ready")] }),
        // Three tall screenshots: 1 down the left, 2 and 3 stacked on the right (OSO-1007).
        msg(11, ANNA, 84, "", { attachments: [fixtureImage(9117, 600, 1300), fixtureImage(9118, 600, 1300), fixtureImage(9119, 600, 1300)] }),
        msg(11, ME, 84, "To fra opstillingen", { attachments: [fixtureImage(9103, 1200, 900), fixtureImage(9104, 900, 1200)] }),
        msg(11, ANNA, 84, "", { attachments: [fixtureImage(9105, 1200, 900), fixtureImage(9106, 900, 1200), fixtureVideo(9107, "ready"), fixtureImage(9108, 1200, 1200)] }),
        msg(11, ANNA, 84, "Og resten", { attachments: [9109, 9110, 9111, 9112, 9113, 9114].map((id) => fixtureImage(id, 1200, 900)) }),
        linked(ME, 83, "", "https://www.dr.dk/nyheder/indland/cykelstier"),
      ]),
  msg(11, ME, 12, "Selvfølgelig! Vi ses kl. 18 🙌", { editedAt: ago(11) }),
];
a.push(
  msg(11, ANNA, 4, "Perfekt. Kan du også tage lidt ekstra stole med, hvis du har?", {
    replyToMessageId: a[4].id,
    replyTo: { id: a[4].id, author: ME, importedAuthorName: null, excerpt: "Jeg har købt ind til en stor bulgursalat med granatæble", attachmentKind: null },
  }),
);
messages.set(11, a);

// Group chat — names on the first bubble of a cluster, a system line.
const g: Message[] = [
  { ...msg(12, JONAS, 300, ""), kind: "system", actionCode: "renamed_conversation", actionText: "Haveudvalget", bodyMarkdown: null },
  msg(12, JONAS, 299, "Hej alle! Skal vi mødes om plantedagen?"),
  msg(12, MAJA, 240, "God idé. Jeg kan lørdag eller søndag formiddag", { reactions: [r("👍", 2)] }),
  msg(12, PETER, 200, "Søndag passer mig bedst"),
  msg(12, PETER, 199, "Jeg har frø til både bønner og ærter"),
  msg(12, ME, 45, "Søndag kl. 10 i fælleshaven?", { reactions: [r("👍", 3), r("🌱", 1)] }),
  msg(12, MAJA, 30, "Top! Jeg tager kaffe med ☕️"),
];
messages.set(12, g);

// A group DM with the group's bot, which answers only "Kære Hjælperen" — the
// server wraps the greeting in a span (backend/src/lib/markdown.ts).
const greeted = (text: string) => ({ bodyHtml: `<p><span class="theta-bot-address">Kære Hjælperen</span>${text}</p>` });
messages.set(15, [
  msg(15, ANNA, 60 * 24 * 2 + 20, "Kære Hjælperen, hvornår er der fællesspisning?", greeted(", hvornår er der fællesspisning?")),
  msg(15, HJAELPEREN, 60 * 24 * 2 + 19, "Næste fællesspisning er torsdag kl. 18 i fælleshuset."),
  msg(15, KAREN, 60 * 24 * 2 + 10, "Så tager jeg dessert med 🍰"),
  msg(15, ME, 60 * 24 * 2, "Kære Hjælperen! Hvem står for maden?", greeted("! Hvem står for maden?")),
]);

// A group's own chat with its posts and an event as cards (OSO-1610): one with unread comments, the event's,
// an anonymous one (no author anywhere on the message), one with a picture. As the server sends a card: nothing of
// the message's own, `isMine` false also for the post's author.
const card = (conversationId: number, minAgo: number, post: NonNullable<Message["post"]>): Message => ({
  ...msg(conversationId, ANNA, minAgo, ""),
  kind: "post_card",
  post,
  author: null,
  bodyMarkdown: null,
  can: { react: false, quote: false, delete: false, edit: false },
});
messages.set(16, [
  msg(16, JONAS, 60 * 5, "Velkommen i gruppens chat 🌱"),
  card(16, 240, CHAT_CARDS.unread),
  msg(16, MAJA, 200, "Skøn dag i går!"),
  card(16, 120, CHAT_CARDS.event),
  card(16, 90, CHAT_CARDS.anonymous),
  msg(16, ME, 60, "Jeg kommer til arbejdsdagen"),
  card(16, 20, CHAT_CARDS.picture),
]);

// A request from someone new.
messages.set(13, [msg(13, PETER, 180, "Hej Jakob, jeg så dit opslag om cykelværkstedet. Må jeg skrive lidt om det?")]);

const HAVE = { id: eid<"group">(71), slug: "faelleshaven", name: "Fælleshaven" };
const CYKEL = { id: eid<"group">(72), slug: "cykelvaerkstedet", name: "Cykelværkstedet" };
const shared = (group: typeof HAVE, users: UserSummary[]) => ({ group, members: users.map((user) => ({ user, joinedAt: null as string | null })) });

function conv(cid: number, others: UserSummary[], extra: Partial<Conversation> = {}): Conversation {
  const list = messages.get(cid)!;
  const last = list[list.length - 1];
  return {
    id: eid<"conversation">(cid),
    name: null,
    // No server to draw a group's composite here: the first face stands in.
    avatar: (others[0] ?? ME).avatar,
    isGroup: others.length > 1,
    isSelfConversation: others.length === 0,
    group: null,
    createdBy: others[0] ?? null,
    addedBy: null,
    participants: [{ user: ME, isSelf: true }, ...others.map((u) => ({ user: u, isSelf: false }))],
    participantCount: others.length + 1,
    formerParticipants: [],
    deletedParticipantCount: 0,
    sharedGroups: [shared(HAVE, others), ...(others.length === 1 ? [shared(CYKEL, others)] : [])],
    senderContext: null,
    lastMessageAt: last.createdAt,
    lastMessage: { id: last.id, excerpt: last.bodyMarkdown ?? last.actionText ?? "", createdAt: last.createdAt, author: last.author, isMine: last.isMine, attachmentKind: last.attachments[0]?.kind ?? null, actionCode: null },
    state: "accepted",
    isRequest: false,
    muted: false,
    postCardPush: null,
    activeCall: null,
    unreadCount: 0,
    hasUnseenActivity: false,
    lastReadMessageId: last.id,
    preview: false,
    can: { reply: true, accept: false, decline: false, leave: true, mute: true, markRead: true, markUnread: true, addParticipants: others.length > 1, startGroup: others.length === 1, rename: others.length > 1 || !!extra.name, report: true, call: false, inviteLink: others.length > 1, removeParticipants: others.length > 1, join: false },
    ...extra,
  };
}

const conversations = new Map<number, Conversation>([
  [11, conv(11, [ANNA], { unreadCount: 1, lastReadMessageId: a[a.length - 2].id })],
  [12, conv(12, [JONAS, MAJA, PETER], { name: "Haveudvalget" })],
  [13, conv(13, [PETER], { state: "pending", isRequest: true, unreadCount: 1, lastReadMessageId: null, can: { reply: true, accept: true, decline: true, leave: false, mute: false, markRead: true, markUnread: false, addParticipants: false, startGroup: false, rename: false, report: true, call: false, inviteLink: false, removeParticipants: false, join: false } })],
  [14, (() => {
    messages.set(14, [
      // Still with "Bunny": held back from Maja, shown only to its author.
      msg(14, ME, 60 * 24 * 3 + 30, "Traileren, som lovet", { publishedAt: null, attachments: [fixtureVideo(9002, "processing", "trailer.mov")] }),
      msg(14, MAJA, 60 * 24 * 3, "Tak for lån af trailer!"),
      msg(14, ME, 60 * 24 * 3 - 5, "Selv tak 😊"),
    ]);
    return conv(14, [MAJA], { muted: true });
  })()],
  [15, conv(15, [ANNA, KAREN, HJAELPEREN], { name: "Fællesspisning" })],
  // Fælleshaven's own chat (not in the store screenshots). Its last message is a card: the server's own line,
  // nobody's name in front (`author` null).
  ...(STORE_SHOTS
    ? []
    : [[16, (() => {
        const base = conv(16, [ANNA, JONAS, MAJA], { name: "Fælleshaven", group: HAVE, postCardPush: true, unreadCount: 1 });
        return { ...base, lastReadMessageId: messages.get(16)![5].id, lastMessage: { ...base.lastMessage!, excerpt: "Karen lavede et opslag: Artiklen om de nye cykelstier langs haven", author: null, isMine: false } };
      })()] as [number, Conversation]]),
]);

function refresh(id: number) {
  const c = conversations.get(id)!;
  const list = messages.get(id)!;
  const last = list[list.length - 1];
  conversations.set(id, {
    ...c,
    lastMessageAt: last.createdAt,
    lastMessage: { id: last.id, excerpt: last.bodyMarkdown ?? "", createdAt: last.createdAt, author: last.author, isMine: last.isMine, attachmentKind: last.attachments[0]?.kind ?? null, actionCode: null },
  });
}

const ok = (data: unknown, extra: object = {}): ApiResponse => ({ status: 200, body: { data, meta: { pollAfterMs: 5000 }, ...extra } });

export function handle({ method, path, query, body }: ApiRequest): ApiResponse {
  // Read-only until verified (OSO-1577), when the fixture account is: before any handler, as the server's gate.
  const refused = fixtureGate({ method, path });
  if (refused) return refused;
  const b = (body ?? {}) as Record<string, unknown>;
  let m: RegExpMatchArray | null;
  if (method === "GET" && path === "/conversations") {
    // Ulæste and the name search (OSO-1280), as the server filters them.
    const q = String(query?.q ?? "").toLowerCase();
    const list = [...conversations.values()]
      .filter((c) => !query?.state || c.state === query.state)
      .filter((c) => query?.unreadOnly !== "true" || c.unreadCount > 0 || c.hasUnseenActivity)
      .filter((c) => !q || [c.name ?? "", ...c.participants.filter((p) => !p.isSelf).map((p) => p.user.name ?? "")].some((s) => s.toLowerCase().includes(q)))
      .sort((x, y) => y.lastMessageAt.localeCompare(x.lastMessageAt));
    return ok(list);
  }
  if ((m = path.match(/^\/conversations\/(\d+)$/)) && method === "GET") return ok(conversations.get(+m[1]));
  if ((m = path.match(/^\/conversations\/(\d+)$/)) && method === "PATCH") {
    const c = conversations.get(+m[1])!;
    conversations.set(c.id, { ...c, name: typeof b.name === "string" && b.name.trim() ? b.name.trim() : null });
    return ok(conversations.get(c.id));
  }
  // The group's own chat, for Faner's two switches (OSO-1610).
  if (method === "GET" && /^\/groups\/(faelleshaven|71)\/chat$/.test(path) && conversations.has(16)) return ok({ conversationId: 16, can: { create: false } });
  if (method === "GET" && (m = path.match(/^\/groups\/(\d+)\/emojis$/))) {
    return ok(+m[1] === HAVE.id ? [
      { id: 1, shortcode: "tomat", url: "https://em-content.zobj.net/source/apple/391/tomato_1f345.png" },
      { id: 2, shortcode: "spade", url: "https://em-content.zobj.net/source/apple/391/shovel_1fa8f.png" },
    ] : []);
  }
  if (method === "GET" && path === "/me/emoji-frequencies") return ok([{ emoji: "❤️", url: null, count: 9 }, { emoji: "😂", url: null, count: 6 }, { emoji: "🙌", url: null, count: 4 }, { emoji: "tomat", url: "https://em-content.zobj.net/source/apple/391/tomato_1f345.png", count: 2 }]);
  if (method === "GET" && path === "/users") {
    const q = String(query?.q ?? "").toLowerCase();
    const shared = (i: number) => (i % 2 ? { groups: [HAVE], total: 1 } : { groups: [HAVE, CYKEL], total: 3 });
    return ok([ANNA, JONAS, MAJA, PETER, KAREN].map((u, i) => ({ ...u, sharedGroups: shared(i) })).filter((u) => (u.name ?? "").toLowerCase().includes(q)), { page: {} });
  }
  if (method === "GET" && (m = path.match(/^\/users\/(\d+)\/messaging$/))) {
    const uid = +m[1];
    const existing = [...conversations.values()].find((c) => !c.isGroup && c.participants.some((p) => p.user.id === uid));
    return ok({ canMessage: true, reason: null, conversationId: existing?.id ?? null, isRequest: existing?.isRequest ?? null, leftConversationId: null, firstMessageIsRequest: !existing, recipientReadOnly: uid === PETER.id && globalThis.localStorage?.getItem("theta_fixture_verification") === "enforced" });
  }
  if (method === "POST" && path === "/conversations") {
    const ids = b.recipientUserIds as number[];
    const users = [ANNA, JONAS, MAJA, PETER, KAREN].filter((u) => ids.includes(u.id));
    const id = 100 + conversations.size;
    messages.set(id, [msg(id, ME, 0, String(b.bodyMarkdown))]);
    conversations.set(id, conv(id, users));
    return { status: 201, body: { data: conversations.get(id), meta: {} } };
  }
  if (method === "POST" && (m = path.match(/^\/conversations\/(\d+)\/participants$/))) {
    const c = conversations.get(+m[1])!;
    const ids = b.userIds as number[];
    const others = [...c.participants.filter((p) => !p.isSelf).map((p) => p.user), ...[ANNA, JONAS, MAJA, PETER, KAREN].filter((u) => ids.includes(u.id))];
    const grown = conv(c.id, others);
    conversations.set(c.id, { ...c, participants: grown.participants, participantCount: grown.participantCount, isGroup: grown.isGroup, sharedGroups: grown.sharedGroups });
    return ok(conversations.get(c.id));
  }
  if (method === "GET" && (m = path.match(/^\/conversations\/(\d+)\/report-targets$/))) {
    const user = [ANNA, JONAS, MAJA, PETER].find((u) => u.id === Number(query?.userId)) ?? ANNA;
    return ok({ user, groups: [HAVE, CYKEL], toStaff: false, alreadyReported: false, alreadyReportedIllegal: false, can: { report: true, reportIllegal: true } });
  }
  if (method === "POST" && (m = path.match(/^\/conversations\/(\d+)\/reports$/))) return { status: 201, body: { data: { blocked: !!b.block, declined: false }, meta: {} } };
  if ((m = path.match(/^\/conversations\/(\d+)\/messages$/))) {
    const id = +m[1];
    const list = messages.get(id) ?? [];
    if (method === "POST") {
      const replyId = b.replyToMessageId as number | undefined;
      const quoted = replyId ? list.find((x) => x.id === replyId) : undefined;
      const attached = ((b.attachments as { uploadId: number }[] | undefined) ?? []).map((a, i) => {
        const f = uploads.get(a.uploadId);
        if (f?.type.startsWith("video/")) return { ...fixtureVideo(a.uploadId, "processing", f.name), position: i };
        return {
          id: eid<"attachment">(a.uploadId),
          uploadId: eid<"upload">(a.uploadId),
          kind: f?.type.startsWith("image/") ? "image" : "file",
          position: i,
          status: "ready",
          url: f?.uri ?? null,
          renditions: null,
          posterUrl: null,
          hlsUrl: null,
          durationSeconds: null,
          waveform: null,
          unplayable: false,
          filename: f?.name ?? `fil-${i}`,
          contentType: f?.type ?? null,
          filesize: 0,
          width: null,
          height: null,
        } as Attachment;
      });
      const created = msg(id, ME, 0, String(b.bodyMarkdown), {
        attachments: attached,
        ...(quoted ? { replyToMessageId: quoted.id, replyTo: { id: quoted.id, author: quoted.author, importedAuthorName: quoted.importedAuthorName ?? null, excerpt: quoted.bodyMarkdown ?? "", attachmentKind: quoted.attachments[0]?.kind ?? null } } : {}),
      });
      // A video holds the message back, seen only by its author, until "Bunny" is done.
      const video = created.attachments.find((x) => x.kind === "video");
      if (video) {
        created.publishedAt = null;
        setTimeout(() => {
          const i = list.findIndex((x) => x.id === created.id);
          if (i >= 0) {
            list[i] = { ...created, publishedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), attachments: created.attachments.map((x) => (x.kind === "video" ? { ...fixtureVideo(x.uploadId, "ready", x.filename), id: x.id, position: x.position } : x)) };
            refresh(id);
          }
        }, 6000);
      }
      list.push(created);
      refresh(id);
      return { status: 201, body: { data: created, meta: {} } };
    }
    const limit = Number(query?.limit ?? 50);
    let rows = list;
    if (query?.after) rows = list.filter((x) => x.id > Number(query.after)).slice(0, limit);
    else if (query?.before) rows = list.filter((x) => x.id < Number(query.before)).slice(-limit);
    else rows = list.slice(-limit);
    return ok(rows);
  }
  if ((m = path.match(/^\/messages\/(\d+)\/reactions\/(.+)$/))) {
    const found = [...messages.values()].flat().find((x) => x.id === +m![1])!;
    const emoji = decodeURIComponent(m[2]);
    const existing = found.reactions.find((x) => x.emoji === emoji);
    if (method === "PUT" && !existing?.mine) {
      if (existing) Object.assign(existing, { count: existing.count + 1, mine: true });
      else found.reactions.push(r(emoji, 1, true));
    } else if (method === "DELETE" && existing?.mine) {
      existing.count -= 1;
      existing.mine = false;
      found.reactions = found.reactions.filter((x) => x.count > 0);
    }
    return ok({ messageId: found.id, reactions: found.reactions });
  }
  if ((m = path.match(/^\/messages\/(\d+)\/reactions$/))) {
    const found = [...messages.values()].flat().find((x) => x.id === +m![1])!;
    const people = [ANNA, JONAS, MAJA, PETER];
    const rows = found.reactions.flatMap((x) =>
      Array.from({ length: x.count }, (_, i) => ({ user: x.mine && i === 0 ? ME : people[i % people.length], emoji: x.emoji, url: null })),
    );
    return ok(rows, { page: {} });
  }
  if ((m = path.match(/^\/messages\/(\d+)$/))) {
    const target = +m[1];
    for (const [cid, list] of messages) {
      const i = list.findIndex((x) => x.id === target);
      if (i < 0) continue;
      if (method === "DELETE") {
        list.splice(i, 1);
        refresh(cid);
        return { status: 204, body: null };
      }
      list[i] = { ...list[i], bodyMarkdown: String(b.bodyMarkdown), editedAt: new Date().toISOString() };
      return ok(list[i]);
    }
  }
  if ((m = path.match(/^\/conversations\/(\d+)\/(read|unread|participation|accept|decline|leave)$/))) {
    const id = +m[1];
    const c = conversations.get(id)!;
    const action = m[2];
    if (action === "read") conversations.set(id, { ...c, unreadCount: 0, lastReadMessageId: c.lastMessage?.id ?? null });
    if (action === "unread") {
      // `fromMessageId` (OSO-1135): that message and everything after it, as the server does.
      const list = messages.get(id) ?? [];
      const i = list.findIndex((x) => x.id === b.fromMessageId);
      conversations.set(id, i < 0 ? { ...c, unreadCount: 1 } : { ...c, unreadCount: list.slice(i).filter((x) => !x.isMine).length, lastReadMessageId: list[i - 1]?.id ?? null });
    }
    // Either key or both; an absent one is left as it is (OSO-1610).
    if (action === "participation") conversations.set(id, { ...c, ...("muted" in b ? { muted: !!b.muted, mutedUntil: (b.mutedUntil as string | undefined) ?? null } : {}), ...("postCardPush" in b ? { postCardPush: !!b.postCardPush } : {}) });
    if (action === "accept") conversations.set(id, { ...c, state: "accepted", isRequest: false, can: { ...c.can, accept: false, decline: false, mute: true, leave: true } });
    if (action === "decline" || action === "leave") conversations.delete(id);
    return ok({ unreadCount: conversations.get(id)?.unreadCount ?? 0 });
  }
  return askAreas({ method, path, query, body }) ?? { status: 404, body: { title: "not in fixtures", path } };
}

/** The areas from `from` on, in turn; the first that answers wins. */
function askAreas(req: ApiRequest, from = 0): ApiResponse | null {
  for (const next of AREAS.slice(from)) {
    const res = next(req);
    if (res) return res;
  }
  return null;
}

/**
 * Each area's own fixture server, asked in turn after the DM calls above; the
 * first that answers wins. One entry per area, so a new area adds a line.
 */
const AREAS: ((req: ApiRequest) => ApiResponse | null | undefined)[] = [
  // First, because it lays an admin's saved settings over a group document
  // another area answers (the queues' counts, the emoji policy): it asks the
  // areas after it for that document, and answers nothing it does not own.
  (req) => handleAdminSettingsRequest(req, (r) => askAreas(r, 1)),
  handleAdminRequest,
  handleSettingsRequest,
  handleTabRequest,
  handleComposeRequest,
  handleProfileRequest,
  handlePostRequest,
  handleNotificationRequest,
  handleNewsRequest,
];

/** Preview uploads: remembered by id so a sent message can show them. */
const uploads = new Map<number, { uri: string; name: string; type: string }>();
let uploadSeq = 5000;

export const fixtureTransport: Transport = {
  request: (req) => new Promise((ok) => setTimeout(() => ok(handle(req)), 120)),
  uploadVideo: (file, scope, onProgress) => fixtureTransport.upload(file, scope, onProgress).then((r) => {
    const data = (r.body as { data: Record<string, unknown> }).data;
    return { ...r, body: { data: { ...data, status: "processing" }, meta: {} } };
  }),
  upload: (file, _scope, onProgress) =>
    new Promise((ok) => {
      let p = 0;
      const tick = setInterval(() => {
        p += 0.25;
        onProgress?.(Math.min(p, 1), "uploading");
        if (p >= 1) {
          clearInterval(tick);
          const id = uploadSeq++;
          uploads.set(id, file);
          ok({ status: 201, body: { data: { id, filename: file.name, contentType: file.type, filesize: 0, width: null, height: null }, meta: {} } });
        }
      }, 150);
    }),
};
