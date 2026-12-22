import { describe, expect, it } from "vitest";
import { withLocale } from "../src/lib/i18n.ts";
import { appUrl } from "../src/modules/mail/templates.ts";
import {
  ACTIVITY_THREAD,
  activityPushPayload,
  coverKind,
  drawsActivity,
  withCover,
  withoutActivity,
  type ActivityActor,
} from "../src/modules/notifications/activity-push.ts";
import { dmPushPayload, groupSenderId } from "../src/modules/notifications/dm-push.ts";
import { buildPushPayload, type NotificationLike } from "../src/modules/notifications/payload.ts";
import { NOTIFICATION_TYPES } from "../src/modules/notifications/types.ts";

/**
 * OSO-1027: every push about something a person did carries that person's
 * face for the iOS extension — the DM's `comm` contract, drawn as a 1:1 in
 * one shared stack. Pure, so every arm is pinned without a database.
 */

const JONAS: ActivityActor = { id: 311, name: "Jonas Lund", avatarUploadId: 5501 };
const CREATED = new Date("2026-10-13T09:12:00.000Z");

const row = (notificationType: number, data: Record<string, unknown>): NotificationLike & { createdAt: Date } => ({
  id: 99311,
  notificationType,
  rootPostId: 812,
  postId: 813,
  // No stored group name: the person-headed push (OSO-1027). A group's is below (OSO-1177).
  groupId: 7,
  data: { display_name: "Jonas Lund", ...data },
  createdAt: CREATED,
});
const inGroup = (notificationType: number, data: Record<string, unknown>) =>
  row(notificationType, { group: "Vejlaug Søndergade", ...data });

const build = (
  n: NotificationLike & { createdAt: Date },
  actor: ActivityActor | null = JONAS,
  locale: "da" | "en" | "kl" = "da",
) => withLocale(locale, () => activityPushPayload(buildPushPayload(n), n, actor));

const avatar = `${appUrl()}/api/v1/media/5501/s256`;

