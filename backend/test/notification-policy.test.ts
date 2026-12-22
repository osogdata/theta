import { describe, expect, it } from "vitest";
import { withLocale } from "../src/lib/i18n.ts";
import { pacePushes } from "../src/modules/notifications/policy.ts";
import { escapeHtml, row } from "../src/modules/mail/index.ts";
import {
  buildDigestEmail,
  buildNotificationEmail,
} from "../src/modules/notifications/email.ts";
import { formatActorNames, notificationHref, renderNotification } from "../src/modules/notifications/render.ts";
import { verifyEmailPreferencesToken } from "../src/modules/notifications/email-token.ts";
import {
  buildPushPayload,
  eventPushLine,
  notificationTitle,
  notificationUrl,
  type NotificationLike,
} from "../src/modules/notifications/payload.ts";
import {
  DEFAULT_PREFERENCES,
  inQuietHours,
  localHour,
  shouldSendEmail,
  shouldSendPush,
  shouldShowInApp,
  wantsNotification,
  type OverrideValues,
  type PreferenceValues,
} from "../src/modules/notifications/policy.ts";
import {
  BELL_TYPES,
  INSTANT_OPT_IN_TYPES,
  NON_BELL_TYPES,
  NOTIFICATION_TYPES,
  notificationTypeName,
  preferenceGroupFor,
  PREFERENCE_GROUP,
} from "../src/modules/notifications/types.ts";

/**
 * The decisions, with no database in the way: which types exist, who is
 * delivered to, what the sentence says, where the link goes, and how ten
 * notifications become one bell row.
 *
 * These are the branches that decide whether somebody's phone lights up at
 * 3am, so they get exhaustive coverage rather than a happy path.
 */

describe("the type registry", () => {
  it("keeps the 1001-1021 codes the frontend switches on", () => {
    // The stored contract. The codes may be APPENDED to — 1018 and 1019 were
    // added for the group-header bell (OSO-395), 1020 for the invitation a
    // person with an account receives (OSO-467), 1021 for a video that could
    // not be processed (OSO-490), 1023 for a mention in an event description
    // (OSO-728) — and never renumbered:
    // `notifications.notification_type` holds them for rows already written.
    expect(NOTIFICATION_TYPES).toEqual({
      reaction: 1001,
      membershipApproved: 1002,
      membershipRequest: 1003,
      groupMention: 1004,
      reply: 1005,
      inviteAccepted: 1006,
      eventCreated: 1007,
      eventReminder: 1008,
      eventUpdated: 1009,
      eventCancelled: 1010,
      eventRsvp: 1011,
      eventFull: 1012,
      contentFlagged: 1013,
      postRejected: 1014,
      coComment: 1015,
      directMessage: 1016,
      dmReport: 1017,
      postCreated: 1018,
      groupComment: 1019,
      inviteReceived: 1020,
      mediaFailed: 1021,
      pendingApproval: 1022,
      eventMention: 1023,
      inviteeJoined: 1024,
      membershipSuspended: 1025,
      membershipSuspensionEnded: 1026,
      appNotification: 1027,
      eventEditorAdded: 1028,
      eventAttendanceRequested: 1029,
      eventAttendanceApproved: 1030,
      eventAttendanceDeclined: 1031,
      joinedViaSubGroup: 1032,
      groupReportResolved: 1033,
      eventPost: 1034,
      contentRemovedByTheta: 1035,
      groupContentRemovedByTheta: 1036,
      contentReportResolved: 1037,
      thetaMessage: 1038,
      groupChatOptIn: 1039,
      thetaNews: 1040,
      contactRequest: 1041,
      contactAccepted: 1042,
      eventInvitation: 1043,
      staffReport: 1044,
    });
  });

  it("classifies every type as bell or not-bell, with nothing in both", () => {
    const all = Object.keys(NOTIFICATION_TYPES).sort();
    expect([...BELL_TYPES, ...NON_BELL_TYPES].sort()).toEqual(all);
    expect(BELL_TYPES.filter((t) => NON_BELL_TYPES.includes(t))).toEqual([]);
  });

  it("keeps direct messages out of the bell", () => {
    // They have their own inbox; listing them twice double-counts every
    // conversation.
    expect(BELL_TYPES).not.toContain("directMessage");
    expect(NON_BELL_TYPES).toContain("directMessage");
  });

  it("lists every type with no instant channel in the bell", () => {
    // OSO-391. A type that is opt-in on BOTH push and e-mail has no other
    // surface: `GET /notifications` filters on BELL_TYPE_IDS and there is no
    // second source, so leaving it in NON_BELL makes `notify()` write a row
    // nothing renders. If a future type joins INSTANT_OPT_IN_TYPES, it has to
    // join BELL_TYPES with it.
    for (const name of INSTANT_OPT_IN_TYPES) {
      expect(BELL_TYPES, `${name} is silent AND unlisted`).toContain(name);
    }
    expect(BELL_TYPES).toContain("eventCreated");
  });

  it("puts a mention in an event description on the same switch as a post mention", () => {
    // OSO-728: to the person named it is the same thing, so one toggle.
    expect(PREFERENCE_GROUP.eventMention).toBe(PREFERENCE_GROUP.groupMention);
    expect(BELL_TYPES).toContain("eventMention");
  });

  it("lists every event type in the bell, so a push can be found again (OSO-991)", () => {
    // A swiped-away push is gone; "somebody signed up" used to appear nowhere else.
    for (const name of ["eventReminder", "eventUpdated", "eventCancelled", "eventRsvp", "eventFull"] as const) {
      expect(BELL_TYPES).toContain(name);
    }
    expect(NON_BELL_TYPES).toEqual(["directMessage"]);
  });

  it("gives every type a preference group, so nothing is unmutable", () => {
    for (const name of Object.keys(NOTIFICATION_TYPES) as (keyof typeof NOTIFICATION_TYPES)[]) {
      expect(PREFERENCE_GROUP[name], `${name} has no preference group`).toBeDefined();
    }
  });

  // OSO-1495: parent admins hear about joins through a sub-group in the bell only.
  it("lists joinedViaSubGroup in the bell, on the groups switch", () => {
    expect(BELL_TYPES).toContain("joinedViaSubGroup");
    expect(PREFERENCE_GROUP.joinedViaSubGroup).toBe("groups");
  });

  // OSO-1527: the reporter hears in the bell only, on the moderation switch.
  it("lists groupReportResolved in the bell, on the moderation switch", () => {
    expect(BELL_TYPES).toContain("groupReportResolved");
    expect(PREFERENCE_GROUP.groupReportResolved).toBe("moderation");
  });

  // drizzle/0194: whose group chat seat the opt-in cleanup took, in the bell only.
  it("lists groupChatOptIn in the bell, on the groups switch", () => {
    expect(BELL_TYPES).toContain("groupChatOptIn");
    expect(PREFERENCE_GROUP.groupChatOptIn).toBe("groups");
  });

  it("puts a report to Theta's staff on its own switch: bell and push, never mailed", () => {
    expect(BELL_TYPES).toContain("staffReport");
    const decide = (staffReports: boolean) => ({
      notificationType: NOTIFICATION_TYPES.staffReport,
      // The group moderation switch off: it does not govern this one.
      preferences: { ...DEFAULT_PREFERENCES, staffReports, pushModeration: false, inAppModeration: false, emailModeration: true },
      override: null,
    });
    expect(DEFAULT_PREFERENCES.staffReports).toBe(true);
    expect(shouldSendPush(decide(true))).toBe(true);
    expect(shouldShowInApp(decide(true))).toBe(true);
    expect(shouldSendEmail(decide(true))).toBe(false);
    expect(shouldSendPush(decide(false))).toBe(false);
    expect(shouldShowInApp(decide(false))).toBe(false);
  });

  // OSO-2326: "Nyheder fra Theta", its own opt-in switch for push and bell, never mailed.
  it("lists thetaNews in the bell, on its own switch, on unless turned off (v2)", () => {
    expect(BELL_TYPES).toContain("thetaNews");
    expect(PREFERENCE_GROUP.thetaNews).toBe("thetaNews");
    const decide = (pushThetaNews: boolean) => ({
      notificationType: NOTIFICATION_TYPES.thetaNews,
      preferences: { ...DEFAULT_PREFERENCES, pushThetaNews, pushActivity: false, inAppActivity: false, emailActivity: true },
      override: null,
    });
    expect(DEFAULT_PREFERENCES.pushThetaNews).toBe(true);
    expect(shouldSendPush(decide(true))).toBe(true);
    expect(shouldShowInApp(decide(true))).toBe(true);
    expect(shouldSendEmail(decide(true))).toBe(false);
    expect(shouldSendPush(decide(false))).toBe(false);
    expect(shouldShowInApp(decide(false))).toBe(false);
    expect(shouldSendPush({ ...decide(false), preferences: null })).toBe(true);
  });

  it("maps ids back to names", () => {
    expect(notificationTypeName(1005)).toBe("reply");
    expect(notificationTypeName(9999)).toBeNull();
    expect(preferenceGroupFor(NOTIFICATION_TYPES.groupMention)).toBe("mentions");
  });
});

