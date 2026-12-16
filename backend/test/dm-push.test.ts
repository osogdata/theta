import { localDisplayName } from "../src/modules/users/display-name.ts";
import { describe, expect, it } from "vitest";
import { withLocale } from "../src/lib/i18n.ts";
import { appUrl } from "../src/modules/mail/templates.ts";
import {
  chatSenderId,
  conversationTitle,
  dmPushPayload,
  forIphone,
  groupSenderId,
  type DmPushFacts,
  type TitleConversation,
} from "../src/modules/notifications/dm-push.ts";
import { buildPushPayload, type NotificationLike } from "../src/modules/notifications/payload.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";

/**
 * OSO-950: the 1016 push as a messenger shows it. Pure — the facts the push
 * job reads are handed in — so every arm of the contract OSO-951's
 * notification extensions consume is pinned here without a database.
 */

const seat = (name: string | null, isSelf = false) => ({ user: { name }, isSelf });
const ME = seat("Anna Andersen", true);

describe("conversationTitle — the app's inbox title, from the recipient's side", () => {
  const titled = (c: Partial<TitleConversation>, locale: "da" | "en" | "kl" = "da") =>
    withLocale(locale, () => conversationTitle({ name: null, participants: [ME], ...c }));

  it("is the name when somebody gave it one", () => {
    expect(titled({ name: "Haveholdet", participants: [ME, seat("Jonas Lund")] })).toBe("Haveholdet");
  });

  it("is the other person's full name in a 1:1, never the recipient's own", () => {
    expect(titled({ participants: [ME, seat("Mette Hansen")] })).toBe("Mette Hansen");
  });

  it("is up to three first names, then +N", () => {
    expect(titled({ participants: [ME, seat("Søren Kirk"), seat("Mette Hansen")] })).toBe("Søren, Mette");
    expect(
      titled({ participants: [ME, seat("Søren Kirk"), seat("Mette Hansen"), seat("Jonas Lund")] }),
    ).toBe("Søren, Mette, Jonas");
    expect(
      titled({
        participants: [ME, seat("Søren Kirk"), seat("Mette Hansen"), seat("Jonas Lund"), seat("Aisha Karimi"), seat("Peter Holm")],
      }),
    ).toBe("Søren, Mette, Jonas +2");
  });

  it("names whoever left once nobody else is here", () => {
    expect(titled({ participants: [ME], formerParticipants: [seat("Bo Bendtsen")] })).toBe("Bo Bendtsen");
  });

  it("keeps to the people still here while there are any", () => {
    expect(
      titled({ participants: [ME, seat("Carla Carlsen")], formerParticipants: [seat("Bo Bendtsen")] }),
    ).toBe("Carla Carlsen");
  });

  it("says 'only you' with nobody else, in the reader's language", () => {
    expect(titled({})).toBe("Kun dig");
    expect(titled({}, "en")).toBe("Only you");
    expect(titled({}, "kl")).toBe("Illit kisivit");
  });

  it("labels a nameless person as the app does", () => {
    expect(titled({ participants: [ME, seat(null)] })).toBe("Ukendt");
    expect(titled({ participants: [ME, seat(null), seat("Mette Hansen")] }, "en")).toBe("Unknown, Mette");
  });
});

/* -------------------------------------------------------------------------- */

const dm = (data: Record<string, unknown>): NotificationLike => ({
  id: 99120,
  notificationType: NOTIFICATION_TYPES.directMessage,
  rootPostId: null,
  postId: null,
  groupId: null,
  data: { display_name: "Jonas Lund", conversation_id: 4182, ...data },
});

const JONAS: DmPushFacts["sender"] = { id: 311, name: "Jonas Lund", avatarUploadId: 5501 };
const SENT = new Date("2026-10-08T17:04:00.000Z");

function facts(conversation: Partial<DmPushFacts["conversation"]>, sender = JONAS): DmPushFacts {
  return {
    conversation: {
      id: 4182,
      isGroup: false,
      name: null,
      participants: [ME, seat(sender.name)],
      avatar: { large: "/api/v1/media/5501/s256" },
      ...conversation,
    },
    sender,
    sentAt: SENT,
  };
}

const build = (n: NotificationLike, f: DmPushFacts | null, locale: "da" | "en" | "kl" = "da") =>
  withLocale(locale, () => dmPushPayload(buildPushPayload(n), n.data, f));

const COMPOSITE = "/api/v1/media/group-avatars/5501/A.3/256.png?sig=k1.test";

const HAVEHOLDET = {
  name: "Haveholdet",
  isGroup: true,
  avatar: { large: COMPOSITE },
  participants: [ME, seat("Jonas Lund"), seat("Aisha Karimi")],
};

