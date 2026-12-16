import { MAX_PARTICIPANTS, type ConversationState } from "../../data/dms.ts";
import type { ConversationCapabilities } from "../../schemas/dms.ts";

/**
 * WHAT MAY I DO IN THIS CONVERSATION — spec D11 / §1.9 mechanism 3
 *
 * The `can` block on `Conversation` and on `Participation` is produced HERE,
 * by the function the routes then enforce with, so a button the UI draws and
 * an operation the API permits cannot diverge. `test/api-v1-dms.test.ts`
 * asserts the correspondence in both directions: a capability that says true
 * means the route succeeds, and one that says false means it refuses.
 *
 * NOTHING HERE TOUCHES A TABLE. Every fact arrives as an argument, read once by
 * the caller, so a page of twenty conversations costs no extra query per
 * capability.
 *
 * WHY SO MANY OF THESE ARE UNCONDITIONALLY TRUE, AND WHY THAT IS THE HONEST
 * ANSWER RATHER THAN A MISSING CHECK
 * `accept`, `decline`, `leave`, `mute`, `markRead` and `markUnread` are true
 * for every live seat, because the routes behind them are IDEMPOTENT STATE
 * ASSERTIONS (D10b), not transitions with preconditions:
 *
 *   - `POST /accept` on an already-accepted seat is a 200 that changes
 *     nothing. §2.10 #94 says "idempotent" in as many words.
 *   - `POST /decline` on an accepted seat is a legitimate act — it is how a
 *     conversation leaves the inbox for good without leaving the seat.
 *
 * The temptation is to write `accept: state === "pending"` so the UI can hang
 * a banner off it. That would be a `can` that says FALSE for an operation the
 * route ACCEPTS, which is precisely the divergence D11 exists to stop. The UI
 * reads `isRequest` for the banner; it is a fact about the row, not a
 * capability, and it lives on the resource for exactly that reason.
 *
 * `addParticipants` is the one that genuinely varies, and it varies for the
 * reasons the route refuses on that are about the room and the adder's seat:
 * an accepted seat, and the participant cap. Since OSO-1576 there is no
 * shared-group condition (the OSO-361 rule is gone); whether each NEWCOMER may
 * be written to, and whether they get it as a request, is about a person this
 * function does not have, and the route decides it per person.
 *
 * `report` IS THE MENU ITEM, NOT THE SUBMIT BUTTON — and that is deliberate
 * `POST /conversations/{id}/reports` refuses on three facts this function does
 * NOT have: whether the reporter and the reported person share a group,
 * whether this pair has already been reported from this conversation, and
 * whether the reported person has written anything. All three are ABOUT A
 * TARGET, and a conversation does not name one — a group thread has several.
 *
 * `GET /conversations/{id}/report-targets` is where a target is chosen, and
 * §2.10 #96 puts the refusal there in as many words: an empty `groups` list is
 * "a refusal the dialog has to render". `ReportTargets.can.report` therefore
 * carries the exact answer, all three refusals included, and THAT is the
 * boolean the submit button is drawn from. This one only says the viewer has a
 * live seat and so may OPEN the dialog, which is true of every live seat.
 *
 * Computing the exact answer here would mean resolving a default target,
 * reading its shared groups, its prior reports and its message count for every
 * row of an inbox page — three extra reads per row on a five-second poll — to
 * decide whether a menu item is drawn. The dialog already answers it in one
 * request, at the moment somebody asks.
 */