describe("delivery policy", () => {
  const prefs = (overrides: Partial<PreferenceValues> = {}): PreferenceValues => ({
    ...DEFAULT_PREFERENCES,
    ...overrides,
  });

  /** A row with nothing said in it: every tri-state inherits. */
  const override = (values: Partial<OverrideValues> = {}): OverrideValues => ({
    muted: false,
    pushOverride: null,
    emailOverride: null,
    postsOverride: null,
    commentsOverride: null,
    eventsOverride: null,
    digestOverride: null,
    aboutMeOverride: null,
    ...values,
  });

  it("pushes, but does not mail, a reply to a user who has never saved settings (OSO-925)", () => {
    const input = {
      notificationType: NOTIFICATION_TYPES.reply,
      preferences: null,
      override: null,
    };
    expect(shouldSendPush(input)).toBe(true);
    expect(shouldSendEmail(input)).toBe(false);
  });

  // OSO-1298: "I appen" is the third channel, read like push.
  it("lists in the bell by its own switch, and a group's push choice still governs it", () => {
    const reaction = (preferences: PreferenceValues | null, o: OverrideValues | null = null) => ({
      notificationType: NOTIFICATION_TYPES.reaction,
      preferences,
      override: o,
    });
    expect(shouldShowInApp(reaction(null))).toBe(true);
    expect(shouldShowInApp(reaction(prefs({ inAppReactions: false })))).toBe(false);
    // Push stays on: the channels are independent.
    expect(shouldSendPush(reaction(prefs({ inAppReactions: false })))).toBe(true);
    expect(shouldShowInApp(reaction(prefs({ pushReactions: false })))).toBe(true);
    // A group keeps its channel pair: its push choice is the bell's too.
    expect(shouldShowInApp(reaction(prefs(), override({ pushOverride: false })))).toBe(false);
    expect(shouldShowInApp(reaction(prefs({ inAppReactions: false }), override({ pushOverride: true })))).toBe(true);
    expect(shouldShowInApp(reaction(prefs(), override({ muted: true })))).toBe(false);
    // A new post is off by default here as for push; all three off is nothing at all.
    expect(shouldShowInApp({ notificationType: NOTIFICATION_TYPES.postCreated, preferences: null, override: null })).toBe(false);
    expect(
      wantsNotification(reaction(prefs({ inAppReactions: false, pushReactions: false, emailReactions: false }))),
    ).toBe(false);
    expect(wantsNotification(reaction(prefs({ pushReactions: false, emailReactions: false })))).toBe(true);
  });

  it("honours the account-wide switch for the type's group", () => {
    expect(
      shouldSendPush({
        notificationType: NOTIFICATION_TYPES.reaction,
        preferences: prefs({ pushReactions: false }),
        override: null,
      }),
    ).toBe(false);
    // ...and only for that group: a mention is governed by push_mentions.
    expect(
      shouldSendPush({
        notificationType: NOTIFICATION_TYPES.groupMention,
        preferences: prefs({ pushReactions: false }),
        override: null,
      }),
    ).toBe(true);
  });

  /**
   * Reactions answer to their OWN pair (drizzle/0065), and its email half is
   * OFF by default while a reply — same subject, your post — is mailed to
   * whoever has `emailActivity` on (off for a new member since OSO-925).
   */
  it("mails a reply but not a reaction, and pushes both", () => {
    const reaction = { notificationType: NOTIFICATION_TYPES.reaction, override: null };
    const reply = { notificationType: NOTIFICATION_TYPES.reply, override: null };
    for (const preferences of [null, prefs()]) {
      expect(shouldSendEmail({ ...reaction, preferences })).toBe(false);
      expect(shouldSendPush({ ...reaction, preferences })).toBe(true);
    }
    expect(shouldSendEmail({ ...reply, preferences: prefs({ emailActivity: true }) })).toBe(true);
    // The member can ask for them, and `activity` no longer speaks for them.
    expect(
      shouldSendEmail({ ...reaction, preferences: prefs({ emailReactions: true }) }),
    ).toBe(true);
    expect(
      shouldSendEmail({
        ...reaction,
        preferences: prefs({ emailActivity: true, emailReactions: false }),
      }),
    ).toBe(false);
  });

  /**
   * The queue pages by push by default — and a mute still beats it.
   *
   * Both moderation types are governed by `moderation`, which defaults true on
   * push (email is off for a new member since OSO-925), and NEITHER is in
   * `INSTANT_OPT_IN_TYPE_IDS` — so a moderator who has never opened their
   * settings is reached without ticking anything. That is the whole point of
   * the default flip in drizzle/0036: the notification existed and reached
   * nobody.
   *
   * THE MUTE IS THE ONE THING THAT STILL SILENCES IT, and this pins it rather
   * than fixing it. Muting a group is an explicit act on that specific group;
   * a moderator who chooses "Lydløs" for a group they moderate keeps the bell
   * and the queue badge, and loses only the interruption.
   */
  it("pages the moderation queue by push, by default", () => {
    for (const type of [
      NOTIFICATION_TYPES.contentFlagged,
      NOTIFICATION_TYPES.pendingApproval,
    ]) {
      const untouched = { notificationType: type, preferences: null, override: null };
      expect(shouldSendPush(untouched), `push ${type}`).toBe(true);
      expect(shouldSendEmail(untouched), `email ${type}`).toBe(false);

      // Not opt-in like `eventCreated`: nobody has to ask to be paged.
      expect(INSTANT_OPT_IN_TYPES).not.toContain(notificationTypeName(type));

      const muted = {
        notificationType: type,
        preferences: prefs(),
        override: override({ muted: true }),
      };
      expect(shouldSendPush(muted), `muted push ${type}`).toBe(false);
      expect(shouldSendEmail(muted), `muted email ${type}`).toBe(false);
    }
  });

  it("lets a muted group beat every account-wide switch", () => {
    const input = {
      notificationType: NOTIFICATION_TYPES.reply,
      preferences: prefs(),
      override: override({ muted: true, pushOverride: true, emailOverride: true }),
    };
    expect(shouldSendPush(input)).toBe(false);
    expect(shouldSendEmail(input)).toBe(false);
  });

  it("lets a per-group override beat the account-wide switch in both directions", () => {
    expect(
      shouldSendPush({
        notificationType: NOTIFICATION_TYPES.reply,
        preferences: prefs({ pushActivity: false }),
        override: override({ pushOverride: true }),
      }),
    ).toBe(true);
    expect(
      shouldSendEmail({
        notificationType: NOTIFICATION_TYPES.reply,
        preferences: prefs({ emailActivity: true }),
        override: override({ emailOverride: false }),
      }),
    ).toBe(false);
  });

  it("falls through to the account setting when the override is null", () => {
    expect(
      shouldSendPush({
        notificationType: NOTIFICATION_TYPES.reply,
        preferences: prefs({ pushActivity: false }),
        override: override(),
      }),
    ).toBe(false);
  });

  // the per-group tri-states

  it("defaults the whole posts category OFF, on both channels", () => {
    // The loudest thing this platform can do, so nobody gets it without
    // asking. The bell in the group header is the asking.
    for (const type of [
      NOTIFICATION_TYPES.postCreated,
      NOTIFICATION_TYPES.groupComment,
    ]) {
      const input = { notificationType: type, preferences: null, override: null };
      expect(shouldSendPush(input)).toBe(false);
      expect(shouldSendEmail(input)).toBe(false);
      expect(wantsNotification(input)).toBe(false);
    }
  });

  it("lets one account-wide posts switch govern both new types", () => {
    for (const type of [
      NOTIFICATION_TYPES.postCreated,
      NOTIFICATION_TYPES.groupComment,
    ]) {
      expect(
        shouldSendPush({
          notificationType: type,
          preferences: prefs({ pushPosts: true }),
          override: null,
        }),
      ).toBe(true);
      // ...and does not touch the categories it was deliberately NOT folded
      // into: a member who consented to membership events did not consent to
      // a ping per post.
      expect(
        shouldSendPush({
          notificationType: type,
          preferences: prefs({ pushGroups: true, pushActivity: true }),
          override: null,
        }),
      ).toBe(false);
    }
  });

  it("lets each tri-state answer for its own type, on both channels", () => {
    const cases = [
      [NOTIFICATION_TYPES.postCreated, "postsOverride"],
      [NOTIFICATION_TYPES.groupComment, "commentsOverride"],
      [NOTIFICATION_TYPES.eventCreated, "eventsOverride"],
    ] as const;

    for (const [type, field] of cases) {
      // An explicit `true` wins over an account-wide switch that is off, in
      // BOTH channels — the per-group answer is about the event, not the
      // transport.
      const on = {
        notificationType: type,
        preferences: prefs({ pushPosts: false, emailPosts: false, pushEvents: false, emailEvents: false }),
        override: override({ [field]: true }),
      };
      expect(shouldSendPush(on)).toBe(true);
      expect(shouldSendEmail(on)).toBe(true);

      // ...and an explicit `false` wins over an account-wide switch that is on.
      const off = {
        notificationType: type,
        preferences: prefs({ pushPosts: true, emailPosts: true, pushEvents: true, emailEvents: true }),
        override: override({ [field]: false }),
      };
      expect(shouldSendPush(off)).toBe(false);
      expect(shouldSendEmail(off)).toBe(false);
    }
  });

  it("keeps the tri-states from answering for each other's types", () => {
    // "Alle nye opslag" must not silence "alle nye kommentarer", or Avanceret
    // has two toggles that do one thing.
    expect(
      shouldSendPush({
        notificationType: NOTIFICATION_TYPES.groupComment,
        preferences: prefs({ pushPosts: true }),
        override: override({ postsOverride: false }),
      }),
    ).toBe(true);
    // And no tri-state touches a type that has none.
    expect(
      shouldSendPush({
        notificationType: NOTIFICATION_TYPES.reply,
        preferences: prefs({ pushActivity: true }),
        override: override({ postsOverride: false, commentsOverride: false }),
      }),
    ).toBe(true);
  });

  it("lets a null tri-state inherit the account-wide switch", () => {
    const input = {
      notificationType: NOTIFICATION_TYPES.postCreated,
      preferences: prefs({ pushPosts: true, emailPosts: false }),
      override: override(),
    };
    expect(shouldSendPush(input)).toBe(true);
    expect(shouldSendEmail(input)).toBe(false);
  });

  it("puts the tri-state ABOVE the push override", () => {
    // A `pushOverride: false` set months ago must not cancel "hold mig
    // opdateret om nye opslag her", which is the more specific statement.
    expect(
      shouldSendPush({
        notificationType: NOTIFICATION_TYPES.postCreated,
        preferences: prefs(),
        override: override({ postsOverride: true, pushOverride: false }),
      }),
    ).toBe(true);
  });

  it("lets an explicit email-off beat the tri-state, for email only (OSO-924)", () => {
    // What "Slå alle emails fra" writes on every override: the group bell's
    // "Alle nye opslag" keeps the push, and the mail stops.
    const input = {
      notificationType: NOTIFICATION_TYPES.postCreated,
      preferences: prefs(),
      override: override({ postsOverride: true, emailOverride: false }),
    };
    expect(shouldSendEmail(input)).toBe(false);
    expect(shouldSendPush(input)).toBe(true);
  });

  it("still lets muting beat every tri-state", () => {
    const input = {
      notificationType: NOTIFICATION_TYPES.postCreated,
      preferences: prefs({ pushPosts: true }),
      override: override({ muted: true, postsOverride: true, digestOverride: true }),
    };
    expect(shouldSendPush(input)).toBe(false);
    expect(shouldSendEmail(input)).toBe(false);
    expect(wantsNotification(input)).toBe(false);
  });

  it("silences replies, mentions and reactions from a group with 'Når det angår mig' off", () => {
    const loud = prefs({ emailActivity: true, emailReactions: true, emailMentions: true });
    for (const name of ["reply", "coComment", "reaction", "groupMention", "eventMention"] as const) {
      const input = {
        notificationType: NOTIFICATION_TYPES[name],
        preferences: loud,
        override: override({ aboutMeOverride: false }),
      };
      expect(shouldSendPush(input), name).toBe(false);
      expect(shouldSendEmail(input), name).toBe(false);
    }
    // The other switches keep their own answer.
    const posts = {
      notificationType: NOTIFICATION_TYPES.postCreated,
      preferences: prefs(),
      override: override({ aboutMeOverride: false, postsOverride: true }),
    };
    expect(shouldSendPush(posts)).toBe(true);
  });

  it("never lets 'Når det angår mig' turn on what the account switched off", () => {
    const input = {
      notificationType: NOTIFICATION_TYPES.reaction,
      preferences: prefs({ emailReactions: false }),
      override: override({ aboutMeOverride: true }),
    };
    expect(shouldSendEmail(input)).toBe(false);
    expect(shouldSendPush(input)).toBe(true);
  });

  it("writes a group-wide row as soon as EITHER channel would deliver", () => {
    // `wantsNotification` gates the ROW, so an email-only member still has a
    // bell to look at.
    expect(
      wantsNotification({
        notificationType: NOTIFICATION_TYPES.postCreated,
        preferences: prefs({ pushPosts: false, emailPosts: true }),
        override: null,
      }),
    ).toBe(true);
  });

  /**
   * OSO-391 — "Someone creating an event in one of your groups sends an
   * instant email notification? New events should not trigger notifications by
   * default." Confirmed since as BOTH instant channels: a new event is silent
   * by default and is seen in the bell and in the daily digest. NOT the feed —
   * `routes/v1/feed.ts` carries posts only.
   */
  describe("a new event is opt-IN for both instant channels (OSO-391)", () => {
    const newEvent = (override: OverrideValues | null) => ({
      notificationType: NOTIFICATION_TYPES.eventCreated,
      preferences: prefs({ emailEvents: true }),
      override,
    });

    it("does not mail a member who has not asked for it, even with email_events on", () => {
      expect(shouldSendEmail(newEvent(null))).toBe(false);
    });

    it("does not push to a member who has not asked for it, even with push_events on", () => {
      expect(prefs().pushEvents).toBe(true);
      expect(shouldSendPush(newEvent(null))).toBe(false);
    });

    it("still mails a member whose group override says email: true", () => {
      expect(
        shouldSendEmail(
          newEvent(override({ emailOverride: true })),
        ),
      ).toBe(true);
    });

    it("still pushes to a member whose group override says push: true", () => {
      expect(
        shouldSendPush(
          newEvent(override({ pushOverride: true })),
        ),
      ).toBe(true);
    });

    /**
     * THE COHORT THIS WAS BROKEN FOR: anybody who had ever saved a group
     * override. The "Tilpasset" dialog opened with the push toggle ON and
     * saved a boolean either way, so an override somebody set to change
     * E-MAIL also said `push: true` — and an explicit override is read before
     * the opt-in rule, so every new event in that group still lit up their
     * phone. The dialog now stores `null` for a channel nobody touched, and
     * `null` is not a choice: this is what makes it not one.
     */
    it("is silent on the channel an override says nothing about", () => {
      const emailOnly = override({ emailOverride: true });
      expect(shouldSendPush(newEvent(emailOnly))).toBe(false);
      expect(shouldSendEmail(newEvent(emailOnly))).toBe(true);

      const pushOnly = override({ pushOverride: true });
      expect(shouldSendEmail(newEvent(pushOnly))).toBe(false);
      expect(shouldSendPush(newEvent(pushOnly))).toBe(true);
    });

    /**
     * OSO-395 CLOSES THE GAP OSO-391 NAMED. Its own comment said the opt-in
     * was "per group and not per type" and pointed at this issue as the fix;
     * `eventsOverride` is that fix, and this is the assertion that it works —
     * "nye begivenheder" for one group, on both channels, without turning
     * every other notification from that group back on.
     */
    it("is opted back in by the group's OWN nye-begivenheder switch", () => {
      const asked = override({ eventsOverride: true });
      expect(shouldSendPush(newEvent(asked))).toBe(true);
      expect(shouldSendEmail(newEvent(asked))).toBe(true);

      // ...and it says nothing about anything else from that group.
      expect(
        shouldSendPush({
          notificationType: NOTIFICATION_TYPES.postCreated,
          preferences: prefs(),
          override: asked,
        }),
      ).toBe(false);
    });

    it("is still silenced by a muted group", () => {
      expect(
        shouldSendEmail(
          newEvent(override({ muted: true, emailOverride: true })),
        ),
      ).toBe(false);
      expect(
        shouldSendPush(
          newEvent(override({ muted: true, pushOverride: true })),
        ),
      ).toBe(false);
    });

    /**
     * The half that would be easy to break by turning the whole `events`
     * preference group off instead: the notifications nobody would want to
     * lose.
     */
    it("does not touch the five event types that follow an RSVP", () => {
      for (const type of [
        NOTIFICATION_TYPES.eventReminder,
        NOTIFICATION_TYPES.eventUpdated,
        NOTIFICATION_TYPES.eventCancelled,
        NOTIFICATION_TYPES.eventRsvp,
        NOTIFICATION_TYPES.eventFull,
      ]) {
        expect(
          shouldSendEmail({
            notificationType: type,
            preferences: prefs({ emailEvents: true }),
            override: null,
          }),
        ).toBe(true);
        expect(
          shouldSendPush({ notificationType: type, preferences: prefs(), override: null }),
        ).toBe(true);
      }
    });
  });

  it("pushes an unclassified type but never emails one", () => {
    // A type nobody classified has no unsubscribe switch. Arriving loudly is
    // recoverable; mail somebody cannot turn off is not.
    const unknown = { notificationType: 4242, preferences: null, override: null };
    expect(shouldSendPush(unknown)).toBe(true);
    expect(shouldSendEmail(unknown)).toBe(false);
  });
});