describe("activityPushPayload", () => {
  it("a comment: the person as the face's title, the sentence without the name, then the comment", () => {
    const n = row(NOTIFICATION_TYPES.reply, { excerpt: "Fedt initiativ, jeg kommer med borde" });
    const payload = build(n);
    expect(payload).toMatchObject({
      // What an old build, the web, or a face that failed shows: unchanged.
      title: "Jonas Lund kommenterede dit opslag",
      body: "Fedt initiativ, jeg kommer med borde",
      icon: avatar,
      mutableContent: true,
      data: {
        notification_id: 99311,
        comm: {
          v: 1,
          kind: "activity",
          conversationId: 0,
          isGroup: false,
          title: "Jonas Lund",
          text: "Kommenterede dit opslag\nFedt initiativ, jeg kommer med borde",
          sentAt: "2026-10-13T09:12:00.000Z",
          sender: { id: 311, name: "Jonas Lund", avatar },
          conversationAvatar: avatar,
        },
      },
    });
    // The stack is the job's to set, on every non-DM push alike (`ACTIVITY_THREAD`).
    expect(payload).not.toHaveProperty("threadId");
  });

  it("a reaction gets the face too (decided 2026-10-13)", () => {
    const payload = build(row(NOTIFICATION_TYPES.reaction, { reaction: "❤️", excerpt: "Loppemarked på lørdag" }));
    expect(payload.data.comm).toMatchObject({
      title: "Jonas Lund",
      text: "Reagerede med ❤️ på din kommentar\nLoppemarked på lørdag",
    });
  });

  it("a letter avatar when there is no photo", () => {
    const payload = build(row(NOTIFICATION_TYPES.groupMention, { excerpt: "Kan du låse op?" }), {
      ...JONAS,
      avatarUploadId: null,
    });
    expect(payload.data.comm?.sender.avatar).toMatch(/\/api\/v1\/media\/letter-avatars\/.+\/256\.png$/);
  });

  it("speaks the reader's language, the nameless label included", () => {
    const en = build(row(NOTIFICATION_TYPES.reply, { excerpt: "Yes" }), JONAS, "en");
    expect(en.data.comm).toMatchObject({ title: "Jonas Lund", text: `${en.title.slice("Jonas Lund ".length).replace(/^./, (c) => c.toUpperCase())}\nYes` });

    const nameless = build(row(NOTIFICATION_TYPES.reply, { display_name: "Bruger 42", excerpt: "Ja" }), { id: 42, name: null, avatarUploadId: null }, "en");
    expect(nameless.data.comm?.title).toBe("User 42");
    expect(nameless.data.comm?.text).not.toMatch(/User 42|Bruger/);
  });

  it("cuts the whole first word in Greenlandic, which puts its case on the name", () => {
    const kl = build(row(NOTIFICATION_TYPES.reply, { excerpt: "Aap" }), JONAS, "kl");
    const line = kl.data.comm!.text.split("\n")[0]!;
    expect(kl.title.startsWith("Jonas Lund")).toBe(true);
    expect(line).not.toMatch(/^[-\s]/);
    expect(line[0]).toBe(line[0]!.toUpperCase());
    expect(kl.title.endsWith(line.slice(1))).toBe(true);
  });

  it("no face without an actor: an anonymous post's author is null by now", () => {
    const n = row(NOTIFICATION_TYPES.reply, { display_name: "Anonym", excerpt: "Hej" });
    const base = buildPushPayload(n);
    expect(build(n, null)).toEqual(base);
  });

  it("no face on moderation, even with an actor (the reporter)", () => {
    for (const type of [
      NOTIFICATION_TYPES.contentFlagged,
      NOTIFICATION_TYPES.pendingApproval,
      NOTIFICATION_TYPES.postRejected,
      NOTIFICATION_TYPES.dmReport,
    ]) {
      const n = row(type, { excerpt: "Billige solbriller" });
      expect(build(n)).toEqual(buildPushPayload(n));
    }
  });

  it("never a direct message: that has its own face and its own stack", () => {
    const n = row(NOTIFICATION_TYPES.directMessage, { conversation_id: 4182, excerpt: "Hej" });
    expect(build(n)).toEqual(buildPushPayload(n));
  });

  it("no face when the sentence does not start with the person", () => {
    const n = row(NOTIFICATION_TYPES.membershipApproved, {});
    expect(build(n)).toEqual(buildPushPayload(n));
  });

  it("an event's second line comes along under the sentence", () => {
    const n = row(NOTIFICATION_TYPES.eventRsvp, { event_title: "Fællesspisning", event_id: 42 });
    const base = { ...buildPushPayload(n), body: "Fællesspisning · Vejlaug Søndergade" };
    const payload = withLocale("da", () => activityPushPayload(base, n, JONAS));
    expect(payload.data.comm?.text).toBe("Deltager i «Fællesspisning»\nFællesspisning · Vejlaug Søndergade");
  });

  it("matches a padded label the way the sentence was rendered with it", () => {
    const payload = build(row(NOTIFICATION_TYPES.reply, { display_name: " Jonas Lund", excerpt: "Hej" }));
    expect(payload.title.startsWith(" Jonas Lund")).toBe(true);
    expect(payload.data.comm?.text).toBe("Kommenterede dit opslag\nHej");
    expect(payload.data.comm?.title).toBe("Jonas Lund");
  });

  it("several people (the summary push, OSO-1271): no face, the whole sentence stays", () => {
    const n = {
      ...row(NOTIFICATION_TYPES.inviteeJoined, { display_name: "Ada" }),
      otherActorCount: 4,
      otherActorNames: ["Bo Holm", "Carl Berg"],
    };
    const payload = build(n, { id: 41, name: "Ada", avatarUploadId: null });
    expect(payload).toEqual(buildPushPayload(n));
    expect(payload.title).toBe("Ada, Bo, Carl og 2 andre kom på Theta via dine invitationer");
    expect(payload.data.comm).toBeUndefined();
  });

  it("a sentence with nothing after the name gets a face with no body line", () => {
    const n = row(NOTIFICATION_TYPES.reply, { excerpt: "" });
    const base = { ...buildPushPayload(n), body: "" };
    const payload = withLocale("da", () => activityPushPayload(base, n, JONAS));
    expect(payload.data.comm?.text).toBe("Kommenterede dit opslag");
  });
});

/**
 * OSO-1177: in a group, the group alone on top and the person in the line.
 * iOS heads a communication notification with its sender's name, so the
 * "sender" is called after the group and keeps the actor's face.
 */