/** Everything a decision about one conversation needs, read by the caller. */
export interface ConversationViewer {
  viewerId: number;
  /**
   * The viewer's own seat. `left` never reaches here — a left participant is
   * a 404 on every operation, decided before any capability is computed —
   * except as a preview's synthetic seat, and on `/leave`'s own answer.
   */
  seatState: ConversationState;
  /**
   * NO SEAT: a group's chat read by an active member of the group who has not
   * joined it (drizzle/0193, `ViewerSeat.preview`). They may read and join,
   * and do nothing else until they have.
   */
  preview: boolean;
  /** Seats that are not `left`, INCLUDING the viewer. */
  participantCount: number;
  /**
   * The name the conversation currently holds, or `null`. Read by `rename`
   * ALONE: a thread that has a name may always be renamed or cleared, however
   * few seats are left in it. See the capability for why.
   */
  name: string | null;
  /**
   * A GROUP'S OWN CHAT (OSO-1016). Its seats are those of the group's active
   * members who joined it (opt-in since drizzle/0193): each joins and leaves
   * on their own, and losing the membership takes the seat (a trigger on
   * `memberships`). Nobody adds to it or renames it from here: membership
   * decides who MAY be in it, and its name is the group's.
   */
  isGroupChat: boolean;
  /** OSO-1105: suspended in the group whose chat this is. Reads, does not write. */
  suspendedInGroup: boolean;
  /**
   * A NOTE TO YOURSELF (`isSelfConversation` in `serialize.ts`). Nobody is
   * added to it, so it never becomes a group conversation — and there is
   * nobody in it to report, or to leave behind.
   */
  isSelfConversation: boolean;
  /**
   * A GROUP CONVERSATION, the stored fact (`conversations.is_group`,
   * OSO-1713): started as one, or it has held more than two seats. It stays
   * one however few are left. False for a group's own chat, which
   * `isGroupChat` says.
   */
  isGroup: boolean;
  /**
   * The viewer may not write to strangers (staff's "Må ikke skrive til
   * fremmede", the review account). Read by `inviteLink` alone: a link is an
   * open door to strangers, and it carries its creator's standing.
   */
  strangersRevoked: boolean;
  /** OSO-1655: the viewer has the `calls` experiment, granted AND opted in. */
  callsEnabledForViewer: boolean;
  /**
   * OSO-1655: OTHER `accepted` seats whose person has `calls` on and a device
   * that can ring (`app_callable_others`, drizzle/0167). Counted only for a
   * viewer with `calls` on, in a DM where their own seat is accepted; 0
   * everywhere else, which is where `can.call` is false anyway.
   */
  callableOthers: number;
}