describe("dmPushPayload", () => {
  const avatar = `${appUrl()}/api/v1/media/5501/s256`;

  it("a 1:1 message: the person as the title, the message as the body", () => {
    const payload = build(dm({ excerpt: "Vi mangler en skovl" }), facts({}));
    expect(payload).toMatchObject({
      title: "Jonas Lund",
      body: "Vi mangler en skovl",
      icon: avatar,
      threadId: "dm-4182",
      mutableContent: true,
      data: {
        url: "/beskeder/4182",
        notification_id: 99120,
        comm: {
          v: 1,
          kind: "message",
          conversationId: 4182,
          isGroup: false,
          title: "Jonas Lund",
          text: "Vi mangler en skovl",
          sentAt: "2026-10-08T17:04:00.000Z",
          sender: { id: 311, name: "Jonas Lund", avatar },
          conversationAvatar: avatar,
        },
      },
    });
  });

  it("a named group: the name as the title, the sender's first name before the line", () => {
    const payload = build(dm({ excerpt: "Vi mangler en skovl", is_group: true }), facts(HAVEHOLDET));
    expect(payload.title).toBe("Haveholdet");
    expect(payload.body).toBe("Jonas: Vi mangler en skovl");
    expect(payload.data.comm).toMatchObject({ isGroup: true, title: "Haveholdet", text: "Vi mangler en skovl" });
    // The group's face is the inbox's per-viewer composite, not the sender (OSO-949).
    expect(payload.data.comm?.conversationAvatar).toBe(`${appUrl()}${COMPOSITE}`);
  });

  it("an unnamed group: first names and +N, as the inbox has it", () => {
    const payload = build(
      dm({ excerpt: "Jeg kan godt tage nøglen med" }),
      facts({
        isGroup: true,
        participants: [ME, seat("Søren Kirk"), seat("Mette Hansen"), seat("Jonas Lund"), seat("Aisha Karimi"), seat("Peter Holm")],
      }),
    );
    expect(payload.title).toBe("Søren, Mette, Jonas +2");
    expect(payload.data.comm?.title).toBe("Søren, Mette, Jonas +2");
    expect(payload.body).toBe("Jonas: Jeg kan godt tage nøglen med");
  });

  it("a message with no text still says something", () => {
    expect(build(dm({ excerpt: "" }), facts({})).body).toBe("Sendte en besked");
  });

  it("a nameless sender is named in the reader's language", () => {
    const nameless = { id: 42, name: null, avatarUploadId: null };
    const payload = build(dm({ excerpt: "Hi" }), facts(HAVEHOLDET, nameless), "en");
    const label = withLocale("en", () => localDisplayName(nameless));
    expect(label).not.toBe("Bruger 42");
    expect(payload.data.comm?.sender.name).toBe(label);
  });

  it("a reaction in a 1:1 quotes the message it is on, under the person's face", () => {
    const payload = build(dm({ reaction: "👍", message_id: 12, excerpt: "Vi ses på lørdag" }), facts({}));
    expect(payload).toMatchObject({ title: "Jonas Lund", body: "👍 → Vi ses på lørdag" });
    expect(payload.data.comm).toMatchObject({
      kind: "reaction",
      isGroup: false,
      text: "👍 → Vi ses på lørdag",
      sender: { id: 311, name: "Jonas Lund" },
    });
    // A row written before the quote was stored.
    expect(build(dm({ reaction: "👍" }), facts({})).body).toBe("Reagerede med 👍 på din besked");
    expect(build(dm({ reaction: "👍", excerpt: "Hej" }), facts({}), "en").body).toBe("👍 → Hej");
  });

  /**
   * OSO-1177: the chat alone on top, who reacted in the line. iOS would head
   * a group communication notification with the sender AND the chat, so it
   * goes as a 1:1 "from" the chat with the reactor's face — as `activity`,
   * which Android's messenger drawing leaves alone.
   */
  it("a reaction in a group chat: the whole sentence as the body, the group conversation kept for Android", () => {
    const payload = build(dm({ reaction: "😂", message_id: 12, excerpt: "Vi ses på lørdag" }), facts(HAVEHOLDET));
    expect(payload).toMatchObject({
      title: "Haveholdet",
      body: "Jonas: 😂 → Vi ses på lørdag",
      threadId: "dm-4182",
      mutableContent: true,
    });
    // What Android's messaging service draws, on Beskeder, as before.
    expect(payload.data.comm).toMatchObject({
      kind: "reaction",
      isGroup: true,
      text: "😂 → Vi ses på lørdag",
      sender: { id: 311, name: "Jonas Lund" },
    });
    expect(build(dm({ reaction: "😂" }), facts(HAVEHOLDET), "en").body).toBe("Jonas reacted 😂 to your message");
    expect(build(dm({ reaction: "😂", excerpt: "Aap" }), facts(HAVEHOLDET), "kl").body).toBe("Jonas: 😂 → Aap");
    // A nameless account has no first name to cut its label to.
    const nameless = build(dm({ reaction: "😂" }), facts(HAVEHOLDET, { id: 42, name: null, avatarUploadId: null }), "en");
    expect(nameless.body).toBe("User 42 reacted 😂 to your message");
    const namelessQuoted = build(dm({ reaction: "😂", excerpt: "Hej" }), facts(HAVEHOLDET, { id: 42, name: null, avatarUploadId: null }), "en");
    expect(namelessQuoted.body).toBe("User 42: 😂 → Hej");
  });

  /**
   * OSO-1177: an iPhone heads a group message with the sender over the chat,
   * so it gets the reaction as a 1:1 "from" the chat: never the reactor's
   * handle under the chat's name, which iOS would remember for Suggestions.
   */
  it("forIphone: a group chat's reaction comes from the chat, with the reactor's face", () => {
    const payload = build(dm({ reaction: "😂", message_id: 12, excerpt: "Vi ses på lørdag" }), facts(HAVEHOLDET));
    const iphone = forIphone(payload);
    expect(iphone).toMatchObject({ title: "Haveholdet", body: payload.body, threadId: "dm-4182" });
    expect(iphone.data.comm).toEqual({
      ...payload.data.comm,
      isGroup: false,
      text: "Jonas: 😂 → Vi ses på lørdag",
      sender: { id: chatSenderId(4182), name: "Haveholdet", avatar },
    });
    expect(chatSenderId(4182)).toBe(-1_000_000_000_004_182);
  });

  it("forIphone clips a long chat name as a sender's, as the activity path does", () => {
    const long = "Haveholdet på Søndergade og omegn, med venner, naboer og alle deres børn";
    const iphone = forIphone(build(dm({ reaction: "😂" }), facts({ ...HAVEHOLDET, name: long })));
    expect(Array.from(iphone.data.comm!.sender.name)).toHaveLength(64);
    expect(iphone.data.comm!.sender.name.endsWith("…")).toBe(true);
  });

  it("forIphone leaves everything else alone", () => {
    for (const payload of [
      build(dm({ reaction: "😂", excerpt: "Hej" }), facts({})),
      build(dm({ excerpt: "Hej" }), facts(HAVEHOLDET)),
      build(dm({ reaction: "😂", gated: true }), facts(HAVEHOLDET)),
    ]) {
      expect(forIphone(payload)).toBe(payload);
    }
  });

  it("a group's and a chat's sender ids never meet each other or a user's", () => {
    // Every id is drawn from 10^14 to 10^15 (drizzle/0076), per table.
    const [low, high] = [100_000_000_000_000, 999_999_999_999_999];
    expect(groupSenderId(high)).toBeGreaterThan(chatSenderId(low));
    expect(groupSenderId(low)).toBeLessThan(0);
    expect(Number.isSafeInteger(chatSenderId(high))).toBe(true);
  });

  it("a message in a group chat is still the sender's, under the chat", () => {
    const payload = build(dm({ excerpt: "Vi ses på lørdag" }), facts(HAVEHOLDET));
    expect(payload.body).toBe("Jonas: Vi ses på lørdag");
    expect(payload.data.comm).toMatchObject({ kind: "message", isGroup: true, sender: { name: "Jonas Lund" } });
  });

  it("an add names who added you", () => {
    const payload = build(dm({ added: true, excerpt: "" }), facts(HAVEHOLDET));
    expect(payload.title).toBe("Haveholdet");
    expect(payload.body).toBe("Jonas tilføjede dig til samtalen");
    expect(payload.data.comm?.kind).toBe("added");
    // Under the face the name is drawn by the phone, so the line does not repeat it.
    expect(payload.data.comm?.text).toBe("Tilføjede dig til samtalen");
  });

  it("added by a stranger is gated: the plain sentence, no comm, no face", () => {
    const payload = build(dm({ added: true, gated: true, excerpt: "" }), facts(HAVEHOLDET));
    expect(payload.title).toBe("Jonas Lund");
    expect(payload.body).toBe("Jonas tilføjede dig til samtalen");
    expect(payload.data.comm).toBeUndefined();
    expect(payload.mutableContent).toBeUndefined();
  });

  it("a nameless stranger is named in the reader's language", () => {
    const payload = build(dm({ gated: true, display_name: "Bruger 42" }), null, "en");
    expect(payload.title).toBe("User 42");
  });

  it("a gated request: the name and nothing else — no comm, no face, no text", () => {
    const payload = build(dm({ gated: true, excerpt: "" }), facts({}));
    expect(payload.title).toBe("Jonas Lund");
    expect(payload.body).toBe("Vil gerne skrive med dig");
    expect(payload.icon).toBe("/icon-192.png");
    expect(payload.data.comm).toBeUndefined();
    expect(payload.mutableContent).toBeUndefined();
    expect(build(dm({ gated: true }), null, "en").body).toBe("Wants to message you");
    expect(build(dm({ gated: true }), null, "kl").body).toBe("Allaffigerusuppaatit");
  });

  it("without facts it is the plain push it always was, grouped by conversation", () => {
    const n = dm({ excerpt: "Hej" });
    const payload = build(n, null);
    expect(payload).toEqual({ ...buildPushPayload(n), threadId: "dm-4182" });
    expect(payload.title).toBe("Jonas Lund sendte dig en besked");
  });

  /**
   * ONE OS NOTIFICATION PER CHAT (OSO-1057): the web tag is the conversation's,
   * so the newest message replaces the one before it instead of stacking.
   */
  it("shares one web tag per conversation, and a different chat gets its own", () => {
    const first = build(dm({ excerpt: "Hej" }), facts({}));
    const second = build({ ...dm({ excerpt: "Er du der?" }), id: 99121 }, facts({}));
    const other = build({ ...dm({ excerpt: "Hej", conversation_id: 5000 }), id: 99122 }, null);
    expect(first.tag).toBe("theta-dm-4182");
    expect(second.tag).toBe(first.tag);
    expect(second.data.notification_id).toBe(99121);
    expect(other.tag).toBe("theta-dm-5000");
  });

  it("leaves every other push without a post its own tag", () => {
    const n = { ...dm({}), notificationType: NOTIFICATION_TYPES.membershipApproved };
    expect(buildPushPayload(n).tag).toBe("theta-notif-99120");
  });

  it("a letter avatar is absolute too", () => {
    const payload = build(dm({ excerpt: "Hej" }), facts({}, { id: 312, name: "Peter Holm", avatarUploadId: null }));
    expect(payload.data.comm?.sender.avatar).toMatch(new RegExp(`^${appUrl()}/api/v1/media/letter-avatars/.+/256\\.png$`));
  });

  /** APNs and FCM refuse more than 4096 bytes, and the title travels twice. */
  it("stays well under 4 KB with a long message and long names", () => {
    const long = "Æøå🎉".repeat(200);
    const payload = build(
      dm({ excerpt: "😀".repeat(100) }),
      facts(
        {
          isGroup: true,
          name: "🌱".repeat(80),
          participants: [ME, seat(long), seat(long), seat(long), seat(long)],
        },
        { id: 311, name: long, avatarUploadId: 5501 },
      ),
    );
    const expo = {
      to: "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]",
      title: payload.title,
      body: payload.body,
      sound: "default",
      badge: 999,
      data: payload.data,
      threadId: payload.threadId,
      mutableContent: true,
      channelId: "default",
      priority: "high",
    };
    expect(Buffer.byteLength(JSON.stringify(expo))).toBeLessThan(3000);
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThan(3000);
  });
});

