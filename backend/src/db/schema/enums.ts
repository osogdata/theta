import { pgEnum } from "drizzle-orm/pg-core";

/**
 * Every enum is stored as a Postgres enum whose labels are EXACTLY the strings
 * the /theta/* JSON contract already emits.
 *
 * Discourse stored these as integers and translated them in Ruby
 * (`enum :privacy_level, { public_group: 0, ... }`). The integers were never
 * part of the contract — the serializers always emitted the label — but they
 * meant every raw SQL report, every psql session and every ad-hoc query had to
 * carry a private decoder ring, and a reordered enum silently rewrote history.
 * Storing the label makes the database self-describing and removes the mapping
 * layer; the wire format is unchanged.
 */

/** Group privacy. Ranked: public < private < secret. A secret group hides its existence. */
export const privacyLevel = pgEnum("privacy_level", [
  "public_group",
  "private_group",
  "secret_group",
]);

/** Role inside one group. */
export const membershipRole = pgEnum("membership_role", [
  "member",
  "moderator",
  "admin",
]);

/**
 * Membership lifecycle. Only `active` grants visibility (see src/db/visibility.ts).
 * `expelled` may re-apply; `banned` may not. A suspension is not a status: a
 * suspended member is `active` with `suspended_until` set (OSO-1105).
 */
export const membershipStatus = pgEnum("membership_status", [
  "active",
  "pending",
  "banned",
  "invited",
  "expelled",
]);

/** How new posts in a group are policed. */
export const moderationMode = pgEnum("moderation_mode", [
  "flag_mode",
  "approval_mode",
]);

/** Who may register a custom emoji in a group. */
export const emojiAddPolicy = pgEnum("emoji_add_policy", [
  "members",
  "admins_only",
]);

/**
 * Who may put a file in a group's document tab — OSO-717.
 *
 * `moderators_only` IS THE DEFAULT, and it is the half that changed: any
 * active member could publish, and nothing let a group say otherwise. A
 * document tab is a curated shelf for most groups, and the ones that want
 * members filling it say so.
 *
 * "moderators" MEANS `canModerate` — moderators AND admins, the same pair that
 * spelling means everywhere else in this codebase. It is not `admins_only`
 * like the emoji policy above: tidying the shelf is moderation work, and
 * making it an admin's alone is what sent people to the admins for a rename.
 */
export const documentUploadPolicy = pgEnum("document_upload_policy", [
  "members",
  "moderators_only",
]);

/** Who may invite to a private or hidden group (drizzle/0177). A public group lets every member. */
export const groupInvitePolicy = pgEnum("group_invite_policy", [
  "members",
  "moderators",
  "admins",
]);

/**
 * What a post hangs off. See posts.container_type in schema/posts.ts.
 *
 * `conversation` was declared and never written: DMs live in the dedicated
 * `messages` table, not in `posts`. It was dropped by drizzle/0011 on the
 * ruling in theta-internal/port/api-design/20-SPEC.md §6.1 item 9 — a label nothing
 * writes is a branch every reader has to keep believing in. `event` IS
 * written (src/data/events.ts) and stays.
 */
export const postContainer = pgEnum("post_container", ["group", "event"]);

/**
 * Moderation queue state for one flagged post — NAMED AFTER THE OUTCOME.
 *
 * These were `pending | approved | rejected | deleted` until drizzle/0032.
 * `approved` inverted: it meant the CONTENT was approved, i.e. the REPORT was
 * dismissed. The wire has always spelled the outcome, and two maps translated
 * between the two vocabularies; renaming the labels deleted the maps (OSO-471).
 */
export const moderationFlagStatus = pgEnum("moderation_flag_status", [
  "pending",
  "dismissed",
  "post_hidden",
  "post_deleted",
]);

/**
 * Event attendance. `requested` and `declined` (drizzle/0124) are the two
 * states of an attendance request on an invite-only event — NOT answers: they
 * never count as attending, and the wire's `RSVP_STATUSES` does not carry them
 * (they travel as `myAttendanceRequest`). Every reader that does not filter on
 * a status must leave them out; `ATTENDING_RSVP` in data/events.ts.
 */
export const rsvpStatus = pgEnum("rsvp_status", [
  "going",
  "interested",
  "not_going",
  "requested",
  "declined",
]);

/**
 * A participant's own state in a conversation.
 *
 * The old system stored only accepted/declined (theta_dm_decisions) and
 * DERIVED "pending" in SQL from "has this pair ever exchanged a message
 * before"; "left" was inferred from a core system post. Three of the four
 * states were therefore recomputed on every inbox render and could not be
 * indexed. Here all four are a real column.
 */
export const conversationState = pgEnum("conversation_state", [
  "pending",
  "accepted",
  "declined",
  "left",
]);

/** A DM message is either a real message or a rendered system line. */
export const messageKind = pgEnum("message_kind", ["regular", "system"]);

/** Spam-report lifecycle. */
export const dmReportStatus = pgEnum("dm_report_status", [
  "pending",
  "handled",
  "dismissed",
]);

/** Mass-post fan-out lifecycle. */
export const broadcastStatus = pgEnum("broadcast_status", [
  "pending",
  "processing",
  "completed",
  "failed",
]);

/** Where a member-count snapshot came from. */
export const statSnapshotSource = pgEnum("stat_snapshot_source", [
  "import",
  "live",
]);

/** Feedback-widget triage state. */
export const feedbackStatus = pgEnum("feedback_status", [
  "open",
  "solved",
  "ignored",
]);

/**
 * How a user's password is stored.
 *
 * `argon2id` is what every new and every re-hashed password uses.
 * `pbkdf2_sha256` is Discourse's legacy scheme, kept ONLY so existing users
 * can log in once; a successful legacy login rehashes to argon2id in the same
 * request and flips this column.
 */
export const passwordAlgorithm = pgEnum("password_algorithm", [
  "argon2id",
  "pbkdf2_sha256",
]);

/** What an email token authorises. */
export const emailTokenScope = pgEnum("email_token_scope", [
  "signup",
  "password_reset",
  "email_change",
  "login",
  /** A code that confirms `DELETE /me` for an account with no password (OSO-1081). */
  "account_proof",
  /** The "Fortryd" link a name change mails the account (drizzle/0200). */
  "name_undo",
]);

/** Which push transport a subscription uses. */
export const pushPlatform = pgEnum("push_platform", ["ios", "android"]);

/** What a post attachment is for. */
export const attachmentKind = pgEnum("attachment_kind", [
  "image",
  "video",
  "audio",
  "file",
]);

/**
 * CALLS (OSO-1655, experiment `calls`, drizzle/0167). What a call started
 * with, whether it is one-to-one, whether it rings or only notifies, where it
 * is, how a one-to-one call ended, and where each person in it is.
 */
export const callMedia = pgEnum("call_media", ["audio", "video"]);
export const callKind = pgEnum("call_kind", ["direct", "group"]);
export const callRingMode = pgEnum("call_ring_mode", ["ring", "notify"]);
export const callState = pgEnum("call_state", ["ringing", "active", "ended"]);
export const callEndReason = pgEnum("call_end_reason", [
  "completed",
  "missed",
  "declined",
  "busy",
  "cancelled",
  "failed",
  "unanswered",
]);
export const callParticipantState = pgEnum("call_participant_state", [
  "invited",
  "ringing",
  "declined",
  "busy",
  "joined",
  "left",
  "missed",
]);
