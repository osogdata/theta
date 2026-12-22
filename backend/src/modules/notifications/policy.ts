import { notificationsConfig } from "./config.ts";
import {
  ABOUT_ME_TYPE_IDS,
  groupOverrideFieldFor,
  NOTIFICATION_TYPES,
  INSTANT_OPT_IN_TYPE_IDS,
  preferenceGroupFor,
  type PreferenceGroup,
} from "./types.ts";

/**
 * WHETHER A NOTIFICATION IS DELIVERED, AND WHEN
 *
 * Pure decisions over rows the caller already read: the user's preferences,
 * their override for the group the notification came from, when they were last
 * seen, and the clock. No database access, so every branch is covered by
 * `test/notification-policy.test.ts` without a fixture — which matters,
 * because these are the rules that decide whether somebody's phone lights up
 * at 3am.
 *
 * PRECEDENCE, most specific first (from
 * `discourse-plugin/lib/theta/notifications/delivery.rb`, plus 1b):
 *
 *   1. group override `muted`      -> nothing, ever, for that group
 *   1a. `aboutMeOverride: false`   -> nothing on either channel for the
 *                                     ABOUT_ME_TYPES from that group ("Når det
 *                                     angår mig" switched off, drizzle/0094)
 *   1b. `emailOverride: false`     -> no EMAIL for that group, whatever 2
 *                                     says (OSO-924: what "Slå alle emails
 *                                     fra" writes; push has no such step)
 *   2. group override TRI-STATE    -> the per-group answer for THIS kind of
 *                                     event (new posts / all activity / new
 *                                     events), for both channels unless 1b
 *                                     said no to email — "hold mig opdateret
 *                                     om nye opslag i denne gruppe" is not a
 *                                     statement about push versus email
 *   3. group override push/email   -> wins over the account-wide switch
 *   4. INSTANT_OPT_IN_TYPE_IDS      -> a type nobody may be signed up for by
 *                                     default is silent on both channels once
 *                                     steps 1-3 have said nothing (OSO-391)
 *   5. account-wide `push_<group>` / `email_<group>`, and for the bell
 *      `in_app_<group>` (OSO-1298; steps 1-4 as for push, `shouldShowInApp`)
 *   6. no preference row at all    -> the column defaults
 *
 * Step 2 is OSO-395. It sits ABOVE the channel overrides because it is the
 * more specific statement: a member who said "notify me about new posts here"
 * said it about the event, not about a transport, and a `pushOverride: false`
 * they set months ago for the same group must not quietly cancel it. It sits
 * above step 4 for the same reason OSO-391 put the channel overrides there —
 * an opt-in that an explicit yes cannot satisfy is not an opt-in.
 */

export interface PreferenceValues {
  pushActivity: boolean;
  pushReactions: boolean;
  pushMentions: boolean;
  pushGroups: boolean;
  pushEvents: boolean;
  pushModeration: boolean;
  pushMessages: boolean;
  pushPosts: boolean;
  pushInvites: boolean;
  /**
   * OSO-2326 (D10): "Nyheder fra Theta", opt-in. One answer for the push AND
   * the bell row that pairs with it (D11): no yes, no bell row either.
   */
  pushThetaNews: boolean;
  staffReports: boolean;
  /** "I appen": the bell and its badge (OSO-1298). Messages have none. */
  inAppActivity: boolean;
  inAppReactions: boolean;
  inAppMentions: boolean;
  inAppGroups: boolean;
  inAppEvents: boolean;
  inAppModeration: boolean;
  inAppPosts: boolean;
  inAppInvites: boolean;
  emailActivity: boolean;
  emailReactions: boolean;
  emailMentions: boolean;
  emailGroups: boolean;
  emailEvents: boolean;
  emailModeration: boolean;
  emailMessages: boolean;
  emailPosts: boolean;
  emailInvites: boolean;
  /** "Nyheder om Theta på e-mail" — consent, so always off until ticked (drizzle/0170). */
  emailNews: boolean;
  dailyDigest: boolean;
  digestHour: number;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  /**
   * IANA. §1.13/QN3: the zone `digestHour` and the quiet hours are read in.
   * NOT NULL in the database with a real default, so there is no "unset".
   */
  timezone: string;
}