describe("activityPushPayload in a group", () => {
  it("a reaction: the group as the heading, the first name in the line, the face kept", () => {
    const payload = build(inGroup(NOTIFICATION_TYPES.reaction, { reaction: "😂", excerpt: "Loppemarked på lørdag" }));
    const body = "Jonas reagerede med 😂 på din kommentar\nLoppemarked på lørdag";
    expect(payload).toMatchObject({ title: "Vejlaug Søndergade", body, icon: avatar, mutableContent: true });
    expect(payload.data.comm).toEqual({
      v: 1,
      kind: "activity",
      conversationId: 0,
      isGroup: false,
      title: "Vejlaug Søndergade",
      text: body,
      sentAt: CREATED.toISOString(),
      // From the group, never the actor's handle under its name (iOS remembers who it was shown).
      sender: { id: groupSenderId(7), name: "Vejlaug Søndergade", avatar },
      conversationAvatar: avatar,
    });
    // A device that cannot draw the face gets the same two lines.
    expect(withoutActivity(payload)).toMatchObject({ title: "Vejlaug Søndergade", body });
  });

  it("does not name the group twice: not in the sentence, not as the second line", () => {
    const post = build(inGroup(NOTIFICATION_TYPES.postCreated, { excerpt: "Hej alle" }));
    expect(post).toMatchObject({ title: "Vejlaug Søndergade", body: "Jonas skrev et nyt opslag\nHej alle" });
    const comment = build(inGroup(NOTIFICATION_TYPES.groupComment, { excerpt: "" }));
    // With no excerpt or heading the plain body falls back to the group's name.
    expect(comment.body).toBe("Jonas kommenterede et opslag");
    // As it stood when stored, padding and all.
    const padded = build(row(NOTIFICATION_TYPES.groupComment, { group: "Vejlaug Søndergade ", excerpt: "" }));
    expect(padded).toMatchObject({ title: "Vejlaug Søndergade", body: "Jonas kommenterede et opslag" });
  });

  it("comments, replies and mentions too", () => {
    for (const type of [NOTIFICATION_TYPES.reply, NOTIFICATION_TYPES.coComment, NOTIFICATION_TYPES.groupMention]) {
      const payload = build(inGroup(type, { excerpt: "Hej" }));
      expect(payload.title).toBe("Vejlaug Søndergade");
      expect(payload.body).toMatch(/^Jonas [a-zæøå]/);
    }
  });

  it("speaks the reader's language; Greenlandic keeps the full name its case ending was put on", () => {
    const en = build(inGroup(NOTIFICATION_TYPES.reaction, { reaction: "😂", excerpt: "Hi" }), JONAS, "en");
    expect(en.body).toBe("Jonas reacted 😂 to your comment\nHi");
    const kl = build(inGroup(NOTIFICATION_TYPES.reply, { excerpt: "Aap" }), JONAS, "kl");
    const plain = build(row(NOTIFICATION_TYPES.reply, { excerpt: "Aap" }), JONAS, "kl");
    expect(kl.title).toBe("Vejlaug Søndergade");
    expect(kl.body).toBe(`${plain.title}\nAap`);
  });

  it("a nameless account keeps its whole label: \"Bruger 42\" has no first name", () => {
    const n = inGroup(NOTIFICATION_TYPES.reply, { display_name: "Bruger 42", excerpt: "Ja" });
    const payload = build(n, { id: 42, name: null, avatarUploadId: null });
    expect(payload.body).toBe("Bruger 42 kommenterede dit opslag\nJa");
  });

  it("a row with the group's name but no id stays the person's: their handle is never named after a group", () => {
    const n = { ...inGroup(NOTIFICATION_TYPES.reply, { excerpt: "Ja" }), groupId: null };
    const payload = build(n);
    expect(payload.title).toBe("Jonas Lund kommenterede dit opslag");
    expect(payload.data.comm?.sender).toMatchObject({ id: 311, name: "Jonas Lund" });
  });

  it("an event keeps its own heading: the person, with event and group in the line", () => {
    const n = inGroup(NOTIFICATION_TYPES.eventRsvp, { event_title: "Fællesspisning", event_id: 42 });
    expect(build(n).data.comm?.title).toBe("Jonas Lund");
  });

  it("no actor, no change: an anonymous post's push says what it said", () => {
    const n = inGroup(NOTIFICATION_TYPES.postCreated, { display_name: "Anonym", excerpt: "Hej" });
    expect(build(n, null)).toEqual(buildPushPayload(n));
  });
});

describe("withoutActivity — what a device that must not see the face gets", () => {
  it("drops the activity face and the extension's wake-up", () => {
    const n = row(NOTIFICATION_TYPES.reply, { excerpt: "Hej" });
    const faced = build(n);
    const plain = withoutActivity(faced);
    expect(plain).not.toHaveProperty("mutableContent");
    expect(plain.data).not.toHaveProperty("comm");
    expect(plain).toMatchObject({ title: faced.title, body: faced.body, data: { url: faced.data.url } });
  });

  it("keeps the stack: Android ignores it, and an old iPhone build shares it", () => {
    const n = row(NOTIFICATION_TYPES.reply, { excerpt: "Hej" });
    const stacked = { ...buildPushPayload(n), threadId: ACTIVITY_THREAD };
    const plain = withoutActivity(withLocale("da", () => activityPushPayload(stacked, n, JONAS)));
    expect(plain.threadId).toBe("dm-0");
  });

  it("is the same object when there is nothing to drop", () => {
    const base = buildPushPayload(row(NOTIFICATION_TYPES.reply, { excerpt: "Hej" }));
    expect(withoutActivity(base)).toBe(base);
  });

  it("leaves a direct message's face alone: Android draws that one", () => {
    const n = {
      ...row(NOTIFICATION_TYPES.directMessage, { conversation_id: 4182, excerpt: "Hej" }),
      rootPostId: null,
      postId: null,
    };
    const dm = withLocale("da", () =>
      dmPushPayload(buildPushPayload(n), n.data, {
        conversation: {
          id: 4182,
          isGroup: false,
          name: null,
          participants: [{ user: { name: "Jonas Lund" }, isSelf: false }],
          avatar: { large: "/api/v1/media/5501/s256" },
        },
        sender: JONAS,
        sentAt: CREATED,
      }),
    );
    expect(withoutActivity(dm)).toBe(dm);
  });
});

