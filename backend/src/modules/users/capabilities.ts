import type { UserProfileCapabilitiesSchema } from "../../schemas/user.ts";
import type { z } from "zod";
import type { WhoCanMessage } from "../../lib/who-can-message.ts";

/**
 * WHAT MAY I DO TO THIS PERSON — spec D11 / §1.9 mechanism 3
 *
 * The `can` block on `UserProfile` is produced HERE, by the same functions the
 * routes call, so a button the UI draws and an operation the API permits
 * cannot diverge. `test/api-v1-users.test.ts` asserts the correspondence in
 * both directions, per principal.
 *
 * There are exactly three predicates in this domain and every one of them is
 * used twice:
 *
 *   editVerdict      -> `can.edit`     and `PATCH /me` (there is no route that
 *                                       edits somebody else, on purpose)
 *   messagingVerdict -> `can.message`  and `GET /users/{id}/messaging`
 *   blockVerdict     -> `can.block` /  and `PUT|DELETE /me/blocks/{userId}`
 *                       `can.unblock`
 *
 * NOTHING HERE TOUCHES A TABLE. Every fact it needs arrives as an argument,
 * read once by the caller, so the profile document costs no extra query per
 * capability and the same verdict can be computed for a page of people without
 * an N+1 — which is the thing the batched-assembly pattern
 * (`modules/content/assemble.ts`) exists to prevent.
 */

export type UserProfileCapabilities = z.infer<typeof UserProfileCapabilitiesSchema>;

/** Everything a decision about one person needs, read by the caller. */
export interface UserRelationship {
  /** The person being looked at. */
  subjectId: number;
  /**
   * Always a signed-in viewer. OSO-695 made every reader of a relationship
   * signed-in only, so `loadRelationship` refuses an anonymous context before
   * one of these can exist — there is no `null` arm left to represent.
   */
  viewerId: number;
  /**
   * Does the viewer share at least one ACTIVE group with the subject?
   *
   * `dmsRepo.sharedGroupsFor` answers it, filtered by `groupVisible`. False for
   * the viewer themself. Since OSO-1341 it no longer decides a 1:1 on its own
   * (see `messagingVerdict`), nor since OSO-1576 a group conversation, whose
   * every recipient is decided by `messagingVerdict` too.
   */
  sharesGroup: boolean;
  /**
   * The SUBJECT's "Hvem kan skrive til dig" (OSO-1341; three levels since
   * Kontakter R13). Not a secret the way a block is: it is the subject's own
   * published choice, so the refusal may name it.
   */
  subjectWhoCanMessage: WhoCanMessage;
  /** Are the two contacts (Kontakter, OSO-2339)? Read in the same query as the rest (`messagingFactsFor`). */
  isContact: boolean;
  /**
   * The subject is an account somebody can write to: not deleted, deactivated
   * or staged, and NOT A BOT (`usersRepo.findMessagingFacts`). Only the
   * no-shared-group arm reads it.
   */
  subjectWritable: boolean;
  /** The viewer / the subject is the app-store review account (`users.review_account`, drizzle/0112). */
  viewerIsReviewAccount: boolean;
  subjectIsReviewAccount: boolean;
  /** Has the VIEWER blocked the SUBJECT? (Never the other direction — see below.) */
  isBlockedByViewer: boolean;
  /**
   * Did Theta's staff revoke the VIEWER's right to write to people they share
   * no group with ("Må ikke skrive til fremmede", OSO-1341)? `users.
   * dm_strangers_revoked`, set from the staff report queue.
   */
  viewerStrangersRevoked: boolean;
  /** The viewer or the subject is an organisation's account (drizzle/0216). */
  eitherIsOrganisation: boolean;
  /** Vouched for by an organisation and in no group it runs together (drizzle/0217). */
  vouchedApart: boolean;
  /** Either side's only verification is an organisation's vouch (drizzle/0217). */
  eitherVouchedOnly: boolean;
}

export type MessagingRefusal = "no_shared_group" | "recipient_setting";

export interface MessagingVerdict {
  canMessage: boolean;
  /** `null` when `canMessage`. */
  reason: MessagingRefusal | null;
}