describe("quiet hours", () => {
  const at = (hour: number) =>
    // 2026-06-15 is CEST (UTC+2), so 22:00 local is 20:00Z.
    new Date(Date.UTC(2026, 5, 15, (hour + 22) % 24, 0, 0));

  it("reads the hour in the configured zone, not UTC", () => {
    const noonUtc = new Date(Date.UTC(2026, 5, 15, 12, 0, 0));
    expect(localHour(noonUtc, "UTC")).toBe(12);
    expect(localHour(noonUtc, "Europe/Copenhagen")).toBe(14);
  });

  it("is off when either end is unset", () => {
    expect(
      inQuietHours({ ...DEFAULT_PREFERENCES, quietHoursStart: 22, quietHoursEnd: null }, at(23)),
    ).toBe(false);
    expect(inQuietHours(null, at(3))).toBe(false);
  });

  it("wraps around midnight (22..7)", () => {
    const p = { ...DEFAULT_PREFERENCES, quietHoursStart: 22, quietHoursEnd: 7 };
    const hour = (h: number) => new Date(Date.UTC(2026, 5, 15, h, 0, 0));
    expect(inQuietHours(p, hour(20), "UTC")).toBe(false); // 20:00
    expect(inQuietHours(p, hour(22), "UTC")).toBe(true); // 22:00
    expect(inQuietHours(p, hour(3), "UTC")).toBe(true); // 03:00
    expect(inQuietHours(p, hour(7), "UTC")).toBe(false); // 07:00 — the end is exclusive
  });

  it("also handles a daytime window (8..17)", () => {
    const p = { ...DEFAULT_PREFERENCES, quietHoursStart: 8, quietHoursEnd: 17 };
    const hour = (h: number) => new Date(Date.UTC(2026, 5, 15, h, 0, 0));
    expect(inQuietHours(p, hour(12), "UTC")).toBe(true);
    expect(inQuietHours(p, hour(20), "UTC")).toBe(false);
  });
});