export interface OverrideValues {
  muted: boolean;
  pushOverride: boolean | null;
  emailOverride: boolean | null;
  /**
   * The four tri-states the group header's bell writes (drizzle/0031). `null`
   * is inherit, same as the two channel overrides above.
   *
   * `digestOverride` is not read by this module at all — the digest is not a
   * notification and does not run through `shouldSend*`. It is resolved by
   * `digestExcludedGroupIdsForJob`, which is where "which groups does this member's
   * digest leave out" is decided, and it is listed here so the shape of one
   * override row is written down in one place.
   */
  postsOverride: boolean | null;
  commentsOverride: boolean | null;
  eventsOverride: boolean | null;
  digestOverride: boolean | null;
  /** "Når det angår mig". Only `false` is read — see `silencedAboutMe`. */
  aboutMeOverride: boolean | null;
}

/**
 * What a user with no `notification_preferences` row gets. These ARE the
 * column defaults in `src/db/schema/notifications.ts`, restated once so the
 * serializer, the policy and the digest scheduler cannot drift from them —
 * the plugin had this constant in three places (the migration default, the
 * controller's `find_or_initialize_by`, and `Jobs::ThetaDailyDigest::
 * DEFAULT_DIGEST_HOUR) and a comment begging future readers to keep them in
 * sync.
 */
export const DEFAULT_PREFERENCES: PreferenceValues = Object.freeze({
  pushActivity: true,
  pushReactions: true,
  pushMentions: true,
  pushGroups: true,
  pushEvents: true,
  pushModeration: true,
  pushMessages: true,
  /**
   * `pushPosts`/`emailPosts` default OFF, and the reason is the same for both: a notification per post is the loudest thing a
   * community app can decide FOR somebody, the daily digest already covers
   * "what happened in my groups", and the bell in the group header is a
   * one-tap opt-in per group. Restated from the column default in
   * drizzle/0031, like every other value in this constant.
   */
  pushPosts: false,
  /** "<name> kom på Theta via dit link" — on, like the other kinds (drizzle/0087). */
  pushInvites: true,
  /** On unless turned off (v2): `notification_preferences.push_theta_news` null counts as yes. */
  pushThetaNews: true,
  /** Only Theta's staff are ever sent one, and they turn it off on `/admin/reports`. */
  staffReports: true,
  /** The bell's switches restate push's defaults (drizzle/0144): on, posts off. */
  inAppActivity: true,
  inAppReactions: true,
  inAppMentions: true,
  inAppGroups: true,
  inAppEvents: true,
  inAppModeration: true,
  inAppPosts: false,
  inAppInvites: true,
  /** Email is messages, the rest off (drizzle/0079, OSO-925; the digest since 0191). */
  emailActivity: false,
  /**
   * OFF, while `pushReactions` is on (drizzle/0065). A reaction is worth a
   * glance at the bell, not a message in somebody's inbox, unless they ask.
   */
  emailReactions: false,
  emailMentions: false,
  emailGroups: false,
  emailEvents: false,
  emailModeration: false,
  emailMessages: true,
  emailPosts: false,
  emailInvites: false,
  emailNews: false,
  /** Opt-in (drizzle/0191): too much mail nobody asked for. */
  dailyDigest: false,
  digestHour: 8,
  quietHoursStart: null,
  quietHoursEnd: null,
  /**
   * Restated from the column default (drizzle/0016), like every other value in
   * this constant. A member with NO preferences row is in Copenhagen as far as
   * their quiet hours are concerned — which is the same answer they got before
   * the column existed, when the platform zone was the only one there was.
   */
  timezone: "Europe/Copenhagen",
});

/**
 * Every switch a notification email answers to — what the signed link in a
 * mail's footer may read and change, and what "Slå alle emails fra" turns off
 * (OSO-924). Login codes and the other transactional mails have no switch.
 */
export const EMAIL_PREFERENCE_FIELDS = [
  "emailActivity",
  "emailReactions",
  "emailMentions",
  "emailGroups",
  "emailEvents",
  "emailModeration",
  "emailMessages",
  "emailPosts",
  "emailInvites",
  "emailNews",
  "dailyDigest",
] as const satisfies readonly (keyof PreferenceValues)[];

/**
 * How long the oldest queued notification waits before its email goes — and so
 * also the least time between two emails to one member (`runEmailJob`).
 */