export function conversationCapabilities(
  viewer: ConversationViewer,
): ConversationCapabilities {
  /**
   * A PREVIEW MAY JOIN, AND NOTHING ELSE. Every route behind the other
   * capabilities starts at `requireSeat`, which a previewer fails — so each is
   * false here, and `join` is the one way in. The synthetic seat is `left`, so
   * `live` below would say the same; it is spelled out so the rule does not
   * hang on a placeholder state.
   */
  if (viewer.preview) {
    return {
      reply: false,
      accept: false,
      decline: false,
      leave: false,
      mute: false,
      markRead: false,
      markUnread: false,
      addParticipants: false,
      startGroup: false,
      inviteLink: false,
      removeParticipants: false,
      rename: false,
      report: false,
      call: false,
      join: true,
    };
  }
  const live = viewer.seatState !== "left";
  /** A 1:1: two people, never a group, a group's chat or a note to yourself. */
  const oneToOne = !viewer.isGroup && !viewer.isGroupChat && !viewer.isSelfConversation;
  const addParticipants =
    viewer.seatState === "accepted" &&
    viewer.isGroup &&
    !viewer.isGroupChat &&
    viewer.participantCount < MAX_PARTICIPANTS;
  return {
    /**
     * TRUE FOR A DECLINED SEAT. `acceptIfNotLeft` flips `pending` AND
     * `declined` to `accepted`, so replying to a request you declined —
     * including one declined by blocking the sender — un-declines you. The
     * route allows it, so this says so. It is written down here because it is
     * not written down anywhere else, and because the block interaction (a
     * blocker who reopens the thread and replies silently reverses their own
     * decline) is a genuine surprise that ought to be visible in the contract.
     */
    reply: live && !viewer.suspendedInGroup,
    accept: live,
    decline: live,
    /**
     * A GROUP'S CHAT TOO, since drizzle/0193: its seat is the member's own
     * choice, so leaving it is one call (the seat is deleted, silently, and
     * what the member is left with is a preview). Not a note to yourself:
     * left, it would be lost.
     */
    leave: live && !viewer.isSelfConversation,
    mute: live,
    markRead: live,
    markUnread: live,
    /**
     * ANY ACCEPTED SEAT, not the creator alone (OSO-1630).
     *
     * This was creator-only, and for a security reason: whether a newcomer
     * got the conversation as a REQUEST was decided by the creator's prior
     * contact with them, so letting anybody add would have made that vouch
     * transitive. One invited stranger could have seated accounts of their
     * choosing as accepted on the creator's standing. `POST /participants`
     * now decides each newcomer by THE ADDER's own prior contact
     * (`dmsRepo.addParticipants`), so a vouch is only ever the adder's own:
     * the newcomer skips the request exactly when a 1:1 from the adder would,
     * and otherwise gets a request from the adder (`addedBy` on the wire),
     * whom its "Rapportér" names. Being in a room vouches for nobody.
     *
     * ACCEPTED, NOT MERELY LIVE. A `pending` seat is a request not yet
     * answered, and a `declined` one is a conversation turned away (a block
     * declines it too); neither is somebody taking part, and reshaping the
     * room is for those who do. Replying accepts the seat, and then they may.
     *
     * No shared-group condition since OSO-1576: each newcomer is decided by
     * `POST /participants` as a recipient of the adder.
     *
     * A GROUP CONVERSATION ONLY: A 1:1 NEVER GROWS. Whoever was added to a
     * 1:1 read everything the two had written, and the pair lost the 1:1
     * that counts as their contact (`usersWithPriorContact`). A 1:1 starts a
     * new group with the other person instead (`startGroup`).
     */
    addParticipants,
    /**
     * "START EN GRUPPE" IN A 1:1: an accepted seat, the same standing an add
     * needs. The client opens Ny besked with the other person and whoever is
     * picked, and `POST /conversations` decides each of them as usual. The
     * 1:1 itself is not touched. BOTH SEATS LIVE: with the other person gone
     * (left, or their account deleted) there is nobody to start it with, and
     * Ny besked would open a 1:1 with whoever was picked.
     */
    startGroup: viewer.seatState === "accepted" && oneToOne && viewer.participantCount === 2,
    /**
     * THE INVITE LINK AND ITS QR CODE (OSO-1713): whoever may add people may
     * see, copy, share, make and revoke it, IN A GROUP CONVERSATION ONLY. A
     * 1:1 has no link, ever: a forwarded link must never open two people's
     * private history, and a 1:1 never grows (`addParticipants`). And not
     * for somebody who may not write to
     * strangers: joining runs as an add by the link's creator, so the link
     * is theirs to make only while an add would be.
     */
    inviteLink: addParticipants && !viewer.strangersRevoked,
    /**
     * "FJERN FRA SAMTALEN" (OSO-1713): ANY ACCEPTED SEAT of a group
     * conversation removes anybody else in it. There is no admin role in a
     * group DM, so this is a room-level act like adding, and it is never
     * silent: the thread says who removed whom. Not a group's own chat, whose
     * seats are its members. `DELETE /conversations/{id}/participants/{userId}`
     * refuses on this predicate (and for yourself: that is `leave`).
     */
    removeParticipants:
      viewer.seatState === "accepted" && viewer.isGroup && !viewer.isGroupChat,
    /**
     * A GROUP THREAD — OR ANY THREAD THAT ALREADY HAS A NAME — AND THEN ANY
     * LIVE SEAT, not the creator alone.
     *
     * A name reaches nobody who is not already in the room, so it carries no
     * request or vouch with it, and restricting it to the creator would leave
     * a five-person thread stuck with a label only one absent person can fix.
     * Renaming is therefore a room-level act, like writing in it.
     *
     * An UNNAMED 1:1 is excluded because there is nothing to disambiguate: the
     * label is the one other person, and a name over it would hide who you are
     * talking to.
     *
     * "GROUP" IS THE STORED FACT (`isGroup`, OSO-1713), so a group that
     * shrinks to two seats, or whose name was cleared, can still be named:
     * it never turns back into a 1:1. `|| viewer.name !== null` stays for a
     * name on anything else: A CONVERSATION IS RENAMEABLE AS LONG AS IT HAS A
     * NAME, and a 1:1 that never had one still cannot be given one.
     *
     * `PATCH /conversations/{id}` refuses on the same predicate, which is the
     * D11 correspondence — it is not a UI-only rule.
     */
    rename:
      live &&
      !viewer.isGroupChat &&
      !viewer.isSelfConversation &&
      (viewer.isGroup || viewer.name !== null),
    // Reporting yourself is the 422 `report-targets` already answers.
    report: live && !viewer.isSelfConversation,
    /**
     * START A CALL (OSO-1655, spec §3.1): the experiment on the viewer's own
     * side, an accepted seat (a request is answered before anyone rings), a
     * DM rather than a group's own chat or a note to yourself, writing
     * allowed, and somebody else accepted here who has the experiment and a
     * device that can ring. A group DM needs only one such person.
     */
    call:
      viewer.callsEnabledForViewer &&
      viewer.seatState === "accepted" &&
      !viewer.isGroupChat &&
      !viewer.isSelfConversation &&
      !viewer.suspendedInGroup &&
      viewer.callableOthers >= 1,
    // Only a preview joins (above); a seat is already in.
    join: false,
  };
}