describe("the sentence and the link", () => {
  const notification = (
    type: number,
    data: Record<string, unknown> = {},
    rest: Partial<NotificationLike> = {},
  ): NotificationLike => ({
    id: 7,
    notificationType: type,
    rootPostId: null,
    postId: null,
    groupId: null,
    data,
    ...rest,
  });

  it("says what happened, in Danish, per type", () => {
    expect(
      notificationTitle(
        notification(NOTIFICATION_TYPES.reaction, { display_name: "Ada", reaction: "❤️" }),
      ),
    ).toBe("Ada reagerede med ❤️ på dit opslag");
    expect(
      notificationTitle(notification(NOTIFICATION_TYPES.membershipApproved, { group: "Nabo" })),
    ).toBe("Du er blevet godkendt i Nabo");
    expect(
      notificationTitle(
        notification(NOTIFICATION_TYPES.reply, { display_name: "Bo", is_reply_to_comment: true }),
      ),
    ).toBe("Bo svarede på din kommentar");
    expect(
      notificationTitle(notification(NOTIFICATION_TYPES.reply, { display_name: "Bo" })),
    ).toBe("Bo kommenterede dit opslag");
  });

  /**
   * The two halves of the moderation queue must not say the same thing.
   *
   * They used to. Both a member's report and a post held by `approval_mode`
   * produced `contentFlagged`, whose sentence was "Indhold markeret til
   * gennemgang" — true of both and useful for neither, because the second one
   * has an author waiting, invisible, on a decision only a moderator can make.
   */
  it("tells a report apart from a post waiting for approval", () => {
    const reported = notificationTitle(
      notification(NOTIFICATION_TYPES.contentFlagged, { group: "Nabo" }),
    );
    const waiting = notificationTitle(
      notification(NOTIFICATION_TYPES.pendingApproval, { group: "Nabo" }),
    );
    expect(reported).toBe("Anmeldt indhold i Nabo");
    expect(waiting).toBe("Nyt opslag venter på godkendelse i Nabo");
    expect(reported).not.toBe(waiting);

    // And both still say something when the group has gone (secret, deleted).
    expect(notificationTitle(notification(NOTIFICATION_TYPES.pendingApproval))).toBe(
      "Nyt opslag venter på godkendelse",
    );
  });

  /**
   * "ANMELDT" MEANS A PERSON PRESSED ANMELD. The wordlist reaches the same
   * queue and produces the same type, and both carry a null `actor_id` — so
   * `data.automatic` is the only thing that can tell them apart, and it has to,
   * or a moderator learns to discount the ones with somebody behind them.
   */
  it("does not call a wordlist match a report", () => {
    expect(
      notificationTitle(
        notification(NOTIFICATION_TYPES.contentFlagged, {
          group: "Nabo",
          automatic: true,
        }),
      ),
    ).toBe("Indhold fanget af ordlisten i Nabo");
    expect(
      notificationTitle(
        notification(NOTIFICATION_TYPES.contentFlagged, { automatic: true }),
      ),
    ).toBe("Indhold fanget af ordlisten");
  });

  /**
   * `approval_mode` holds COMMENTS too, and the queue labels that row
   * "Kommentar" — a bell saying "Nyt opslag" for one misleads on exactly the
   * axis the split exists to fix. A comment is `postId !== rootPostId`, the
   * same test the `href` arms use.
   */
  it("says kommentar when the held thing is a comment", () => {
    expect(
      notificationTitle(
        notification(
          NOTIFICATION_TYPES.pendingApproval,
          { group: "Nabo" },
          { postId: 22, rootPostId: 11 },
        ),
      ),
    ).toBe("Ny kommentar venter på godkendelse i Nabo");
    // A root post has postId === rootPostId and keeps the original sentence.
    expect(
      notificationTitle(
        notification(
          NOTIFICATION_TYPES.pendingApproval,
          { group: "Nabo" },
          { postId: 11, rootPostId: 11 },
        ),
      ),
    ).toBe("Nyt opslag venter på godkendelse i Nabo");
  });

  it("does not leave a mention title dangling when the post has no heading", () => {
    // "nævnte dig i " with nothing after it read as a truncated sentence.
    expect(
      notificationTitle(notification(NOTIFICATION_TYPES.groupMention, { display_name: "Ada" })),
    ).toBe("Ada nævnte dig");
    expect(
      notificationTitle(
        notification(NOTIFICATION_TYPES.groupMention, {
          display_name: "Ada",
          topic_title: "Sommerfest",
        }),
      ),
    ).toBe("Ada nævnte dig i Sommerfest");
  });

  /**
   * OSO-467. The href is the interesting half: `/grupper/{slug}` would be
   * enough for a public or private group — the invitee holds an `invited` row
   * and the header draws "Accepter invitation" — but a SECRET group 404s for
   * anyone who is not an active member, and invitation is the only way into
   * one. The token address is the only one that works at every privacy level.
   */
  it("names the inviter and the group, and links to the token address", () => {
    const invite = notification(NOTIFICATION_TYPES.inviteReceived, {
      display_name: "Ada",
      group: "Nabo",
      group_id: 5,
      invite_token: "tok123",
    });
    expect(notificationTitle(invite)).toBe("Ada har inviteret dig til Nabo");
    expect(notificationUrl(invite)).toBe("/invitationer/tok123");
  });

  /**
   * THE CASE THE TOKEN ADDRESS ACTUALLY EXISTS FOR, and it is not the one you
   * would guess. `visibleGroupSummariesByIds` resolves the bell's group with
   * `groupExists`, which excludes a SECRET group — so the serializer hands
   * `renderNotification` a null group and every slug-based href in this file
   * collapses to `/notifikationer`. That is exactly the invitation a person
   * most needs to act on, since invitation is the only way into a secret
   * group. Reading the token out of `data` is what survives it.
   */
  it("still links to the invitation when the group is withheld (secret)", () => {
    const invite = notification(NOTIFICATION_TYPES.inviteReceived, {
      display_name: "Ada",
      invite_token: "tok456",
    });
    expect(notificationUrl(invite)).toBe("/invitationer/tok456");
    // …and the sentence does not invent a group name it was not given.
    expect(notificationTitle(invite)).toBe("Ada har inviteret dig til en gruppe");
  });

  it("falls back to the group page when an old invite row carries no token", () => {
    // Rows written before the token was stored, and rows whose `data` was
    // trimmed. A group page the invitee can act on beats /notifikationer.
    expect(
      notificationUrl(
        notification(NOTIFICATION_TYPES.inviteReceived, {
          display_name: "Ada",
          group: "Nabo",
          group_id: 5,
        }),
      ),
    ).toBe("/grupper/5");
  });

  it("links a direct message to the conversation, never to /opslag", () => {
    // The generic root-post fallback would otherwise send a DM to the post
    // reader. Same ordering bug the frontend's getNotifHref guards against.
    const dm = notification(
      NOTIFICATION_TYPES.directMessage,
      { conversation_id: 42, display_name: "Ada" },
      { rootPostId: 99 },
    );
    expect(notificationUrl(dm)).toBe("/beskeder/42");
  });

  it("anchors a reply at the comment it is about", () => {
    const reply = notification(
      NOTIFICATION_TYPES.reply,
      { group: "Nabo", group_id: 5, display_name: "Bo" },
      { rootPostId: 10, postId: 33 },
    );
    expect(notificationUrl(reply)).toBe("/grupper/5/opslag/10#kommentar-33");
  });

  /**
   * A MENTION IN A COMMENT ANCHORS TOO — and it has to, since OSO-596.
   *
   * `post_mentions` names the post the @-tag is IN, so this has always pointed
   * at a comment and opened the thread at the top. It went unnoticed while a
   * mention in a reply was accompanied by a `reply` row that did anchor;
   * `notifyCommentCreated` now collapses those two into one for the person
   * with `activity` off and `mentions` on, and their single row would have
   * been the one landing a hundred comments short of the answer.
   */
  it("anchors a mention that was made in a comment, but not one in the post", () => {
    const inComment = notification(
      NOTIFICATION_TYPES.groupMention,
      { group: "Nabo", group_id: 5, display_name: "Bo" },
      { rootPostId: 10, postId: 33 },
    );
    expect(notificationUrl(inComment)).toBe("/grupper/5/opslag/10#kommentar-33");

    // Named in the ROOT post itself: postId === rootPostId, and a post must
    // not be anchored at itself — the same guard `reaction` brought (OSO-577).
    const inPost = notification(
      NOTIFICATION_TYPES.groupMention,
      { group: "Nabo", group_id: 5, display_name: "Bo" },
      { rootPostId: 10, postId: 10 },
    );
    expect(notificationUrl(inPost)).toBe("/grupper/5/opslag/10");
  });

  /**
   * Every one of these lands on the queue it is about.
   *
   * Two of them did not. `contentFlagged` pointed at `/grupper/{slug}/admin`,
   * the admin front page, which has no queue on it; `membershipRequest`
   * pointed at `/grupper/{slug}/medlemmer`, the PUBLIC member list, which does
   * not show pending requests at all. Both are notifications whose only
   * purpose is "come and act on this", and both arrived one page short of the
   * place the act happens.
   */
  it("routes moderation and membership notifications to their admin pages", () => {
    expect(
      notificationUrl(notification(NOTIFICATION_TYPES.contentFlagged, { group: "Nabo", group_id: 5 })),
    ).toBe("/grupper/5/admin/moderering");
    expect(
      notificationUrl(notification(NOTIFICATION_TYPES.pendingApproval, { group: "Nabo", group_id: 5 })),
    ).toBe("/grupper/5/admin/moderering");
    expect(
      notificationUrl(notification(NOTIFICATION_TYPES.dmReport, { group: "Nabo", group_id: 5 })),
    ).toBe("/grupper/5/admin/spam");
    expect(
      notificationUrl(notification(NOTIFICATION_TYPES.membershipRequest, { group: "Nabo", group_id: 5 })),
    ).toBe("/grupper/5/admin/anmodninger");
  });

  /**
   * OSO-666: a removal now has a page of its own, and it is addressed by the
   * NOTIFICATION's id rather than by the post's — the post may be deleted,
   * and a direct ⋮-menu removal raises no flag row to point at either. The
   * group is no longer part of the address, so a row whose group has since
   * become secret still opens its own decision.
   */
  it("links a rejected post to its decision page, group or no group", () => {
    expect(notificationUrl(notification(NOTIFICATION_TYPES.postRejected))).toBe(
      "/afgoerelser/7",
    );
  });

  /**
   * A REJECTED POST IS HIDDEN OR DELETED BY THE TIME ITS AUTHOR READS THIS.
   * `notifyPostRejected` fires before `setHidden`/`softDeletePost` so the
   * excerpt is real, and a DELETED post is filtered from every read with no
   * exception for the author — so the generic root-post arm below would send
   * "Dit opslag er slettet" to a 404. It goes to the decision page instead,
   * which is built from this row's own snapshot and therefore survives the
   * post (OSO-666); the link INTO the thread is offered there, and only for
   * content that still exists.
   */
  it("does not link a rejected post to the post it just removed", () => {
    expect(
      notificationUrl(
        notification(
          NOTIFICATION_TYPES.postRejected,
          { group: "Nabo", group_id: 5 },
          { rootPostId: 11, postId: 11 },
        ),
      ),
    ).toBe("/afgoerelser/7");
  });

  /**
   * OSO-577. A comment is a `posts` row with a parent, and the reaction and
   * rejection sentences said "dit opslag" for one — reported from the bell,
   * where a thread's reactions are mostly on comments. The link is asserted
   * beside the words on purpose: `mediaFailed`'s rule is that a sentence
   * naming which of your own things this is about must use the same
   * discriminator the href does, or the two can drift apart.
   */
  it("says kommentar, and anchors the link, when the reaction is on a comment", () => {
    const onComment = notification(
      NOTIFICATION_TYPES.reaction,
      { display_name: "Ada", reaction: "❤️", group: "Nabo", group_id: 5 },
      { rootPostId: 10, postId: 33 },
    );
    expect(notificationTitle(onComment)).toBe("Ada reagerede med ❤️ på din kommentar");
    expect(notificationUrl(onComment)).toBe("/grupper/5/opslag/10#kommentar-33");

    // A reaction on the ROOT post is unchanged, anchor included: postId ===
    // rootPostId, so it must not anchor a post at itself.
    const onPost = notification(
      NOTIFICATION_TYPES.reaction,
      { display_name: "Ada", reaction: "❤️", group: "Nabo", group_id: 5 },
      { rootPostId: 10, postId: 10 },
    );
    expect(notificationTitle(onPost)).toBe("Ada reagerede med ❤️ på dit opslag");
    expect(notificationUrl(onPost)).toBe("/grupper/5/opslag/10");
  });

  it("says kommentar when a rejected row was a comment", () => {
    const asComment = (data: Record<string, unknown> = {}) =>
      notificationTitle(
        notification(NOTIFICATION_TYPES.postRejected, data, {
          rootPostId: 10,
          postId: 33,
        }),
      );
    expect(asComment()).toBe("Din kommentar blev afvist af en moderator");
    expect(asComment({ review_note: "spam" })).toBe("Din kommentar blev afvist: spam");
    expect(
      notificationTitle(
        notification(NOTIFICATION_TYPES.postRejected, {}, { rootPostId: 10, postId: 10 }),
      ),
    ).toBe("Dit opslag blev afvist af en moderator");
  });

  /**
   * SKJULT AND SLETTET ARE DIFFERENT SENTENCES — OSO-666.
   *
   * One verb for both told the author nothing about whether there was
   * anything left to look at, and the two have different answers to "what
   * now": a hidden post can be shown again and is still readable by its
   * author, a deleted one is gone. The rule citation rides on top of either.
   */
  it("says whether the content was hidden or deleted, and keeps the old wording for rows that do not say", () => {
    const rejected = (data: Record<string, unknown>) =>
      notificationTitle(
        notification(NOTIFICATION_TYPES.postRejected, data, { rootPostId: 10, postId: 10 }),
      );

    expect(rejected({ removal: "hidden" })).toBe("Dit opslag er skjult af en moderator");
    expect(rejected({ removal: "deleted" })).toBe("Dit opslag er slettet af en moderator");
    expect(
      rejected({ removal: "deleted", rule_position: 2, rule_title: "Ingen reklamer" }),
    ).toBe("Dit opslag er slettet med henvisning til regel 2 (Ingen reklamer)");
    expect(
      rejected({ removal: "hidden", rule_position: 2, rule_title: "Ingen reklamer", review_note: "kom igen" }),
    ).toBe(
      "Dit opslag er skjult med henvisning til regel 2 (Ingen reklamer): kom igen",
    );

    // Written before the field existed: the sentence it was written with.
    expect(rejected({})).toBe("Dit opslag blev afvist af en moderator");
    // And a value from a NEWER deploy is not guessed at either.
    expect(rejected({ removal: "banished" })).toBe("Dit opslag blev afvist af en moderator");
  });

  it("says a DM reaction is a reaction, not a new message (OSO-847)", () => {
    const push = buildPushPayload(
      notification(NOTIFICATION_TYPES.directMessage, { display_name: "Ada", conversation_id: 9, reaction: "❤️" }),
    );
    expect(push.title).toBe("Ada reagerede med ❤️ på din besked");
    expect(push.data.url).toBe("/beskeder/9");
  });

  it("says someone left or came back, as the conversation's own message (2026-10-21)", () => {
    const push = (data: Record<string, unknown>) =>
      buildPushPayload(notification(NOTIFICATION_TYPES.directMessage, { display_name: "Ada", conversation_id: 9, excerpt: "", ...data }));
    expect(push({ membership: "left", is_group: false }).title).toBe("Ada forlod jeres samtale");
    expect(push({ membership: "left", is_group: true }).title).toBe("Ada forlod jeres gruppesamtale");
    expect(push({ membership: "rejoined", is_group: false }).title).toBe("Ada kom tilbage til jeres samtale");
    expect(push({ membership: "rejoined", is_group: false }).data.url).toBe("/beskeder/9");
  });

  it("says a missed call is a missed call, not a written message (OSO-1655)", () => {
    const push = (data: Record<string, unknown>) =>
      buildPushPayload(notification(NOTIFICATION_TYPES.directMessage, { display_name: "Ada", conversation_id: 9, excerpt: "", ...data }));
    expect(push({ missed_call: "audio", is_group: false }).title).toBe("Mistet taleopkald fra Ada");
    expect(push({ missed_call: "video", is_group: false }).title).toBe("Mistet videoopkald fra Ada");
    expect(push({ missed_call: "audio", is_group: false }).data.url).toBe("/beskeder/9");
  });

  it("tells a device only when the bell will not list the push (OSO-1298)", () => {
    const n = (inBell?: boolean) => notification(NOTIFICATION_TYPES.reply, { display_name: "Bo" }, inBell === undefined ? {} : { inBell });
    expect(buildPushPayload(n(false)).data.in_bell).toBe(false);
    expect(buildPushPayload(n(true)).data).not.toHaveProperty("in_bell");
    expect(buildPushPayload(n()).data).not.toHaveProperty("in_bell");
  });

  it("collapses OS notifications about the same post under one tag", () => {
    const a = buildPushPayload(
      notification(NOTIFICATION_TYPES.reply, {}, { rootPostId: 5, postId: 6 }),
    );
    const b = buildPushPayload(
      notification(NOTIFICATION_TYPES.reply, {}, { rootPostId: 5, postId: 7 }),
    );
    expect(a.tag).toBe(b.tag);
    expect(a.data.notification_id).toBe(7);
  });

  // OSO-1003: the lock screen cuts the sentence short, so the push's second line names the event.
  const EVENT = { event_title: "Lancering af Theta", event_id: 42, group: "Os & Data" };

  it.each([
    "eventRsvp",
    "eventCreated",
    "eventMention",
    "eventReminder",
    "eventUpdated",
    "eventCancelled",
    "eventFull",
  ] as const)("a %s push names the event and its group on the second line", (type) => {
    expect(eventPushLine(notification(NOTIFICATION_TYPES[type], { display_name: "Tali Mørch", ...EVENT }))).toBe(
      "Lancering af Theta · Os & Data",
    );
  });

  it("an event line without a group is the event alone, and nothing without an event", () => {
    expect(eventPushLine(notification(NOTIFICATION_TYPES.eventReminder, { event_title: "Lancering af Theta", event_id: 42 }))).toBe(
      "Lancering af Theta",
    );
    expect(eventPushLine(notification(NOTIFICATION_TYPES.eventReminder, { event_title: 42 } as never))).toBeNull();
  });

  it("is only for an event's own types, even when a row carries an event's name", () => {
    expect(eventPushLine(notification(NOTIFICATION_TYPES.reply, { ...EVENT, excerpt: "" }))).toBeNull();
    expect(eventPushLine(notification(NOTIFICATION_TYPES.membershipApproved, { group: "Os & Data" }))).toBeNull();
  });

  it("leaves the email's body as it was", () => {
    // `buildPushPayload` is the email's too: its heading already names the event in full.
    expect(buildPushPayload(notification(NOTIFICATION_TYPES.eventRsvp, { display_name: "Tali Mørch", ...EVENT })).body).toBe("Os & Data");
  });

  // OSO-1203: a post with only attachments said the group's name twice.
  it("says what a post, comment or reply with no text shared, not the group again", () => {
    const body = (type: keyof typeof NOTIFICATION_TYPES, attachments?: Record<string, number>, locale: "da" | "en" | "kl" = "da") =>
      withLocale(locale, () =>
        buildPushPayload(notification(NOTIFICATION_TYPES[type], { display_name: "Ada", excerpt: "", group: "Haven", ...(attachments ? { attachments } : {}) })).body,
      );
    expect(body("postCreated", { image: 1 })).toBe("Delte et billede");
    expect(body("groupComment", { image: 3 })).toBe("Delte 3 billeder");
    expect(body("reply", { image: 1, video: 1 })).toBe("Delte et billede og en video");
    expect(body("coComment", { file: 1 })).toBe("Delte en fil");
    expect(body("postCreated", { image: 2, video: 2, file: 1 })).toBe("Delte 2 billeder, 2 videoer og en fil");
    expect(body("postCreated", { image: 3 }, "en")).toBe("Shared 3 photos");
    expect(body("postCreated", { image: 1, video: 1 }, "kl")).toBe("Siammarpai: asseq 1 aamma video 1");
    // A row written before OSO-1203 keeps today's fallback.
    expect(body("postCreated")).toBe("Haven");
    // Text wins: the attachments are only for a post with none.
    expect(buildPushPayload(notification(NOTIFICATION_TYPES.postCreated, { excerpt: "Hej", attachments: { image: 1 } })).body).toBe("Hej");
  });
});