export const EMAIL_DELAY_MINUTES = 60;
/**
 * How long a DM push waits before it goes (OSO-1102). A client with the
 * conversation open marks it read within a second or two (the web polls the
 * thread at 1 Hz while visible, the app marks read on arrival while the thread
 * is on screen), and `runPushJob` skips a row that is read by then. So the
 * phone stays quiet while you are reading the chat on the laptop, without the
 * server tracking who is looking.
 */
export const DM_PUSH_HOLD_SECONDS = 5;

/** How long a push of this type waits after the commit: a DM's hold, else none. */
export function pushHoldSeconds(notificationType: number): number {
  return notificationType === NOTIFICATION_TYPES.directMessage ? DM_PUSH_HOLD_SECONDS : 0;
}

/**
 * A PUSH TO EVERYBODY GOES OUT A SLICE A MINUTE. Every push opens the app on
 * some phones, and every open reads `/me`, the feed, the bell and the group
 * list at once. On 2026-12-12 "Nyheder fra Theta" queued a push to every
 * member in one go: the workers sent them as fast as they could, traffic
 * tripled, the database's read copies ran out of CPU and requests took 5 to
 * 18 seconds; every other push (messages, replies) waited up to 15 minutes
 * behind the news in the one push queue. 800 a minute was what the platform
 * carried that evening.
 */
export const THETA_NEWS_PUSHES_PER_MINUTE = 800;

/** `list` cut into slices of `perMinute`, the n-th held n minutes more than `holdSeconds`. */
export function pacePushes<T>(
  list: T[],
  holdSeconds: number,
  perMinute?: number,
): { startAfterSeconds: number; slice: T[] }[] {
  if (list.length === 0) return [];
  if (!perMinute || perMinute <= 0 || list.length <= perMinute) {
    return [{ startAfterSeconds: holdSeconds, slice: list }];
  }
  const out: { startAfterSeconds: number; slice: T[] }[] = [];
  for (let i = 0; i * perMinute < list.length; i += 1) {
    out.push({
      startAfterSeconds: holdSeconds + i * 60,
      slice: list.slice(i * perMinute, (i + 1) * perMinute),
    });
  }
  return out;
}
/**
 * How long after a signup push the next one for the same key waits (OSO-1271
 * §3, `push-hold.ts`): at most one push per key an hour, the rest in a summary.
 */
export const PUSH_SUMMARY_WINDOW_MINUTES = 60;
/** A digest job that fires twice in quick succession must not send twice. */
export const DIGEST_DEDUP_MINUTES = 30;

const PUSH_KEY: Record<PreferenceGroup, keyof PreferenceValues> = {
  activity: "pushActivity",
  reactions: "pushReactions",
  mentions: "pushMentions",
  groups: "pushGroups",
  events: "pushEvents",
  moderation: "pushModeration",
  messages: "pushMessages",
  posts: "pushPosts",
  invites: "pushInvites",
  thetaNews: "pushThetaNews",
  staffReports: "staffReports",
};

/**
 * "I appen" (OSO-1298). A direct message is never a bell row (it has its own
 * inbox), so `messages` has no switch of its own and keeps the push answer,
 * which is what decided its `in_bell` before.
 */
const IN_APP_KEY: Record<PreferenceGroup, keyof PreferenceValues> = {
  activity: "inAppActivity",
  reactions: "inAppReactions",
  mentions: "inAppMentions",
  groups: "inAppGroups",
  events: "inAppEvents",
  moderation: "inAppModeration",
  messages: "pushMessages",
  posts: "inAppPosts",
  invites: "inAppInvites",
  // OSO-2326 (D11): the bell row goes with the push, on the one answer.
  thetaNews: "pushThetaNews",
  // One answer for both, as thetaNews.
  staffReports: "staffReports",
};

// OSO-2326 (D11): "Nyheder fra Theta" is never mailed, so it has no e-mail key. Nor has a report to the staff.
const EMAIL_KEY: Record<Exclude<PreferenceGroup, "thetaNews" | "staffReports">, keyof PreferenceValues> = {
  activity: "emailActivity",
  reactions: "emailReactions",
  mentions: "emailMentions",
  groups: "emailGroups",
  events: "emailEvents",
  moderation: "emailModeration",
  messages: "emailMessages",
  posts: "emailPosts",
  invites: "emailInvites",
};

export interface DeliveryInput {
  notificationType: number;
  /** `null` when the user has never saved settings. */
  preferences: PreferenceValues | null;
  /** `null` when the notification has no group, or the user set no override. */
  override: OverrideValues | null;
}

