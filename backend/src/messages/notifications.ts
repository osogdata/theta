import { defineMessages, klCase, klClock } from "../lib/i18n.ts";

/**
 * Greenlandic case endings on a name that is content (a group, a person):
 * `-mi`/`-mut`/`-p` after a vowel, `-imi`/`-imut`/`-ip` after a consonant
 * (docs/i18n/glossary-kl.md, "Grammar traps"). Hyphenated, as on `Theta-mi`.
 */
const klIn = (name: string) => `${klCase(name, "-mi", "-imi")}`;
const klTo = (name: string) => `${klCase(name, "-mut", "-imut")}`;
const klOf = (name: string) => `${klCase(name, "-p", "-ip")}`;
/**
 * A Greenlandic verb agrees in number with its subject, and `actors` is one
 * name or a list. The list is always joined by `aamma` (see `and` and
 * `andOthers` below), so that word is the plural marker.
 */
const klVerb = (actors: string, one: string, many: string) =>
  actors.includes(" aamma ") ? many : one;
/**
 * The subject of a transitive verb: one name takes the relative case
 * (`Anna Holm-ip taavaatit`); a list is plural, unmarked, and the verb agrees
 * through `klVerb` (`Anna aamma Bo taavaatsit`).
 */
const klErg = (actors: string) => (actors.includes(" aamma ") ? actors : klOf(actors));
/** A case ending on an event title, outside its «quotes»: `«Fællesspisning»-imi`. */
const klTitle = (title: string, afterVowel: string, afterConsonant: string) =>
  `«${title}»${klCase(title, afterVowel, afterConsonant).slice(title.length)}`;

/** A post or comment's attachments, by kind (OSO-1203). */
type Shared = { image: number; video: number; audio: number; file: number };
/** "a, b og c": the parts with counts, in a fixed order, joined by `and`. */
const listOf = (parts: string[], and: string) =>
  parts.length > 1 ? `${parts.slice(0, -1).join(", ")} ${and} ${parts.at(-1)}` : (parts[0] ?? "");

/**
 * A notification's sentence (modules/notifications/render.ts): the bell row,
 * the push title and the bundled mail all read it. Names, group names, event
 * titles and a moderator's note are content and are passed in as written.
 */