/**
 * May the viewer start a direct (1:1) conversation with the subject?
 *
 * ANYBODY, SINCE OSO-1341, unless the subject said otherwise. A 1:1 used to
 * need a shared active group; now a stranger's 1:1 lands behind the
 * message-request gate like any first message (a pending seat, a push with the
 * sender's name, decline and block silent), and the subject's escape hatch is
 * their setting "Hvem kan skrive til dig", refused as `recipient_setting`,
 * which the profile states. Three levels since Kontakter R13:
 *
 *   everyone             anybody, as above.
 *   contacts_and_groups  contacts and people they share a group with.
 *   contacts             contacts only: a shared group is not enough.
 *
 * It decides who may START one: a conversation that exists stays open at
 * every level (no message in one asks this). A GROUP conversation is decided here too, since OSO-1576:
 * `POST /conversations` and `POST /participants` ask this of every person in
 * it (OSO-361's "everyone shares one group" is gone).
 *
 * IT NEVER SAYS "blocked". The legacy
 * `GET /theta/conversations/with/:username` answered `self` or
 * `no_shared_group`, never a block — the DM module's entire design is that a
 * blocked sender gets a 201 and a silently declined participant row, so that
 * the block is never confirmed to the person it was placed against
 * (`data/dms.ts`: "A blocked recipient still gets a 201"). Adding a `blocked`
 * reason here would undo that in one field, on a route that anybody can call
 * about anybody. `no_shared_group` stays in the enum for a refusal that is
 * about the SENDER rather than the recipient's setting.
 *
 * FOUR KINDS OF PEOPLE STILL NEED A SHARED GROUP, and are refused
 * `no_shared_group` without one: a BOT (a group's bot answers with its group's
 * feed and members — `botToReply` would reply to a stranger's pending seat),
 * an account nobody can write to (deactivated, staged), the app-store review
 * account on either side, whose shared login stays inside its own groups
 * (`modules/users/review-account.ts`): it may not write to a stranger, and a
 * stranger may not write to it (it could accept and answer), and a SENDER
 * whose stranger DMs Theta's staff revoked ("Må ikke skrive til fremmede",
 * `users.dm_strangers_revoked`, set on /admin).
 *
 * NO STAFF EXEMPTION. An admin is bound by the recipient's setting like anyone
 * else; an earlier exemption is how an admin messaged an unrelated same-named
 * account (OSO-357).
 *
 * `POST /conversations` asks THIS function for a 1:1, so a new condition
 * added here binds the route and the `can.message` button at once.
 */
export function messagingVerdict(rel: UserRelationship): MessagingVerdict {
  // Yourself: always. Nobody else reads a note-to-self conversation, so the
  // recipient's rules have nobody to protect.
  if (rel.viewerId === rel.subjectId) return { canMessage: true, reason: null };
  // An organisation's account takes part in no direct conversation, shared
  // group or not (drizzle/0216): its login is shared, and nobody could tell
  // who answered. Groups and their chats are where it speaks.
  if (rel.eitherIsOrganisation) return { canMessage: false, reason: "no_shared_group" };
  // An account an organisation vouches for writes, and is written to, only
  // inside the groups it runs (drizzle/0217, OSO-2344): a shared group outside
  // them, or none, is not enough.
  if (rel.vouchedApart) return { canMessage: false, reason: "no_shared_group" };
  // A shared group: always, as before OSO-1341, unless the subject takes
  // messages from contacts only (Kontakter R13).
  if (rel.sharesGroup) {
    if (rel.subjectWhoCanMessage === "contacts" && !rel.isContact) return { canMessage: false, reason: "recipient_setting" };
    return { canMessage: true, reason: null };
  }
  // No shared group from here on. Staff revoked this sender's stranger DMs
  // ("Må ikke skrive til fremmede"): the rule before OSO-1341 holds for them.
  if (
    !rel.subjectWritable ||
    rel.viewerIsReviewAccount ||
    rel.subjectIsReviewAccount ||
    rel.viewerStrangersRevoked
  ) {
    return { canMessage: false, reason: "no_shared_group" };
  }
  // Either restricted level lets a contact through without a shared group.
  if (rel.subjectWhoCanMessage !== "everyone" && !rel.isContact) return { canMessage: false, reason: "recipient_setting" };
  return { canMessage: true, reason: null };
}

/**
 * KONTAKTER (OSO-2339): may these two be contacts at all? Not yourself, not a
 * bot or an account nobody can write to, and never an organisation's account
 * or one verified only by an organisation's vouch, on either side: the one
 * takes part in no direct conversation, the other may write only inside the
 * vouching organisation's groups, so could neither send nor accept a request.
 * All of it public on the profile, so it reveals nothing.
 */
export function mayBeContacts(rel: UserRelationship): boolean {
  return rel.viewerId !== rel.subjectId && rel.subjectWritable && !rel.eitherIsOrganisation && !rel.eitherVouchedOnly;
}

/** `PATCH /me` is the only profile write, and it is addressed at `/me`. */
export function canEditProfile(rel: UserRelationship): boolean {
  return rel.viewerId === rel.subjectId;
}

/**
 * `PUT /me/blocks/{userId}` refuses exactly one thing: yourself.
 *
 * A repeat block is NOT refused — it is an idempotent singleton (D10b), and a
 * phone retrying a request whose answer it never saw must get the state, not
 * an error. So this returns the PERMISSION, and `can.block` below narrows it
 * with the state so the UI knows which of the two buttons to draw.
 */
export function mayBlock(rel: UserRelationship): boolean {
  return rel.viewerId !== rel.subjectId;
}

export function userCapabilities(rel: UserRelationship): UserProfileCapabilities {
  const permitted = mayBlock(rel);
  return {
    edit: canEditProfile(rel),
    // NOT on your own profile: the profile's "Send besked" is for writing to
    // somebody else, and a note to yourself starts from "Ny besked" instead.
    message: rel.viewerId !== rel.subjectId && messagingVerdict(rel).canMessage,
    // The affordance, not just the permission: "there is a block to place".
    block: permitted && !rel.isBlockedByViewer,
    // "there is a block to remove".
    unblock: permitted && rel.isBlockedByViewer,
    // "Tilføj som kontakt" to draw: not past the viewer's own block, which ends contact (D7).
    contact: mayBeContacts(rel) && !rel.isBlockedByViewer,
  };
}