/**
 * MAY THIS VIEWER ADD PEOPLE? The predicate `POST
 * /conversations/{id}/participants` enforces, called by the route so the 403
 * and the `can.addParticipants` above cannot be computed from two rules.
 */
export function canAddParticipants(viewer: ConversationViewer): boolean {
  return conversationCapabilities(viewer).addParticipants;
}

/**
 * MAY THIS VIEWER SHOW AND MAKE THE INVITE LINK? The predicate the
 * `invite-link` routes enforce (all but the revoke), published as
 * `can.inviteLink`.
 */
export function canUseInviteLink(viewer: ConversationViewer): boolean {
  return conversationCapabilities(viewer).inviteLink;
}

/**
 * MAY THIS VIEWER REVOKE THE INVITE LINK? Closing a door is wider than
 * opening one: ANY accepted seat of a group conversation, also when the
 * conversation is full or they may not make links themselves, which is
 * exactly who may remove somebody. One predicate with `can.removeParticipants`,
 * so a client draws "Slå linket fra" where that flag is true.
 */
export function canRevokeInviteLink(viewer: ConversationViewer): boolean {
  return conversationCapabilities(viewer).removeParticipants;
}

/**
 * MAY THIS VIEWER REMOVE SOMEBODY? The predicate `DELETE
 * /conversations/{id}/participants/{userId}` enforces, published as
 * `can.removeParticipants`.
 */
export function canRemoveParticipants(viewer: ConversationViewer): boolean {
  return conversationCapabilities(viewer).removeParticipants;
}

/**
 * MAY THIS VIEWER NAME THIS CONVERSATION? The predicate `PATCH
 * /conversations/{id}` enforces, for the same reason `canAddParticipants`
 * exists: one rule, read by the route and published as `can.rename`.
 */
export function canRenameConversation(viewer: ConversationViewer): boolean {
  return conversationCapabilities(viewer).rename;
}

/**
 * MAY THIS VIEWER START A CALL HERE? The predicate the call routes enforce
 * (spec §3.1), published as `can.call`, for the reason `canAddParticipants`
 * gives.
 */
export function canCall(viewer: ConversationViewer): boolean {
  return conversationCapabilities(viewer).call;
}