export default defineMessages({
  da: {
    somebody: "Nogen",
    /** "Anne, Bo og 3 andre". */
    andOthers: (names: string, n: number) => `${names} og ${n} ${n === 1 ? "anden" : "andre"}`,
    /** "Anne, Bo og Cy". */
    and: (names: string, last: string) => `${names} og ${last}`,

    reaction: (actors: string, onComment: boolean, emoji: string | null) =>
      emoji
        ? `${actors} reagerede med ${emoji} på ${onComment ? "din kommentar" : "dit opslag"}`
        : `${actors} reagerede på ${onComment ? "din kommentar" : "dit opslag"}`,
    membershipApproved: (group: string | null) =>
      group ? `Du er blevet godkendt i ${group}` : "Du er blevet godkendt i gruppen",
    /** OSO-1105. `until` is formatted ("22. oktober kl. 11.26"). */
    membershipSuspended: (group: string | null, until: string | null, reason: string | null) =>
      `Du er suspenderet fra at skrive i ${group ?? "gruppen"}` +
      (until ? ` indtil ${until}` : "") +
      (reason ? `. Begrundelse: ${reason}` : ""),
    membershipSuspensionEnded: (group: string | null) =>
      `Du kan skrive i ${group ?? "gruppen"} igen`,
    membershipSuspensionEndedRejoin: (group: string | null) =>
      `Du kan blive medlem af ${group ?? "gruppen"} igen`,
    /** OSO-1527: handled or dismissed alike, and never by whom. */
    groupReportResolved: (group: string | null) =>
      `Thetas team har set på din anmeldelse af ${group ?? "gruppen"}`,
    /**
     * OSO-1595: Theta's staff removed a post or comment reported as illegal.
     * To its author: which removal, the category and the staff's note, never
     * who reported. `removal` is "hidden" or "deleted".
     */
    contentRemovedByTheta: (
      isComment: boolean,
      removal: string,
      group: string | null,
      category: string,
      note: string | null,
    ) =>
      `Theta har ${removal === "deleted" ? "slettet" : "skjult"} ${isComment ? "din kommentar" : "dit opslag"}` +
      (group ? ` i ${group}` : "") +
      `. Årsag: ${category}` +
      (note ? `. Note fra Theta: ${note}` : ""),
    /** OSO-1595: to the group's admins and moderators. Never the content, never who reported. */
    groupContentRemovedByTheta: (
      author: string,
      isComment: boolean,
      removal: string,
      group: string | null,
      category: string,
      note: string | null,
    ) =>
      `Theta har ${removal === "deleted" ? "slettet" : "skjult"} ${isComment ? "en kommentar" : "et opslag"} af ${author}` +
      (group ? ` i ${group}` : "") +
      `. Årsag: ${category}` +
      (note ? `. Note fra Theta: ${note}` : ""),
    /** OSO-1595: to each reporter. Never the staff's note. */
    contentReportRemoved: (isComment: boolean, group: string | null) =>
      `Theta har fjernet ${isComment ? "den kommentar" : "det opslag"}, du anmeldte` + (group ? ` i ${group}` : ""),
    /** `advice`: where else to report it, when Theta wrote no reply. */
    contentReportDismissed: (isComment: boolean, group: string | null, advice: boolean) =>
      `Theta har set på din anmeldelse af ${isComment ? "en kommentar" : "et opslag"}` +
      (group ? ` i ${group}` : "") +
      " og fjerner det ikke" +
      (advice ? ". Bryder det gruppens regler, kan du anmelde det til gruppens admins" : ""),
    /** After either receipt: the staff's own words to the reporter. */
    replyFromTheta: (reply: string) => `. Svar fra Theta: ${reply}`,
    /** The report form's own names for the six categories (OSO-1594). */
    illegalCategory: (category: string) =>
      ({
        threats: "Trusler eller vold",
        hate_speech: "Hadtale",
        child_sexual_material: "Seksuelt materiale med børn",
        intimate_images: "Deling af intime billeder uden samtykke",
        fraud: "Svindel",
        other: "Andet ulovligt",
      })[category] ?? category,
    /** drizzle/0194: the seat the opt-in cleanup took. */
    groupChatOptIn: (group: string | null) =>
      `Chatten i ${group ?? "gruppen"} er nu frivillig. Deltag igen, når du vil`,
    /** Contracts §4: the app's own sentence, under its name. */
    appNotification: (app: string, text: string) => `${app}: ${text}`,
    membershipRequest: (actor: string, group: string | null) =>
      group ? `${actor} anmoder om at deltage i ${group}` : `${actor} anmoder om at deltage i gruppen`,
    groupMention: (actors: string, topic: string | null) =>
      topic ? `${actors} nævnte dig i ${topic}` : `${actors} nævnte dig`,
    replyToComment: (actors: string) => `${actors} svarede på din kommentar`,
    commentOnPost: (actors: string) => `${actors} kommenterede dit opslag`,
    /** A bundled row: comments on the post and replies to comments, together. */
    replySummary: (actors: string, onPost: number, onComment: number) =>
      `${actors} ${[
        ...(onPost > 0 ? ["kommenterede dit opslag"] : []),
        ...(onComment > 0
          ? [onComment > 1 ? "svarede på dine kommentarer" : "svarede på din kommentar"]
          : []),
      ].join(" og ")}`,
    coComment: (actors: string) => `${actors} kommenterede også et opslag du har kommenteret på`,
    postCreated: (actor: string, group: string | null) =>
      group ? `${actor} skrev et nyt opslag i ${group}` : `${actor} skrev et nyt opslag`,
    /** OSO-1634: a post shared in the group chat by hand, named by the sharer. */
    postShared: (actor: string, group: string | null) =>
      group ? `${actor} delte et opslag i ${group}` : `${actor} delte et opslag`,
    groupComment: (actors: string, group: string | null) =>
      group ? `${actors} kommenterede i ${group}` : `${actors} kommenterede et opslag`,
    inviteAccepted: (actor: string) => `${actor} har accepteret din invitation`,
    /** OSO-454: written when the newcomer's account is activated. */
    inviteeJoined: (actor: string) => `${actor} kom på Theta via dit link`,
    // Past tense, right for one name and for a collapsed list (OSO-1271).
    inviteeJoinedGrouped: (actors: string) => `${actors} kom på Theta via dine invitationer`,
    /** OSO-2339 (D6): "Tilføj som kontakt", and its answer to the sender. */
    contactRequest: (actor: string) => `${actor} vil gerne være din kontakt`,
    /** R17: several waiting requests in one row, as the single one reads. */
    contactRequestGrouped: (actors: string) => `${actors} vil gerne være din kontakt`,
    contactAccepted: (actor: string) => `${actor} har accepteret din kontaktanmodning`,
    /** OSO-1495: a parent group's admins; the sub-group's invitation brought them in. */
    joinedViaSubGroup: (actor: string, group: string | null, sub: string | null) =>
      `${actor} kom ind i ${group ?? "gruppen"} via ${sub ?? "en undergruppe"}`,
    joinedViaSubGroupGrouped: (actors: string, group: string | null) =>
      `${actors} kom ind i ${group ?? "gruppen"} via undergrupper`,
    inviteReceived: (actor: string, group: string | null) =>
      group ? `${actor} har inviteret dig til ${group}` : `${actor} har inviteret dig til en gruppe`,
    contentFlaggedAutomatic: (group: string | null) =>
      group ? `Indhold fanget af ordlisten i ${group}` : "Indhold fanget af ordlisten",
    contentFlagged: (group: string | null) =>
      group ? `Anmeldt indhold i ${group}` : "Anmeldt indhold",
    pendingComment: (group: string | null) =>
      group
        ? `Ny kommentar venter på godkendelse i ${group}`
        : "Ny kommentar venter på godkendelse",
    pendingPost: (group: string | null) =>
      group ? `Nyt opslag venter på godkendelse i ${group}` : "Nyt opslag venter på godkendelse",
    dmReport: (group: string | null) => (group ? `Spam-anmeldelse i ${group}` : "Spam-anmeldelse"),
    /** A spam report's excerpt: who reported whom. */
    dmReportExcerpt: (reporter: string, reported: string) => `${reporter} har anmeldt ${reported}`,
    /**
     * A moderation decision. `removal` is how it ended; `rule` is the rule it
     * cites (position and title), and `note` the moderator's own words.
     */
    postRejected: (
      isComment: boolean,
      removal: string | null,
      rule: { position: number; title: string } | null,
      note: string | null,
    ) => {
      const subject = isComment ? "Din kommentar" : "Dit opslag";
      const verb =
        removal === "hidden" ? "er skjult" : removal === "deleted" ? "er slettet" : "blev afvist";
      const cited = rule ? `regel ${rule.position} (${rule.title})` : null;
      return cited
        ? note
          ? `${subject} ${verb} med henvisning til ${cited}: ${note}`
          : `${subject} ${verb} med henvisning til ${cited}`
        : note
          ? `${subject} ${verb}: ${note}`
          : `${subject} ${verb} af en moderator`;
    },
    mediaFailedMessage: "Videoen i din besked kunne ikke behandles",
    mediaFailedPost: "Videoen i dit opslag kunne ikke behandles",
    dmAdded: (actor: string) => `${actor} tilføjede dig til en samtale`,
    dmGroup: (actor: string) => `${actor} skrev i en gruppesamtale`,
    dmDirect: (actor: string) => `${actor} sendte dig en besked`,
    dmReaction: (actor: string, emoji: string) => `${actor} reagerede med ${emoji} på din besked`,
    dmLeft: (actor: string, group: boolean) => `${actor} forlod jeres ${group ? "gruppesamtale" : "samtale"}`,
    dmRejoined: (actor: string, group: boolean) =>
      `${actor} kom tilbage til jeres ${group ? "gruppesamtale" : "samtale"}`,
    /** A group call in notify mode (OSO-1655): the push that opens the thread. */
    callStarted: (actor: string) => `${actor} startede et opkald`,
    /** A ring on the web: the title and body an older service worker shows as is. */
    callRinging: (actor: string) => `${actor} ringer`,
    callAudio: "Taleopkald",
    callVideo: "Videoopkald",
    /** A missed 1:1 call (OSO-1655, spec §8.2): the push body, under the caller's name. */
    callMissed: (video: boolean): string => (video ? "📹 Mistet videoopkald" : "📞 Mistet taleopkald"),
    /** The same, as a sentence that names the caller (the mail's subject). */
    callMissedFrom: (actor: string, video: boolean) => `Mistet ${video ? "videoopkald" : "taleopkald"} fra ${actor}`,
    /**
     * The DM PUSH (OSO-950), not the bell or the mail: the title is the
     * conversation, so these lines carry no sender — the phone shows the face
     * and the name beside them. `renderNotification` keeps the sentences above.
     */
    dmPushOnlyYou: "Kun dig",
    dmPushUnknown: "Ukendt",
    dmPushNoText: "Sendte en besked",
    /**
     * A reaction whose message cannot be quoted (an old row, no key). With a
     * quote the line is "❤️ → Vi ses…", in every language (`dm-push.ts`).
     */
    dmPushReaction: (emoji: string) => `Reagerede med ${emoji} på din besked`,
    /** A group chat's reaction, headed by the chat alone (OSO-1177): who reacted goes in the line. */
    dmPushReactionBy: (actor: string, emoji: string) => `${actor} reagerede med ${emoji} på din besked`,
    dmPushAdded: (actor: string) => `${actor} tilføjede dig til samtalen`,
    /** The same, under a face that already names them (the push's `comm.text`). */
    dmPushAddedYou: "Tilføjede dig til samtalen",
    dmPushRequest: "Vil gerne skrive med dig",
    eventCreated: (actor: string, title: string) => `${actor} oprettede begivenheden «${title}»`,
    /** OSO-1283: `when` is `seriesWhen` ("hver tirsdag kl. 17.00"). */
    eventSeriesCreated: (actor: string, title: string, when: string) =>
      `${actor} oprettede serien «${title}», ${when}`,
    /** OSO-1283. `nth` is the weekday's position in its month (2 = 2. tirsdag). */
    seriesWhen: (repeat: string, weekday: string, nth: number, time: string) =>
      repeat === "monthly"
        ? `den ${nth}. ${weekday} i måneden kl. ${time}`
        : `hver ${repeat === "biweekly" ? "2. " : repeat === "triweekly" ? "3. " : ""}${weekday} kl. ${time}`,
    eventMention: (actor: string, title: string) => `${actor} nævnte dig i «${title}»`,
    /** OSO-1643: a new post in a groupless event's discussion. */
    eventPost: (actor: string, title: string) => `${actor} skrev et nyt opslag i «${title}»`,
    eventReminder: (title: string) => `«${title}» starter om 1 time`,
    eventUpdated: (title: string) => `«${title}» er blevet opdateret`,
    eventCancelled: (title: string) => `«${title}» er blevet aflyst`,
    eventCancelledFrom: (title: string, from: string) => `«${title}» er aflyst fra ${from}`,
    eventRsvp: (actor: string, title: string) => `${actor} deltager i «${title}»`,
    eventFull: (title: string) => `«${title}» er nu fuldt booket`,
    eventEditorAdded: (actor: string, title: string) => `${actor} har gjort dig til redaktør af «${title}»`,
    /** OSO-2342: an organizer invited you by name. */
    eventInvitation: (actor: string, title: string) => `${actor} har inviteret dig til «${title}»`,
    /** Invite-only events. `actors` is one name or a collapsed list, as for `eventRsvp`. */
    eventAttendanceRequested: (actors: string, title: string) => `${actors} anmoder om at deltage i «${title}»`,
    /** From the organisers, never a named editor. */
    eventAttendanceApproved: (title: string) => `Din anmodning om at deltage i «${title}» blev godkendt`,
    /**
     * The sentence alone — it is the mail's subject and heading too. The
     * organisers' note is the EXCERPT (`eventAttendanceDeclinedExcerpt`).
     */
    eventAttendanceDeclined: (title: string) => `Din anmodning om at deltage i «${title}» blev afvist`,
    /** `message` is the organisers' own note, as they wrote it. */
    eventAttendanceDeclinedExcerpt: (message: string) => `Besked fra arrangørerne: ${message}`,
    /** A post or comment with no text, only attachments: "Delte et billede og en video". */
    sharedAttachments: (c: Shared) =>
      `Delte ${listOf(
        [
          c.image ? (c.image === 1 ? "et billede" : `${c.image} billeder`) : "",
          c.video ? (c.video === 1 ? "en video" : `${c.video} videoer`) : "",
          c.audio ? (c.audio === 1 ? "en lydfil" : `${c.audio} lydfiler`) : "",
          c.file ? (c.file === 1 ? "en fil" : `${c.file} filer`) : "",
        ].filter(Boolean),
        "og",
      )}`,
    /** A report in Theta's own queue, to its staff: what kind, and nothing else. */
    staffReport: (subject: string) =>
      `Ny anmeldelse til Theta: ${{ post: "et opslag", comment: "en kommentar", messages: "beskeder", group: "en gruppe" }[subject] ?? "se køen"}`,
    /** The hour's summary push. */
    staffReports: (count: number) => `${count} nye anmeldelser til Theta`,
    fallback: "Ny notifikation",
    /** OSO-1640: "Vis mig mindre som dette" was sent a choice this notification does not offer. */
    muteOptionUnavailable: "Den indstilling kan ikke ændres fra denne notifikation",
  },
  en: {
    somebody: "Someone",
    andOthers: (names, n) => `${names} and ${n} ${n === 1 ? "other" : "others"}`,
    and: (names, last) => `${names} and ${last}`,

    reaction: (actors, onComment, emoji) =>
      emoji
        ? `${actors} reacted ${emoji} to your ${onComment ? "comment" : "post"}`
        : `${actors} reacted to your ${onComment ? "comment" : "post"}`,
    membershipApproved: (group) =>
      group ? `You've been accepted into ${group}` : "You've been accepted into the group",
    membershipSuspended: (group, until, reason) =>
      `You're suspended from posting in ${group ?? "the group"}` +
      (until ? ` until ${until}` : "") +
      (reason ? `. Reason: ${reason}` : ""),
    membershipSuspensionEnded: (group) => `You can post in ${group ?? "the group"} again`,
    membershipSuspensionEndedRejoin: (group) => `You can join ${group ?? "the group"} again`,
    groupReportResolved: (group) => `Theta's team has looked at your report of ${group ?? "the group"}`,
    contentRemovedByTheta: (isComment, removal, group, category, note) =>
      `Theta has ${removal === "deleted" ? "deleted" : "hidden"} ${isComment ? "your comment" : "your post"}` +
      (group ? ` in ${group}` : "") +
      `. Reason: ${category}` +
      (note ? `. Note from Theta: ${note}` : ""),
    groupContentRemovedByTheta: (author, isComment, removal, group, category, note) =>
      `Theta has ${removal === "deleted" ? "deleted" : "hidden"} ${isComment ? "a comment" : "a post"} by ${author}` +
      (group ? ` in ${group}` : "") +
      `. Reason: ${category}` +
      (note ? `. Note from Theta: ${note}` : ""),
    contentReportRemoved: (isComment, group) =>
      `Theta has removed the ${isComment ? "comment" : "post"} you reported` + (group ? ` in ${group}` : ""),
    contentReportDismissed: (isComment, group, advice) =>
      `Theta has looked at your report of ${isComment ? "a comment" : "a post"}` +
      (group ? ` in ${group}` : "") +
      " and is not removing it" +
      (advice ? ". If it breaks the group's rules, you can report it to the group's admins" : ""),
    replyFromTheta: (reply) => `. Reply from Theta: ${reply}`,
    illegalCategory: (category) =>
      ({
        threats: "Threats or violence",
        hate_speech: "Hate speech",
        child_sexual_material: "Sexual material involving children",
        intimate_images: "Sharing intimate images without consent",
        fraud: "Fraud",
        other: "Other illegal content",
      })[category] ?? category,
    groupChatOptIn: (group) =>
      `The chat in ${group ?? "the group"} is now optional. Join again whenever you like`,
    appNotification: (app, text) => `${app}: ${text}`,
    membershipRequest: (actor, group) =>
      group ? `${actor} is asking to join ${group}` : `${actor} is asking to join the group`,
    groupMention: (actors, topic) =>
      topic ? `${actors} mentioned you in ${topic}` : `${actors} mentioned you`,
    replyToComment: (actors) => `${actors} replied to your comment`,
    commentOnPost: (actors) => `${actors} commented on your post`,
    replySummary: (actors, onPost, onComment) =>
      `${actors} ${[
        ...(onPost > 0 ? ["commented on your post"] : []),
        ...(onComment > 0
          ? [onComment > 1 ? "replied to your comments" : "replied to your comment"]
          : []),
      ].join(" and ")}`,
    coComment: (actors) => `${actors} also commented on a post you've commented on`,
    postCreated: (actor, group) =>
      group ? `${actor} wrote a new post in ${group}` : `${actor} wrote a new post`,
    postShared: (actor, group) =>
      group ? `${actor} shared a post in ${group}` : `${actor} shared a post`,
    groupComment: (actors, group) =>
      group ? `${actors} commented in ${group}` : `${actors} commented on a post`,
    inviteAccepted: (actor) => `${actor} has accepted your invitation`,
    inviteeJoined: (actor) => `${actor} joined Theta through your link`,
    inviteeJoinedGrouped: (actors) => `${actors} joined Theta through your invitations`,
    contactRequest: (actor) => `${actor} would like to be your contact`,
    contactRequestGrouped: (actors) => `${actors} would like to be your contacts`,
    contactAccepted: (actor) => `${actor} accepted your contact request`,
    joinedViaSubGroup: (actor, group, sub) =>
      `${actor} joined ${group ?? "the group"} through ${sub ?? "a sub-group"}`,
    joinedViaSubGroupGrouped: (actors, group) => `${actors} joined ${group ?? "the group"} through sub-groups`,
    inviteReceived: (actor, group) =>
      group ? `${actor} has invited you to ${group}` : `${actor} has invited you to a group`,
    contentFlaggedAutomatic: (group) =>
      group ? `Content caught by the word list in ${group}` : "Content caught by the word list",
    contentFlagged: (group) => (group ? `Reported content in ${group}` : "Reported content"),
    pendingComment: (group) =>
      group ? `New comment awaiting approval in ${group}` : "New comment awaiting approval",
    pendingPost: (group) =>
      group ? `New post awaiting approval in ${group}` : "New post awaiting approval",
    dmReport: (group) => (group ? `Spam report in ${group}` : "Spam report"),
    dmReportExcerpt: (reporter, reported) => `${reporter} has reported ${reported}`,
    postRejected: (isComment, removal, rule, note) => {
      const subject = isComment ? "Your comment" : "Your post";
      const verb =
        removal === "hidden" ? "has been hidden" : removal === "deleted" ? "has been deleted" : "was rejected";
      const cited = rule ? `rule ${rule.position} (${rule.title})` : null;
      return cited
        ? note
          ? `${subject} ${verb} under ${cited}: ${note}`
          : `${subject} ${verb} under ${cited}`
        : note
          ? `${subject} ${verb}: ${note}`
          : `${subject} ${verb} by a moderator`;
    },
    mediaFailedMessage: "The video in your message couldn't be processed",
    mediaFailedPost: "The video in your post couldn't be processed",
    dmAdded: (actor) => `${actor} added you to a conversation`,
    dmGroup: (actor) => `${actor} wrote in a group conversation`,
    dmDirect: (actor) => `${actor} sent you a message`,
    dmReaction: (actor, emoji) => `${actor} reacted ${emoji} to your message`,
    dmLeft: (actor, group) => `${actor} left your ${group ? "group chat" : "conversation"}`,
    dmRejoined: (actor, group) => `${actor} re-entered your ${group ? "group chat" : "conversation"}`,
    callStarted: (actor) => `${actor} started a call`,
    callRinging: (actor) => `${actor} is calling`,
    callAudio: "Voice call",
    callVideo: "Video call",
    callMissed: (video) => (video ? "📹 Missed video call" : "📞 Missed voice call"),
    callMissedFrom: (actor, video) => `Missed ${video ? "video" : "voice"} call from ${actor}`,
    dmPushOnlyYou: "Only you",
    dmPushUnknown: "Unknown",
    dmPushNoText: "Sent a message",
    dmPushReaction: (emoji) => `Reacted ${emoji} to your message`,
    dmPushReactionBy: (actor, emoji) => `${actor} reacted ${emoji} to your message`,
    dmPushAdded: (actor) => `${actor} added you to the conversation`,
    dmPushAddedYou: "Added you to the conversation",
    dmPushRequest: "Wants to message you",
    eventCreated: (actor, title) => `${actor} created the event “${title}”`,
    eventSeriesCreated: (actor, title, when) => `${actor} created the series “${title}”, ${when}`,
    seriesWhen: (repeat, weekday, nth, time) =>
      repeat === "monthly"
        ? `on the ${["first", "second", "third", "fourth", "fifth"][nth - 1]} ${weekday} of the month at ${time}`
        : `every ${repeat === "biweekly" ? "second " : repeat === "triweekly" ? "third " : ""}${weekday} at ${time}`,
    eventMention: (actor, title) => `${actor} mentioned you in “${title}”`,
    eventPost: (actor, title) => `${actor} wrote a new post in “${title}”`,
    eventReminder: (title) => `“${title}” starts in an hour`,
    eventUpdated: (title) => `“${title}” has been updated`,
    eventCancelled: (title) => `“${title}” has been cancelled`,
    eventCancelledFrom: (title, from) => `“${title}” is cancelled from ${from} on`,
    // Past tense: right for one name and for a list (OSO-991).
    eventRsvp: (actors, title) => `${actors} signed up for “${title}”`,
    eventFull: (title) => `“${title}” is now fully booked`,
    eventEditorAdded: (actor, title) => `${actor} made you an editor of “${title}”`,
    eventInvitation: (actor, title) => `${actor} invited you to “${title}”`,
    // Past tense: right for one name and for a list, as `eventRsvp`.
    eventAttendanceRequested: (actors, title) => `${actors} requested to attend “${title}”`,
    eventAttendanceApproved: (title) => `Your request to attend “${title}” was approved`,
    eventAttendanceDeclined: (title) => `Your request to attend “${title}” was declined`,
    eventAttendanceDeclinedExcerpt: (message) => `Message from the organizers: ${message}`,
    sharedAttachments: (c) =>
      `Shared ${listOf(
        [
          c.image ? (c.image === 1 ? "a photo" : `${c.image} photos`) : "",
          c.video ? (c.video === 1 ? "a video" : `${c.video} videos`) : "",
          c.audio ? (c.audio === 1 ? "an audio file" : `${c.audio} audio files`) : "",
          c.file ? (c.file === 1 ? "a file" : `${c.file} files`) : "",
        ].filter(Boolean),
        "and",
      )}`,
    staffReport: (subject) =>
      `New report to Theta: ${{ post: "a post", comment: "a comment", messages: "messages", group: "a group" }[subject] ?? "see the queue"}`,
    staffReports: (count) => `${count} new reports to Theta`,
    fallback: "New notification",
    muteOptionUnavailable: "That setting cannot be changed from this notification",
  },
  kl: {
    somebody: "Arlaat",
    andOthers: (names, n) => (n === 1 ? `${names} aamma alla 1` : `${names} aamma allat ${n}`),
    and: (names, last) => `${names} aamma ${last}`,

    reaction: (actors, onComment, emoji) => {
      const target = onComment ? "illit oqaaseqaatinnut" : "illit allagarsiussannut";
      const verb = klVerb(actors, "qisuariarpoq", "qisuariarput");
      return emoji ? `${actors} ${target} ${emoji} atorlugu ${verb}` : `${actors} ${target} ${verb}`;
    },
    membershipApproved: (group) =>
      group ? `${klIn(group)} akuerineqarputit` : "Eqimattami akuerineqarputit",
    membershipSuspended: (group, until, reason) =>
      `${group ? klIn(group) : "Eqimattami"} allannissannut tunuartitaagallarputit` +
      (until ? ` ${klClock(until, "-p", "-ip")} tungaanut` : "") +
      (reason ? `. Pissutaasoq: ${reason}` : ""),
    membershipSuspensionEnded: (group) =>
      `${group ? klIn(group) : "Eqimattami"} allassinnaanngoqqipputit`,
    membershipSuspensionEndedRejoin: (group) =>
      `${group ? klIn(group) : "Eqimattami"} ilaasortanngoqqissinnaanngorputit`,
    groupReportResolved: (group) =>
      `Thetami sulisuisa ${group ? klCase(group, "-mik", "-imik") : "eqimattamik"} nalunaaruteqarsimaneq misissorpaat`,
    // Reviewed by Naja, round 4 (2026-12).
    contentRemovedByTheta: (isComment, removal, group, category, note) =>
      "Theta-p " +
      (group ? `${klIn(group)} ` : "") +
      `${isComment ? "oqaaseqaatit" : "allagarsiussat"} ${removal === "deleted" ? "peerpaa" : "isertorpaa"}. Peqqutaa: ${category}` +
      (note ? `. Theta-p oqaaseqaataa: ${note}` : ""),
    groupContentRemovedByTheta: (author, isComment, removal, group, category, note) =>
      `Theta-p ${klOf(author)} ` +
      (group ? `${klIn(group)} ` : "") +
      `${isComment ? "oqaaseqaataa" : "allagarsiussaa"} ${removal === "deleted" ? "peerpaa" : "isertorpaa"}. Peqqutaa: ${category}` +
      (note ? `. Theta-p oqaaseqaataa: ${note}` : ""),
    contentReportRemoved: (isComment, group) =>
      `Theta-p ${isComment ? "oqaaseqaat" : "allagarsiussaq"} ` + (group ? `${klIn(group)} ` : "") + "nalunaarutigisat peerpaa",
    contentReportDismissed: (isComment, group, advice) =>
      `Theta-p ${isComment ? "oqaaseqaammik" : "allagarsiussamik"} ` +
      (group ? `${klIn(group)} ` : "") +
      `nalunaarutiginninnerit misissorpaa, ${isComment ? "oqaaseqaalli" : "allagarsiussarli"} peerneqassanngilaq` +
      (advice ? ". Eqimattap malittarisassaanik unioqqutitsippat eqimattap aqutsisuinut nalunaarutigisinnaavat" : ""),
    replyFromTheta: (reply) => `. Theta-p akissutaa: ${reply}`,
    // The web's reviewed illegalReport.category.
    illegalCategory: (category) =>
      ({
        threats: "Sioorasaarineq iml. nakuuserneq",
        hate_speech: "Uumissuilluni oqalunneq",
        child_sexual_material: "Meeqqanik kinguaassiutitigut kannguttaatsuliornermut tunngasut",
        intimate_images: "Akuerineqarnani assinik qaninngoornermut tunngasunik siammarterineq",
        fraud: "Peqquserlunneq",
        other: "Inerteqqutaasut allat",
      })[category] ?? category,
    // drizzle/0194: unreviewed draft, shown in Danish (klPending) until a speaker has read it.
    groupChatOptIn: (group) =>
      `${group ? klIn(group) : "Eqimattami"} oqaloqatigiiffik piumassuseqarfiulerpoq. Kissaatigigukku ilanngutiqqigit`,
    appNotification: (app, text) => `${app}: ${text}`,
    membershipRequest: (actor, group) =>
      group
        ? `${actor} ${klIn(group)} ilaasortanngorniarluni qinnuteqarpoq`
        : `${actor} eqimattami ilaasortanngorniarluni qinnuteqarpoq`,
    groupMention: (actors, topic) =>
      topic
        ? `${klErg(actors)} ${klIn(topic)} ${klVerb(actors, "taavaatit", "taavaatsit")}`
        : `${klErg(actors)} ${klVerb(actors, "taavaatit", "taavaatsit")}`,
    replyToComment: (actors) =>
      `${klErg(actors)} oqaaseqaatit ${klVerb(actors, "akivaa", "akivaat")}`,
    commentOnPost: (actors) =>
      `${klErg(actors)} illit ilanngussat ${klVerb(actors, "oqaaseqarfigaa", "oqaaseqarfigaat")}`,
    replySummary: (actors, onPost, onComment) => {
      const commented = klVerb(actors, "oqaaseqarpoq", "oqaaseqarput");
      const replied = klVerb(actors, "akivoq", "akipput");
      if (onPost > 0 && onComment > 0) {
        return `${actors} illit allagarsiussannut ${commented} oqaaseqaatinnullu ${replied}`;
      }
      if (onPost > 0) return `${actors} illit allagarsiussannut ${commented}`;
      return `${actors} illit oqaaseqaatinnut ${replied}`;
    },
    coComment: (actors) =>
      `${klErg(actors)} allagaq oqaaseqarfigisat aamma ${klVerb(actors, "oqaaseqarfigaa", "oqaaseqarfigaat")}`,
    postCreated: (actor, group) =>
      group
        ? `${actor} ${klIn(group)} nutaamik ilanngussisimavoq`
        : `${actor} nutaamik ilanngussisimavoq`,
    postShared: (actor, group) =>
      group
        ? `${actor} ${klIn(group)} allagarsiussamik siammarterivoq`
        : `${actor} allagarsiussamik siammarterivoq`,
    groupComment: (actors, group) =>
      group
        ? `${actors} ${klIn(group)} ${klVerb(actors, "oqaaseqarpoq", "oqaaseqarput")}`
        : `${actors} ilanngussamut ${klVerb(actors, "oqaaseqaateqarpoq", "oqaaseqaateqarput")}`,
    inviteAccepted: (actor) => `${actor} qaaqqusissutinnut akuersivoq`,
    inviteeJoined: (actor) => `${actor} linkitigut Theta-mut iserpoq`,
    inviteeJoinedGrouped: (actors) =>
      `${actors} Thetamut ${klVerb(actors, "pivoq", "pipput")} qaaqqusinitit aqqutigalugit`,
    // OSO-2339: unreviewed drafts, shown in Danish (klPending) until a speaker has read them.
    contactRequest: (actor) => `${actor} attaveqarfiginiarpaatit`,
    contactRequestGrouped: (actors) => `${actors} ${klVerb(actors, "attaveqarfiginiarpaatit", "attaveqarfiginiarpaatsit")}`,
    contactAccepted: (actor) => `${klOf(actor)} attaveqarfiginissamut qinnuteqaatit akuerivaa`,
    joinedViaSubGroup: (actor, group, sub) =>
      `${actor} ${group ? klTo(group) : "eqimattamut"} iserpoq ${sub ?? "eqimattap ataaniittoq"} aqqutigalugu`,
    joinedViaSubGroupGrouped: (actors, group) =>
      `${actors} ${group ? klTo(group) : "eqimattamut"} ${klVerb(actors, "iserpoq", "iserput")} eqimattat ataaniittut aqqutigalugit`,
    inviteReceived: (actor, group) =>
      group ? `${klOf(actor)} ${klTo(group)} qaaqquvaatit` : `${klOf(actor)} eqimattamut qaaqquvaatit`,
    contentFlaggedAutomatic: (group) =>
      group
        ? `${klIn(group)} oqaatsit allattorsimaffiannit imarisamik tigusineq`
        : "Imarisaq oqaatsit allattorsimaffianniittoq",
    contentFlagged: (group) =>
      group ? `${klIn(group)} imarisaq nalunaarutigineqartoq` : "Imarisaq nalunaarutigineqartoq",
    pendingComment: (group) =>
      group
        ? `Oqaaseqaatip nutaap ${klIn(group)} akuerineqarnissani utaqqivaa`
        : "Oqaaseqaat nutaaq akuerineqarnissamik utaqqivoq",
    pendingPost: (group) =>
      group
        ? `Ilanngussap nutaap ${klCase(group, "-mit", "-imit")} akuerineqarnissani utaqqivaa`
        : "Allagarsiussap nutaap akuerineqarnissani utaqqivaa",
    dmReport: (group) =>
      group ? `${klIn(group)} spam-imik nalunaaruteqarneq` : "Spam-imik nalunaaruteqarneq",
    dmReportExcerpt: (reporter, reported) => `${klOf(reporter)} ${reported} nalunaarutigaa`,
    postRejected: (isComment, removal, rule, note) => {
      const subject = isComment ? "Oqaaseqaatit" : "Ilanngussat";
      const verb =
        removal === "hidden"
          ? "ersinngilaq"
          : removal === "deleted"
            ? "peersimavoq"
            : "itigartinneqarpoq";
      const cited = rule
        ? `malittarisassaq ${rule.position} (${rule.title}) innersuussutigalugu`
        : null;
      return cited
        ? note
          ? `${subject} ${cited} ${verb}: ${note}`
          : `${subject} ${cited} ${verb}`
        : note
          ? `${subject} ${verb}: ${note}`
          : `${subject} nakkutilliisumit ${verb}`;
    },
    mediaFailedMessage: "Oqariartuutinni video suliarineqarsinnaanngilaq",
    mediaFailedPost: "Ilanngussanni video suliarineqarsinnaanngilaq",
    dmAdded: (actor) => `${klOf(actor)} oqaloqatigiinnissamut ilannguppaatit`,
    dmGroup: (actor) => `${actor} eqimattat oqaloqatigiinnerannut allappoq`,
    dmDirect: (actor) => `${klOf(actor)} oqariartuummik nassippaatit`,
    dmReaction: (actor, emoji) => `${actor} oqariartuutinnut ${emoji} atorlugu qisuariarpoq`,
    dmLeft: (actor, group) => `${actor} ${group ? "eqimattat oqaloqatigiinneranniit" : "oqaloqatigiinnersinniit"} anivoq`,
    dmRejoined: (actor, group) => `${actor} ${group ? "eqimattat oqaloqatigiinneranut" : "oqaloqatigiinnersinnut"} uteqqippoq`,
    // OSO-1655: *sianerpoq* (ringer op), *sianerneq* (opkald). Reviewed by Naja, round 4 (2026-12).
    callStarted: (actor) => `${actor} sianernermik aallartitsivoq`,
    callRinging: (actor) => `${actor} sianerpoq`,
    callAudio: "Nipikkut sianerneq",
    callVideo: "Videokkut sianerneq",
    // OSO-1655: *akineqanngitsoq* (ikke besvaret). Reviewed by Naja, round 4 (2026-12).
    callMissed: (video) => (video ? "📹 Videokkut sianerneq akineqanngitsoq" : "📞 Sianerneq akineqanngitsoq"),
    callMissedFrom: (actor, video) => `${klOf(actor)} ${video ? "videokkut " : ""}sianernera akineqanngitsoq`,
    // nutserut.gl kal2dan: "Han vil gerne skrive til dig", "Han sender en
    // besked", "Han reagerer til din besked". The first two are the app's.
    dmPushOnlyYou: "Illit kisivit",
    dmPushUnknown: "Ilisimaneqanngitsoq",
    dmPushNoText: "Oqariartuummik nassiussivoq",
    dmPushReaction: (emoji) => `Oqariartuutit ${emoji} atorlugu qisuariarfigaa`,
    dmPushReactionBy: (actor, emoji) => `${actor} oqariartuutinnut ${emoji} atorlugu qisuariarpoq`,
    dmPushAdded: (actor) => `${actor} ilinnik oqaloqatigiinnermut ilanngussivoq`,
    dmPushAddedYou: "Oqaloqatigiinnermut ilannguppaatit.",
    dmPushRequest: "Allaffigerusuppaatit",
    eventCreated: (actor, title) => `${actor} pisussamik pilersitsivoq: «${title}»`,
    eventSeriesCreated: (actor, title, when) => `${klOf(actor)} pilersippaa «${title}» nangeqattaartoq, ${when}`,
    // Round 4 draft: "qaammatip marlunngornerisa aappaanni" (on the second of the month's Tuesdays),
    // so the ordinal reads on the weekday, not on the month (Naja's round 3 note).
    seriesWhen: (repeat, weekday, nth, time) => {
      // [of the month's …days, every …day, on …days]
      const days: Record<string, [string, string, string]> = {
        mandag: ["ataasinngornerisa", "ataasinngornerit", "ataasinngornikkut"],
        tirsdag: ["marlunngornerisa", "marlunngornerit", "marlunngornikkut"],
        onsdag: ["pingasunngornerisa", "pingasunngornerit", "pingasunngornikkut"],
        torsdag: ["sisamanngornerisa", "sisamanngornerit", "sisamanngornikkut"],
        fredag: ["tallimanngornerisa", "tallimanngornerit", "tallimanngornikkut"],
        "l\u00f8rdag": ["arfininngornerisa", "arfininngornerit", "arfininngornikkut"],
        "s\u00f8ndag": ["sapaataasa", "sapaatit", "sapaatikkut"],
      };
      const [ofMonth, all, on] = days[weekday] ?? [weekday, weekday, weekday];
      const which = ["siullersaanni", "aappaanni", "pingajuanni", "sisamaanni", "tallimaanni"][nth - 1] ?? `${nth}.`;
      return repeat === "monthly"
        ? `qaammatip ${ofMonth} ${which} nal. ${time}`
        : repeat === "biweekly"
          ? `sapaatip akunneri allortarlugit ${on} nal. ${time}`
          : repeat === "triweekly"
            ? `sapaatip akunneri pingasukkuutaarlugit ${on} nal. ${time}`
            : `${all} tamaasa nal. ${time}`;
    },
    eventMention: (actor, title) => `${klOf(actor)} taavaatit ${klTitle(title, "-mi", "-imi")}`,
    // Reviewed by Naja, round 4 (2026-12).
    eventPost: (actor, title) => `${actor} ${klTitle(title, "-mi", "-imi")} allagarsiussamik nutaamik allappoq`,
    eventReminder: (title) => `«${title}» akunneq ataaseq qaangiuppat aallartissaaq`,
    eventUpdated: (title) => `«${title}» nutarterneqarpoq`,
    eventCancelled: (title) => `«${title}» taamaatinneqarpoq`,
    eventCancelledFrom: (title, from) => `«${title}» ${klCase(from, "-mit", "-imit")} taamaatinneqarpoq`,
    eventRsvp: (actors, title) => `${actors} ${klVerb(actors, "peqataassaaq", "peqataassapput")} ${klTitle(title, "-mi", "-imi")}`,
    eventFull: (title) => `${klTitle(title, "-mi", "-imi")} inissat tamakkerput`,
    eventEditorAdded: (actor, title) => `${klOf(actor)} ${klTitle(title, "-mi", "-imi")} aaqqissuisunngortippaatit`,
    // OSO-2342: unreviewed draft, shown in Danish (klPending).
    eventInvitation: (actor, title) => `${klOf(actor)} ${klTitle(title, "-mut", "-imut")} qaaqquaatit`,
    // Unreviewed Greenlandic (2026-10-30): glossary *peqataasoq* (deltager),
    // *qinnuteqaat* (anmodning), *akuerineqarpoq* / *itigartinneqarpoq*
    // (godkendt / afvist).
    eventAttendanceRequested: (actors, title) =>
      `${klErg(actors)} ${klTitle(title, "-mi", "-imi")} peqataanissani ${klVerb(actors, "qinnutigaa", "qinnutigaat")}`,
    eventAttendanceApproved: (title) =>
      `${klTitle(title, "-mi", "-imi")} peqataanissamut qinnuteqaatit akuerineqarpoq`,
    eventAttendanceDeclined: (title) =>
      `${klTitle(title, "-mi", "-imi")} peqataanissamut qinnuteqaatit itigartinneqarpoq`,
    eventAttendanceDeclinedExcerpt: (message) => `Aaqqissuussisunit allagaaraq: ${message}`,
    // Unreviewed Greenlandic (2026-11-11, OSO-1203): *siammarpaa/siammarpai*
    // (spread it/them, the glossary's Del), the glossary's nouns with the
    // number after them (*assit 3*). docs/i18n/glossary-kl.md logs it.
    sharedAttachments: (c) =>
      `${c.image + c.video + c.audio + c.file === 1 ? "Siammarpaa" : "Siammarpai"}: ${listOf(
        [
          c.image ? (c.image === 1 ? "asseq 1" : `assit ${c.image}`) : "",
          c.video ? (c.video === 1 ? "video 1" : `videot ${c.video}`) : "",
          c.audio ? (c.audio === 1 ? "nipimik fili 1" : `nipinik filit ${c.audio}`) : "",
          c.file ? (c.file === 1 ? "fili 1" : `filit ${c.file}`) : "",
        ].filter(Boolean),
        "aamma",
      )}`,
    // Not yet written: Danish (klPending).
    staffReport: (subject) =>
      `Ny anmeldelse til Theta: ${{ post: "et opslag", comment: "en kommentar", messages: "beskeder", group: "en gruppe" }[subject] ?? "se køen"}`,
    staffReports: (count) => `${count} nye anmeldelser til Theta`,
    fallback: "Nalunaarut nutaaq",
    // English until translated: no guessed Greenlandic.
    muteOptionUnavailable: "Inissiiffik taanna nalunaarummit uannga allanngortinneqarsinnaanngilaq",
  },
  // Greenlandic not yet reviewed: shown in Danish (OSO-1646).
  klPending: [
    "groupChatOptIn", "replyFromTheta",
    "contactRequest", "contactRequestGrouped", "contactAccepted",
    "eventInvitation",
    "staffReport", "staffReports",
  ],
});