/**
 * An UNGOVERNED type — one with no entry in PREFERENCE_GROUP — is PUSHED.
 * That fallthrough is deliberate: a type somebody forgot to classify should
 * arrive loudly rather than vanish silently, which is the failure the type
 * registry exists to prevent.
 *
 * ONE TYPE IS OPT-IN RATHER THAN OPT-OUT (OSO-391, `INSTANT_OPT_IN_TYPE_IDS`),
 * on the same terms as `shouldSendEmail` below (which has one extra step, 1b
 * in the header): an explicit per-group override is read FIRST, so a member who asked this group
 * for push still gets it, and the opt-in rule only decides what happens when
 * nobody has said anything. Put the opt-in check first and the switch stops
 * working.
 */
export function shouldSendPush(input: DeliveryInput): boolean {
  return pushOrInApp(input, PUSH_KEY);
}

/**
 * IN THE BELL AND ITS BADGE (OSO-1298): push's rule, read against the "I
 * appen" switch instead of the push switch. The group override's push choice
 * still governs both, as it did when the bell WAS the push list: a group keeps
 * its channel pair, and "Push: Fra" for a group keeps it out of the bell too.
 */
export function shouldShowInApp(input: DeliveryInput): boolean {
  return pushOrInApp(input, IN_APP_KEY);
}

function pushOrInApp(
  input: DeliveryInput,
  key: Record<PreferenceGroup, keyof PreferenceValues>,
): boolean {
  const group = preferenceGroupFor(input.notificationType);
  if (!group) return true;

  if (input.override) {
    if (input.override.muted) return false;
    if (silencedAboutMe(input)) return false;
    const perGroup = triState(input);
    if (perGroup !== null) return perGroup;
    if (input.override.pushOverride !== null) return input.override.pushOverride;
  }

  if (INSTANT_OPT_IN_TYPE_IDS.has(input.notificationType)) return false;

  const prefs = input.preferences ?? DEFAULT_PREFERENCES;
  return prefs[key[group]] as boolean;
}

/**
 * An ungoverned type is NOT emailed — the opposite of push, and also
 * deliberate: an unclassified type has no unsubscribe switch, and mailing
 * somebody something they cannot turn off is worse than not mailing them.
 *
 * ONE TYPE IS OPT-IN RATHER THAN OPT-OUT (OSO-391, `INSTANT_OPT_IN_TYPE_IDS`),
 * and the ORDER of the two checks below is the whole design: an explicit
 * per-group override is read FIRST, so a member who asked this group for email
 * still gets it, and the opt-in rule only decides what happens when nobody has
 * said anything. Put the opt-in check first and the switch stops working.
 */
export function shouldSendEmail(input: DeliveryInput): boolean {
  const group = preferenceGroupFor(input.notificationType);
  if (!group) return false;
  // OSO-2326 (D11): never mailed, whatever anybody ticked.
  if (group === "thetaNews" || group === "staffReports") return false;

  if (input.override) {
    if (input.override.muted) return false;
    if (silencedAboutMe(input)) return false;
    /**
     * AN EXPLICIT "NO EMAIL FROM THIS GROUP" BEATS THE TRI-STATE — the one
     * place email and push part ways (OSO-924). It is what "Slå alle emails
     * fra" writes on every override, and an unsubscribe that a group's
     * "Alle nye opslag" quietly overrules is not one. Push keeps the order in
     * the header: a stale `pushOverride: false` must not cancel the bell.
     */
    if (input.override.emailOverride === false) return false;
    const perGroup = triState(input);
    if (perGroup !== null) return perGroup;
    if (input.override.emailOverride !== null)
      return input.override.emailOverride;
  }

  if (INSTANT_OPT_IN_TYPE_IDS.has(input.notificationType)) return false;

  const prefs = input.preferences ?? DEFAULT_PREFERENCES;
  return prefs[EMAIL_KEY[group]] as boolean;
}

/**
 * "Når det angår mig" switched off for this group. A one-way rule: `false`
 * silences, and `null` or `true` leave the answer to the steps below, so the
 * switch can never turn on an e-mail the member switched off account-wide.
 */
function silencedAboutMe(input: DeliveryInput): boolean {
  return (
    input.override?.aboutMeOverride === false &&
    ABOUT_ME_TYPE_IDS.has(input.notificationType)
  );
}