/** OSO-1028: the group's or the event's cover, per the v2 table, and who may see it. */
describe("covers", () => {
  const T = NOTIFICATION_TYPES;

  it("picks the cover per type, and none for moderation, a failed video, a report or a DM", () => {
    const kinds = Object.fromEntries(Object.entries(T).map(([name, id]) => [name, coverKind(id)]));
    expect(kinds).toEqual({
      reaction: null,
      membershipApproved: "group",
      membershipRequest: "group",
      groupMention: null,
      reply: null,
      inviteAccepted: "group",
      eventCreated: "event",
      eventEditorAdded: "event",
      eventAttendanceRequested: "event",
      eventAttendanceApproved: "event",
      eventAttendanceDeclined: "event",
      eventReminder: "event",
      eventUpdated: "event",
      eventCancelled: "event",
      eventRsvp: "event",
      eventFull: "event",
      contentFlagged: null,
      postRejected: null,
      coComment: null,
      directMessage: null,
      dmReport: null,
      postCreated: "group",
      groupComment: null,
      inviteReceived: null,
      mediaFailed: null,
      pendingApproval: null,
      eventMention: null,
      inviteeJoined: null,
      // Moderation decisions about you show no cover (OSO-1105).
      membershipSuspended: null,
      membershipSuspensionEnded: null,
      // Contracts §4: a connected app's message has no Theta cover.
      appNotification: null,
      // OSO-1495: bell only, never pushed.
      joinedViaSubGroup: null,
      // OSO-1527: bell only, never pushed.
      groupReportResolved: null,
      // OSO-1595: Theta's verdicts, bell only, never pushed.
      contentRemovedByTheta: null,
      groupContentRemovedByTheta: null,
      contentReportResolved: null,
      // A message from Theta: no group, no cover.
      thetaMessage: null,
      // OSO-1643: a groupless event's discussion; the event's cover, never the host group's.
      eventPost: "event",
      // drizzle/0194: bell only, never pushed.
      groupChatOptIn: null,
      // OSO-2326: from Theta, no group, no cover.
      thetaNews: null,
      // OSO-2339: about a person, no group, no cover.
      contactRequest: null,
      contactAccepted: null,
      // OSO-2342: an invitation to an event, with its cover.
      eventInvitation: "event",
      // To Theta's staff: only the kind of report, no group, no cover.
      staffReport: null,
    });
  });

  const image = { kind: "group" as const, url: "https://app.theta.dk/api/v1/media/9921/cover" };

  it("adds the cover beside the face, and wakes the iPhone's extension for it", () => {
    const faced = build(row(T.postCreated, { excerpt: "Hej" }));
    const covered = withCover(faced, image);
    expect(covered.mutableContent).toBe(true);
    expect(covered.data).toEqual({ ...faced.data, media: { v: 1, image } });
    expect(withCover(faced, null)).toBe(faced);
  });

  it("a cover alone wakes the extension too", () => {
    const base = buildPushPayload(row(T.membershipApproved, {}));
    expect(withCover(base, image)).toMatchObject({ mutableContent: true, data: { media: { v: 1, image } } });
  });

  it("a device that cannot draw it gets the push without face, cover or wake-up", () => {
    const base = buildPushPayload(row(T.membershipApproved, {}));
    expect(withoutActivity(withCover(base, image))).toEqual(base);
    const faced = build(row(T.postCreated, { excerpt: "Hej" }));
    const plain = withoutActivity(withCover(faced, image));
    expect(plain).not.toHaveProperty("mutableContent");
    expect(plain.data).toEqual({ url: faced.data.url, notification_id: faced.data.notification_id });
  });

  it("every iPhone draws it; an Android build only when it registered the capability", () => {
    expect(drawsActivity({ platform: "ios", capabilities: [] })).toBe(true);
    expect(drawsActivity({ platform: "android", capabilities: [] })).toBe(false);
    expect(drawsActivity({ platform: "android", capabilities: ["activity-push"] })).toBe(true);
    expect(drawsActivity({ platform: null, capabilities: [] })).toBe(false);
  });
});