/**
 * The legacy bell aggregator is deleted, and so are its five tests — O-22.
 *
 * `modules/notifications/bell.ts#aggregateBellItems` collapsed the `/theta`
 * bell in memory, and five tests stood here driving it: reactions to the same
 * post collapse, replies collapse by root post, one person reacting three
 * times is one person, a collapsed row is read only when everything under it
 * is read, and a notification with no root post never collapses.
 *
 * It identified a PERSON BY `actor_username`, "the only stable handle a
 * notification carries" — which O-22 deleted. It could have been re-keyed on
 * the actor id, but there is nothing left to re-key FOR: Step 4 deleted the
 * route that built `BellItem`s (cc6a7bf), so the function had no caller but
 * these tests.
 *
 * THE BEHAVIOUR THEY DESCRIBE IS NOT GONE. `/api/v1/notifications` collapses
 * in SQL (`notificationsRepo.notificationCollapsedPage`) and folds its actors
 * in `modules/notifications/serialize.ts#foldActors`, which was already keyed
 * on the user id — and every one of the five properties is asserted against
 * the real endpoint, over HTTP, in `test/api-v1-notifications.test.ts`.
 */

describe("notification email", () => {
  const TO = "medlem@example.test";
  const payload = (title: string, url = "/opslag/1") => ({
    title,
    body: "en tekst",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: "t",
    data: { url, notification_id: 1 },
  });

  it("addresses the message to the recipient it was built for", () => {
    expect(buildNotificationEmail([payload("a")], TO, 1)?.to).toBe(TO);
  });

  it("uses the single notification's own sentence as the subject", () => {
    const mail = buildNotificationEmail([payload("Ada kommenterede dit opslag")], TO, 1);
    expect(mail?.subject).toBe("Ada kommenterede dit opslag");
    expect(mail?.text).toContain("Ada kommenterede dit opslag");
  });

  it("counts them once there is more than one", () => {
    const mail = buildNotificationEmail([payload("a"), payload("b"), payload("c")], TO, 1);
    expect(mail?.subject).toBe("Du har 3 nye notifikationer");
    expect(mail?.html).toContain("Se alle notifikationer");
  });

  /** OSO-740: four messages from Palle were four rows under a count. */
  /** Still the shape of a keyed payload with no `chat` line: a gated request (OSO-1050). */
  it("gathers one sender's messages in a conversation into one block", () => {
    const dm = (body: string) => ({
      ...payload("Palle sendte dig en besked", "/beskeder/7"),
      body,
      mergeKey: "dm:5:7",
    });
    const alone = buildNotificationEmail([dm("Hej"), dm(""), dm("Er du der?")], TO, 1);
    expect(alone?.subject).toBe("Palle sendte dig en besked");
    expect(alone?.text).toContain("Hej\n\nEr du der?");
    expect(alone?.html.match(/Palle sendte dig en besked/g)).toHaveLength(1);

    const mixed = buildNotificationEmail([dm("Hej"), payload("Ada kommenterede"), dm("Svar")], TO, 1);
    expect(mixed?.subject).toBe("Du har 3 nye notifikationer");
    expect(mixed?.text).toContain("- Palle sendte dig en besked\n  Hej\n  Svar\n");
    expect(mixed?.html).toContain("Hej<br>Svar");

    // The same sentence at the same link WITHOUT a key stays one row each.
    const queue = payload("Nyt opslag venter på godkendelse", "/grupper/g/admin/moderering");
    const apart = buildNotificationEmail([queue, queue], TO, 1);
    expect(apart?.subject).toBe("Du har 2 nye notifikationer");
    expect(apart?.html.match(/Nyt opslag venter/g)).toHaveLength(2);
  });

  /**
   * OSO-1050: one block per conversation. OSO-1365 (Niels, 2026-11-11, option
   * C): the block says who wrote and how many new messages, NEVER WHAT. The
   * push and the bell keep their excerpt; the inbox gets none.
   */
  describe("a conversation", () => {
    const SENDERS = ["Ada", "Bo", "Cille", "Dan"];
    const say = (conversation: string, sender: string, text: string, id = 7, event: string | null = null) => ({
      ...payload(`${sender} skrev i en gruppesamtale`, `/beskeder/${id}`),
      body: text,
      mergeKey: `dm:${id}`,
      chat: { conversation, sender, senderId: SENDERS.indexOf(sender), event },
    });

    it("says who wrote and how many, and no word of what", () => {
      const words = ["Hej", "Er I der?", "Ja", "Godt"];
      const mail = buildNotificationEmail(
        [say("Haveholdet", "Ada", words[0]!), say("Haveholdet", "Ada", words[1]!), say("Haveholdet", "Bo", words[2]!), say("Haveholdet", "Ada", words[3]!)],
        TO,
        1,
      )!;
      expect(mail.subject).toBe("Ada skrev i en gruppesamtale");
      expect(mail.text).toContain("Haveholdet\n\nAda og Bo har skrevet 4 nye beskeder.\n\nhttps://app.theta.dk/beskeder/7");
      expect(mail.html).toContain("Ada og Bo har skrevet 4 nye beskeder.");
      expect(mail.html).toContain("Åbn samtalen");
      for (const word of words) {
        expect(mail.text).not.toContain(word);
        expect(mail.html).not.toContain(word);
      }
    });

    it("counts one message in the singular, and names three before it counts the rest", () => {
      expect(buildNotificationEmail([say("Bo Berg", "Bo", "Hallo")], TO, 1)!.text).toContain("Bo har skrevet 1 ny besked.");
      const four = buildNotificationEmail(SENDERS.map((s) => say("Haveholdet", s, "x")), TO, 1)!;
      expect(four.text).toContain("Ada, Bo og 2 andre har skrevet 4 nye beskeder.");
      const three = buildNotificationEmail(SENDERS.slice(0, 3).map((s) => say("Haveholdet", s, "x")), TO, 1)!;
      expect(three.text).toContain("Ada, Bo og Cille har skrevet 3 nye beskeder.");
    });

    it("says a left or rejoined line as it is, after the count", () => {
      const mail = buildNotificationEmail(
        [say("Haveholdet", "Ada", "Hej"), say("Haveholdet", "Bo", "", 7, "Bo forlod jeres gruppesamtale")],
        TO,
        1,
      )!;
      expect(mail.text).toContain("Ada har skrevet 1 ny besked.\n\nBo forlod jeres gruppesamtale");
    });

    it("makes two conversations two blocks, each linking to its own", () => {
      const mail = buildNotificationEmail(
        [say("Haveholdet", "Ada", "Hej"), say("Bo Berg", "Bo", "Hallo", 8), say("Haveholdet", "Cille", "Hej igen")],
        TO,
        1,
      )!;
      expect(mail.subject).toBe("Du har 3 nye notifikationer");
      expect(mail.text).toContain(
        "- Haveholdet\n  Ada og Cille har skrevet 2 nye beskeder.\n  https://app.theta.dk/beskeder/7\n\n" +
          "- Bo Berg\n  Bo har skrevet 1 ny besked.\n  https://app.theta.dk/beskeder/8",
      );
      expect(mail.html.match(/Åbn samtalen/g)).toHaveLength(2);
      expect(mail.html).toContain('href="https://app.theta.dk/beskeder/8"');
      expect(mail.html).not.toContain("Hallo");
    });

    it("leaves the other notifications in the same mail exactly as they were", () => {
      const ada = payload("Ada kommenterede dit opslag");
      const mail = buildNotificationEmail([say("Haveholdet", "Bo", "Hej"), ada], TO, 1)!;
      expect(mail.html).toContain(row(ada.title, ada.body, "https://app.theta.dk/opslag/1"));
      expect(mail.text).toContain("- Ada kommenterede dit opslag\n  en tekst\n  https://app.theta.dk/opslag/1");
    });

    it("escapes the names", () => {
      const mail = buildNotificationEmail([say("<b>", "<i>", "x"), payload("Ada kommenterede")], TO, 1)!;
      expect(mail.html).not.toContain("<i>");
      expect(mail.html).not.toContain("<b>");
    });
  });

  it("carries the recipient's signed settings link and RFC 8058's one-click pair (OSO-924)", () => {
    for (const mail of [
      buildNotificationEmail([payload("a")], TO, 4711)!,
      buildNotificationEmail([payload("a"), payload("b")], TO, 4711)!,
      buildDigestEmail([{ heading: "H", clusters: [{ lead: { title: "t", url: "/x" } }] }], TO, 4711)!,
    ]) {
      const token = /\/email-indstillinger\/([^\s"<]+)/.exec(mail.text)?.[1];
      expect(token).toBeDefined();
      expect(verifyEmailPreferencesToken(token!)).toBe(4711);
      expect(mail.html).toContain(`/email-indstillinger/${token}`);
      expect(mail.headers).toEqual({
        "List-Unsubscribe": `<https://app.theta.dk/api/v1/email-preferences/${token}/unsubscribe>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      });
    }
  });

  it("produces nothing from an empty bundle", () => {
    expect(buildNotificationEmail([], TO, 1)).toBeNull();
    expect(buildDigestEmail([{ heading: "Nye opslag", clusters: [] }], TO, 1)).toBeNull();
  });

  it("escapes user content in the HTML part", () => {
    const mail = buildNotificationEmail(
      [{ ...payload('<img src=x onerror="alert(1)">'), body: "<script>x</script>" }],
      TO,
      1,
    );
    expect(mail?.html).not.toContain("<img src=x");
    expect(mail?.html).not.toContain("<script>");
    expect(escapeHtml('a"b')).toBe("a&quot;b");
  });
});

/**
 * ONE PERSON KEEPS THEIR NAME; A LIST GETS FIRST NAMES (OSO-628).
 *
 * The reported problem was density: a collapsed row read as a paragraph, and
 * most of the length was surnames. So the shortening is tied to there being a
 * list at all — a notification from one person still says exactly who, because
 * there is nothing there to skim past.
 */
describe("formatActorNames", () => {
  it("keeps the whole name when there is only one actor", () => {
    expect(formatActorNames("Ada Nielsen", [], 1)).toBe("Ada Nielsen");
  });

  it("shortens to first names as soon as it is a list", () => {
    expect(formatActorNames("Ada Nielsen", ["Bo Bendtsen"], 2)).toBe("Ada og Bo");
    expect(formatActorNames("Ada Nielsen", ["Bo Bendtsen", "Cecilie Dahl"], 3)).toBe(
      "Ada, Bo og Cecilie",
    );
  });

  it("names at most three and counts the rest", () => {
    expect(
      formatActorNames("Ada Nielsen", ["Bo Bendtsen", "Cecilie Dahl", "Dorte Eg"], 6),
    ).toBe("Ada, Bo, Cecilie og 3 andre");
  });

  /** Danish has a singular here that `${n} others` gets wrong. */
  it("says 'anden' for one remaining person and 'andre' for more", () => {
    expect(formatActorNames("Ada Nielsen", ["Bo Bendtsen"], 3)).toBe("Ada, Bo og 1 anden");
    expect(formatActorNames("Ada Nielsen", ["Bo Bendtsen"], 4)).toBe("Ada, Bo og 2 andre");
  });

  /**
   * A name is whatever the person typed. None of these are errors to correct —
   * they are shapes the rule must not choke on.
   */
  it("handles names that are not two tidy words", () => {
    expect(formatActorNames("Ada", ["Bo"], 2)).toBe("Ada og Bo");
    expect(formatActorNames("Ada Marie Nielsen", ["Bo"], 2)).toBe("Ada og Bo");
    expect(formatActorNames("  Ada   Nielsen  ", ["Bo"], 2)).toBe("Ada og Bo");
  });

  /**
   * Two Adas stay two Adas. Falling back to full names for the whole row would
   * make the list's shape depend on whose names happened to collide, and the
   * avatars are what tell them apart.
   */
  it("does not special-case a shared first name", () => {
    expect(formatActorNames("Ada Nielsen", ["Ada Sørensen"], 4)).toBe("Ada, Ada og 2 andre");
  });

  /**
   * PRE-EXISTING, found by this test: the fallback was `named[0] ?? SOMEBODY`,
   * and `??` only catches `undefined` — an actor whose display name is the
   * empty string rendered as an empty string, not as "Nogen". The constant
   * exists for exactly this case, so the guard is a falsy check now.
   */
  it("falls back to Nogen when there is no name at all", () => {
    expect(formatActorNames("", [], 1)).toBe("Nogen");
    expect(formatActorNames("   ", [], 1)).toBe("Nogen");
  });
});

describe("pacePushes (Nyheder fra Theta, 2026-12-12)", () => {
  it("sends a short list at once, held as asked", () => {
    expect(pacePushes([1, 2], 5, 800)).toEqual([{ startAfterSeconds: 5, slice: [1, 2] }]);
    expect(pacePushes([1, 2, 3], 0)).toEqual([{ startAfterSeconds: 0, slice: [1, 2, 3] }]);
    expect(pacePushes([], 0, 800)).toEqual([]);
  });

  it("cuts a long list into one slice a minute, every push kept", () => {
    const list = Array.from({ length: 2_001 }, (_, i) => i);
    const paced = pacePushes(list, 0, 800);
    expect(paced.map((p) => [p.startAfterSeconds, p.slice.length])).toEqual([
      [0, 800],
      [60, 800],
      [120, 401],
    ]);
    expect(paced.flatMap((p) => p.slice)).toEqual(list);
  });
});

describe("Kontakter links (OSO-2339)", () => {
  const href = (type: number, otherActorCount: number, data: Record<string, unknown> = { user_id: 42 }) =>
    notificationHref({ notificationId: 1, notificationType: type, rootPostId: null, postId: null, data, group: null, otherActorCount });

  it("opens the person for one request or acceptance, and Kontakter when rolled up or without an id", () => {
    for (const type of [NOTIFICATION_TYPES.contactRequest, NOTIFICATION_TYPES.contactAccepted]) {
      expect(href(type, 0)).toBe("/profil/42");
      expect(href(type, 2)).toBe("/kontakter");
      expect(href(type, 0, {})).toBe("/kontakter");
    }
    // An invite link's newcomers still roll up to the link's own page.
    expect(href(NOTIFICATION_TYPES.inviteeJoined, 2)).toBe("/inviter");
  });

  // R17: several waiting requests are one row, answered on Kontakter, so it carries no request id to answer.
  it("rolls waiting requests into one row with no request id; one alone keeps its id", () => {
    const render = (otherActorCount: number, otherActorNames: string[]) =>
      renderNotification({
        notificationId: 1,
        notificationType: NOTIFICATION_TYPES.contactRequest,
        rootPostId: null,
        postId: null,
        data: { display_name: "Anna Afsender", user_id: 42, contact_request_id: 7 },
        group: null,
        actorName: "Anna Afsender",
        otherActorCount,
        otherActorNames,
      });
    const many = render(4, ["Bo Holm", "Cy Lund"]);
    expect(many.text).toBe("Anna, Bo, Cy og 2 andre vil gerne være din kontakt");
    expect(many.key).toBe("contact_request_grouped");
    expect(many.href).toBe("/kontakter");
    expect(many.params).not.toHaveProperty("contactRequestId");
    expect(render(1, ["Bo Holm"]).text).toBe("Anna og Bo vil gerne være din kontakt");
    const one = render(0, []);
    expect(one).toMatchObject({ text: "Anna Afsender vil gerne være din kontakt", key: "contact_request", href: "/profil/42" });
    expect(one.params.contactRequestId).toBe(7);
    expect(withLocale("en", () => render(1, ["Bo Holm"]).text)).toBe("Anna and Bo would like to be your contacts");
  });
});