describe("dmPushPayload — someone left or came back (2026-10-21)", () => {
  it("says so, never \"Sendte en besked\"", () => {
    const left = build(dm({ conversation_id: 4182, display_name: "Jonas Lund", excerpt: "", membership: "left", is_group: false }), facts({}));
    expect(left.body).toBe("Jonas forlod jeres samtale");
    expect(left.data.comm?.text).toBe("Jonas forlod jeres samtale");
    const back = build(
      dm({ conversation_id: 4182, display_name: "Jonas Lund", excerpt: "", membership: "rejoined", is_group: true }),
      facts({ isGroup: true }),
    );
    expect(back.body).toBe("Jonas kom tilbage til jeres gruppesamtale");
  });

  it("a group call started (OSO-1655) says so", () => {
    const started = build(
      dm({ conversation_id: 4182, display_name: "Jonas Lund", excerpt: "", call_started: "video", is_group: true }),
      facts({ isGroup: true }),
    );
    expect(started.body).toBe("Jonas startede et opkald");
    expect(started.data.comm?.text).toBe("Jonas startede et opkald");
  });

  it("a missed call (OSO-1655) says so under the caller's name", () => {
    const audio = build(
      dm({ conversation_id: 4182, display_name: "Jonas Lund", excerpt: "", missed_call: "audio", is_group: false }),
      facts({}),
    );
    expect(audio.body).toBe("📞 Mistet taleopkald");
    expect(audio.data.comm?.text).toBe("📞 Mistet taleopkald");
    const video = build(
      dm({ conversation_id: 4182, display_name: "Jonas Lund", excerpt: "", missed_call: "video", is_group: false }),
      facts({}),
    );
    expect(video.body).toBe("📹 Mistet videoopkald");
  });
});