/**
 * The per-group answer for THIS type, or `null` when the member has not given
 * one. Channel-agnostic on purpose — see the precedence list in the header.
 *
 * Only three types have a tri-state at all (`GROUP_OVERRIDE_FIELD`); for
 * everything else this is always `null` and the resolution is byte-for-byte
 * what it was before OSO-395.
 */
function triState(input: DeliveryInput): boolean | null {
  if (!input.override) return null;
  const field = groupOverrideFieldFor(input.notificationType);
  return field ? input.override[field] : null;
}

/**
 * IS THIS WORTH A ROW AT ALL? — the opt-in gate for a GROUP-WIDE type
 *
 * `notify()` writes a row when any of the three channels wants it ("I appen",
 * push, e-mail; OSO-1298) and none when all three are off. A group-wide type
 * (`postCreated` / `groupComment`) reaches every active member of the group,
 * so the producers ask this first and skip the members it would write nothing
 * for, instead of building two hundred inputs to throw away.
 *
 * It is the union of the three channel decisions rather than a fourth rule,
 * so it and `notify()` cannot come apart.
 * Deliberately NOT `shouldPushNow`: quiet hours and "you are looking at the
 * app right now" suppress a PUSH, and neither is a reason to withhold the row.
 */
export function wantsNotification(input: DeliveryInput): boolean {
  return shouldShowInApp(input) || shouldSendPush(input) || shouldSendEmail(input);
}

/**
 * The wall-clock hour in the zone the preference hours are expressed in.
 *
 * DIVERGENCE (quirk QN3): the plugin compared these to `Time.current.hour`,
 * the Rails zone. The user picked them from a Danish clock, so quiet hours and
 * the digest hour fired one or two hours late all year. Fixed here; the zone
 * is configuration.
 */
export function localHour(now: Date, timeZone?: string): number {
  const zone = timeZone ?? notificationsConfig().THETA_LOCAL_TIME_ZONE;
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "numeric",
    hour12: false,
  }).format(now);
  // "24" is how some ICU versions render midnight in hour-cycle h24.
  return Number(hour) % 24;
}

/**
 * Quiet hours wrap around midnight. `22..7` means "quiet from 22:00 until
 * 07:00"; `8..17` means "quiet during the working day", which is a real thing
 * members ask for. Both are one predicate.
 */
export function inQuietHours(
  preferences: PreferenceValues | null,
  now: Date,
  timeZone?: string,
): boolean {
  if (!preferences) return false;
  const { quietHoursStart: start, quietHoursEnd: end } = preferences;
  if (start == null || end == null) return false;

  const hour = localHour(now, timeZone);
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}

/**
 * Everything the push path has to agree on before a device is woken.
 *
 * NOT "IS THEY LOOKING AT IT" (OSO-842). That used to be a two-minute rule on
 * `users.last_seen_at` — any request, from any device — so a member with
 * Theta open on a laptop never got a push on their phone. The device decides
 * now: the app shows nothing while it is in the foreground (its notification
 * handler), the service worker nothing while a Theta window has focus.
 * A DM push is held a few seconds instead and dropped if the conversation
 * was read meanwhile (`DM_PUSH_HOLD_SECONDS`), which is what keeps it off
 * the phone while the chat is open elsewhere.
 */
export function shouldPushNow(input: {
  notificationType: number;
  preferences: PreferenceValues | null;
  override: OverrideValues | null;
  now: Date;
  /**
   * AN EXPLICIT OVERRIDE, NOT THE ONLY SOURCE. `timeZone` used to be the only
   * way a zone reached `inQuietHours` and NOTHING ever passed one, so quiet
   * hours were evaluated in the platform zone for every member on the planet —
   * an argument the signature advertised and no call site supplied.
   *
   * The member's OWN zone now travels on their preferences row and is picked
   * up below, so a caller has nothing to remember. This parameter survives for
   * the tests that pin the wrap-around arithmetic without building a whole
   * preferences row, and it still wins when it is given.
   */
  timeZone?: string;
}): boolean {
  if (!notificationsConfig().pushEnabled) return false;
  if (!shouldSendPush(input)) return false;
  const zone = input.timeZone ?? input.preferences?.timezone;
  if (inQuietHours(input.preferences, input.now, zone)) return false;
  return true;
}
