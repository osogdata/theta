/**
 * WHAT MAY THIS VIEWER DO TO THIS POST? — decided once, here.
 *
 * Spec D11 / §1.9 mechanism 3: the `can` block a representation carries is
 * produced by the SAME function the route guard calls. Not a copy of the rule,
 * not a serializer's re-derivation of it — the function.
 *
 * The alternative is what the old system did: `PostCard.tsx` computed
 * `isAuthor`, `isMod` and `canFlag` from three fields shipped on every feed
 * row (`author_id`, `current_user_role`, `is_anonymous`), while the routes
 * computed the same thing server-side from different inputs. That is two
 * implementations of one rule, one of which is in a language that cannot be
 * enforced, and the class of bug it produces is "the server allows it, the UI
 * just never offered it" (C21).
 *
 * Everything here is a pure function of already-loaded facts. Nothing in this
 * file touches the database.
 */

export interface PostCapabilities {
  edit: boolean;
  delete: boolean;
  hide: boolean;
  unhide: boolean;
  react: boolean;
  comment: boolean;
  flag: boolean;
  /**
   * OSO-1594: may report this to Theta as illegal content
   * (`POST /posts/{id}/reports`). Anybody signed in who is served it and did
   * not write it: a moderator and a non-member reading a public post too.
   * NOT false once used: the route's 409 says so, and the client keeps the
   * affordance apart from `flag`, which is the group's own queue.
   */
  reportIllegal: boolean;
  /** OSO-876: a group ADMIN, on a visible post that is not pinned yet. */
  pin: boolean;
  /** `pin`'s mirror: a group admin, on a post that IS pinned. */
  unpin: boolean;
  /** OSO-931: the AUTHOR, on a post that could be public and is not. */
  makePublic: boolean;
  /** `makePublic`'s mirror: the author, on a post that IS public. */
  makePrivate: boolean;
  /** OSO-1143: may file this post's files in the group's documents. */
  addToDocuments: boolean;
  /**
   * OSO-1634: "Del i gruppechatten" — may share this post into its group's
   * chat by hand (`POST /posts/{id}/share-in-chat`). False once it is there.
   */
  shareInChat: boolean;
  /** OSO-672: this viewer's hide or delete sends the author a notice. */
  removalNotifiesAuthor: boolean;
  /** "Gem opslag": `PUT /posts/{id}/bookmark` would save it. */
  bookmark: boolean;
}

export interface PostSubject {
  /** `null` for a post whose author row is gone, and for an anonymous post. */
  authorId: number | null;
  isAnonymous: boolean;
  /** Already hidden posts have nothing to hide. */
  isHidden: boolean;
  /**
   * `published_at` is set: not still waiting on a video (OSO-490). Only
   * `addToDocuments` reads it, because the route files a file from a
   * published post only (OSO-1143).
   */
  isPublished: boolean;
  /**
   * THE VIEWER HAS ALREADY REPORTED THIS ONE.
   *
   * A per-SUBJECT fact rather than a per-principal one, which is why it is
   * here and not on `PostViewer`: `POST /posts/{id}/flags` answers
   * `409 conflict` on a second report of the same post, so a card that said
   * `can.flag: true` for a post the viewer has already flagged would advertise
   * an operation the route refuses. D11 states the correspondence in BOTH
   * directions and `test/api-v1-moderation.test.ts` asserts it, so this is a
   * required input rather than an optional refinement — a call site that
   * cannot answer it must find out (`contentRepo.flaggedByViewerFor`, batched)
   * rather than pass `false` and hope.
   */
  hasFlagged: boolean;
}

/**
 * The one fact a ROOT post has that a comment does not (OSO-876). Kept off
 * `PostSubject` so `commentCapabilities` cannot be handed it — a comment has
 * no pin, and a required field it would have to pass `false` for is a field
 * somebody eventually passes `row.pinnedAt != null` for on a comment.
 */
export interface PinnableSubject extends PostSubject {
  isPinned: boolean;
  /** OSO-931 — `FeedPostRow.isPublic`: public right now. */
  isPublic: boolean;
  /** OSO-931 — `FeedPostRow.mayBePublic`: a root in a group that allows it. */
  mayBePublic: boolean;
  /** OSO-931 — the raw column; see `FeedPostRow.isPublicStored`. */
  isPublicStored: boolean;
  /**
   * OSO-1634 — `contentRepo.sharableInChatFor`: the viewer holds a seat in
   * the group's chat, and the chat has no card for this post yet.
   */
  inChatToShare: boolean;
  /**
   * "Gem opslag": `contentRepo.bookmarkableSql` for this viewer, selected on
   * the row (`FeedPostRow.viewerMayBookmark`). The predicate the save route
   * runs, read rather than restated, so the two cannot drift.
   */
  mayBookmark: boolean;
  /** OSO-2326 (D5): a Nyt post whose comments its author closed. */
  commentsClosed?: boolean;
  /**
   * OSO-2326: this is a Nyt post's ROOT (`FeedPostRow.thetaNews` is set), not
   * a comment under one: only the root is managed by site admins (D4).
   */
  thetaNewsRoot?: boolean;
}

export interface PostViewer {
  id: number | null;
  /** An ACTIVE membership row on the post's group. Inheritance is not it. */
  isActiveMember: boolean;
  /**
   * OSO-1105: the member is suspended here until then — still a member, who
   * may read and report but not comment, react or vote. For an event post,
   * the suspension in the group its discussion is filed under
   * (`eventPostViewer`).
   */
  suspendedUntil: Date | null;
  /** Group admin, group moderator, or parent-group admin — `canModerate`. */
  canModerate: boolean;
  /**
   * An effective ADMIN of this group — their own `admin` row, or the one a
   * parent group's admin inherits (`canAdminister`). Strictly narrower than
   * `canModerate`: a moderator is not one. The one post action it gates is
   * pinning (OSO-876), decided with the product owner as admin-only.
   */
  canAdminister: boolean;
  /**
   * An effective admin or moderator OF THIS GROUP — their own role, or the
   * one a parent group's admin inherits. Today the same set as `canModerate`;
   * it was split off when `canModerate` still carried a platform-staff arm
   * (removed by OSO-517), and it stays split because the two answer
   * different questions.
   *
   * `canModerate` is the ACTION rule. `isGroupModerator` is for the one grant
   * §6.1 ruling 1 gave to a group's own moderators and to nobody else —
   * `anonymousAuthorRef`, the handle that says two anonymous posts came from
   * one member. Handing that to anyone outside the group would be a
   * correlation key over its anonymous authors, which is the ambient
   * superuser ruling 3 removed.
   *
   * If you are gating an ACTION, you want `canModerate`. This one exists for
   * gating KNOWLEDGE about who somebody is.
   */
  isGroupModerator: boolean;
  /**
   * OSO-1143: `canUploadDocument` on the post's group, the predicate
   * `POST /groups/{ref}/documents` enforces. Never for an event post: its
   * readers are not the group's, so its files are not filable there.
   */
  canUploadDocument: boolean;
  /**
   * OSO-1643: the post is in a GROUPLESS event's discussion. Its reports go to
   * Theta (`reportIllegal`), never to a group's queue (`flag`): there is no
   * group, and its organizers moderate it directly (D7).
   */
  groupless?: boolean;
  /**
   * OSO-2326: the post is a "Nyheder fra Theta" post or a comment under one
   * (`thetaNewsPostViewer`). Nobody is a member of its group: taking part is
   * any signed-in member's (D6; verification is the write gate's, as
   * everywhere), its reports go to Theta like a groupless event's (`groupless`
   * is set beside this), and its moderators are site staff (D5). Managing the
   * post itself is a site admin's (D4): its body through `PATCH /posts/{id}`,
   * its headline, time and deletion through `/theta-news/{id}`. `commentsClosed` is the thread's root's, for a viewer built
   * for one post; a card read in a list takes it from its own row
   * (`PinnableSubject.commentsClosed`).
   */
  thetaNews?: { siteAdmin: boolean; commentsClosed: boolean };
}

/**
 * TAKING PART — commenting, reacting, voting: an active member who is not
 * suspended (OSO-1105). Reporting is not taking part and stays on
 * `isActiveMember`: a suspended member can still tell the moderators about a
 * post.
 */
export function participates(viewer: PostViewer): boolean {
  return viewer.isActiveMember && viewer.suspendedUntil == null;
}

export function postCapabilities(
  post: PinnableSubject,
  viewer: PostViewer,
): PostCapabilities {
  const can = groupPostCapabilities(post, viewer);
  if (!viewer.thetaNews) return can;
  // OSO-2326 (v2): an article from Theta takes no comment and no reaction.
  const open = { ...can, comment: false, react: false };
  // A comment under a Nyt post is its author's, as anywhere (edit, delete),
  // and staff's to remove (`canModerate`).
  if (!post.thetaNewsRoot) return open;
  // OSO-2326 (D4): any site admin edits the ROOT's body (`PATCH /posts/{id}`);
  // its headline and time, and deleting it, are `/theta-news/{id}`'s, so the
  // generic `delete` is withdrawn.
  return {
    ...open,
    edit: viewer.thetaNews.siteAdmin,
    delete: false,
    removalNotifiesAuthor: false,
  };
}

function groupPostCapabilities(
  post: PinnableSubject,
  viewer: PostViewer,
): PostCapabilities {
  const signedIn = viewer.id != null;
  /**
   * ANONYMITY IS NOT A DISGUISE FROM YOURSELF. `posts.author_id` is still
   * populated on an anonymous post — it is the SERIALIZER that withholds it —
   * so the author still gets their own edit and delete affordances. What they
   * do not get is anybody else learning who they are.
   */
  const isAuthor = signedIn && post.authorId != null && post.authorId === viewer.id;

  return {
    // Author only. Editing another person's words is not a moderator right
    // (§2.6 #52), and it never was one here. Not while suspended (OSO-1105):
    // rewriting an old post is still writing in the group.
    edit: isAuthor && viewer.suspendedUntil == null,
    delete: isAuthor || viewer.canModerate,
    /**
     * `!isHidden` IS ENFORCED, and for one round it was not.
     * `POST /posts/{id}/hide` checked `canModerate` and nothing else, so a
     * moderator was handed `can.hide: false` on a held post and a 200 when
     * they did it anyway — D11's other direction, a `false` the route honours.
     * The route answers `409 conflict` now, on the precedent `flag` sets three
     * arms below: a second report of the same post is a 409 and the affordance
     * goes away once it has been used.
     */
    hide: viewer.canModerate && !post.isHidden,
    /**
     * THE SAME VERB POINTING THE OTHER WAY. `POST /posts/{id}/unhide` admits
     * the same principal and answers `409` on a post that is not hidden, so
     * this is `hide`'s predicate with the second arm flipped. It exists
     * because a moderator could hide a post and then find no way back
     * (OSO-378): the route was there, the affordance was not.
     */
    unhide: viewer.canModerate && post.isHidden,
    /**
     * Ruling 4's rule, applied to both kinds of participation: membership, in
     * a public group too. See src/modules/groups/access.ts.
     *
     * AND `!isHidden`, WHICH IS A SECOND AXIS AND NOT A SECOND SPELLING OF
     * THE FIRST. `isActiveMember` answers "may this viewer"; this arm answers
     * "is this row still in circulation", and the route has always answered
     * both: `reactionsRepo.findVisiblePost` — the reader behind
     * `PUT`/`DELETE /posts/{id}/reaction`, `GET /posts/{id}/reactions` and
     * both poll-vote verbs — filters `hidden_at IS NULL` FOR EVERYONE, on
     * purpose ("the author and a moderator may SEE a hidden post, and neither
     * may keep INTERACTING with it").
     *
     * Without it every representation of a held row advertised a 404: the
     * detail read (which exists precisely so a held post can be seen by its
     * author and a moderator), the moderation queue's embedded card, and a
     * held comment in a moderator's thread view. D11 binds `can` to the
     * enforced predicate in BOTH directions, so this is the same fact as the
     * filter, not a policy of its own.
     */
    react: participates(viewer) && !post.isHidden,
    /**
     * `comment` DOES NOT TAKE THE SECOND AXIS, and the asymmetry is real
     * rather than an oversight. `POST /posts/{id}/comments` resolves its
     * parent through `contentRepo.findPostForWrite`, which carries no
     * `hidden_at` filter, so the route really does answer 201 on a held
     * parent — the author of a post held for approval answering a question
     * about it is the case that keeps it that way. Withdrawing the affordance
     * here would break D11 in the other direction: a `false` that the route
     * honours anyway. See `heldPostReadable` below for the reading rule, and
     * `modules/events/post-container.ts` for the CONTAINER axis, which
     * leaves `comment` alone now that the route takes an event parent too.
     */
    comment: participates(viewer),
    /**
     * Nobody flags their own post, and a moderator acts directly instead of
     * queueing work for themselves — the exact condition `PostCard.tsx`
     * computes today as `canFlag`.
     *
     * THE MODERATOR ARM IS A BEHAVIOUR CHANGE and it is deliberate: the legacy
     * handler let a moderator file a flag, while the UI has never offered them
     * the button (the C21 class, pointing the other way). §2.11 #106's auth
     * column says "member, not the author, not a mod", so the server is made
     * to agree with the screen rather than the screen with the server.
     *
     * `!post.hasFlagged` is the fourth arm, and it is what makes the
     * capability and the route one decision: a second report of the same post
     * is a `409`, so the affordance goes away once it has been used.
     */
    flag:
      viewer.isActiveMember &&
      !viewer.groupless &&
      !isAuthor &&
      !viewer.canModerate &&
      !post.hasFlagged,
    reportIllegal: signedIn && !isAuthor,
    /**
     * OSO-876. ADMINS ONLY — not moderators — which is why this is the one
     * predicate in the file on `canAdminister`. A pin is a statement about
     * what the group is about, and that is the admin's call.
     *
     * `!isHidden`: a withdrawn post is not pinned to anything, and
     * `contentRepo.setHidden` clears the pin in the same UPDATE, so the two
     * arms cannot disagree with the row. `!isPinned` on the same 409
     * precedent as `hide`: `POST /posts/{id}/pin` on a pinned post is a
     * conflict, so the affordance goes away once it has been used.
     */
    pin: viewer.canAdminister && !post.isHidden && !post.isPinned,
    /** The same verb the other way, bound to `POST /posts/{id}/unpin`. */
    unpin: viewer.canAdminister && post.isPinned,
    /**
     * OSO-931. THE AUTHOR AND NOBODY ELSE — decided with the product owner:
     * an admin cannot make someone else's words public. An anonymous post's
     * author may too (`authorId` is the real author here; the card hides it).
     * `POST /posts/{id}/make-public` refuses every arm withdrawn here: a
     * public group, a group that has turned the feature off, a comment, and
     * a post that already is (409).
     */
    makePublic: isAuthor && post.mayBePublic && !post.isPublic,
    /**
     * `POST /posts/{id}/make-private`. Authorship and nothing else — the
     * author may go back even after leaving the group — on the STORED flag,
     * not the effective one: while the group has the feature off (or is
     * public) the post is not public, but the flag would revive it the moment
     * that changed back, so the author can still clear it (review M1).
     */
    makePrivate: isAuthor && post.isPublicStored,
    /**
     * OSO-1143. The publish route takes a file attached to a PUBLISHED, VISIBLE post in
     * the group (`documentsRepo.findGroupFileAttachment`), so a held one is
     * not offered. The client draws it on file chips only.
     */
    addToDocuments: viewer.canUploadDocument && post.isPublished && !post.isHidden,
    /**
     * OSO-1634. A SEAT IN THE CHAT, NOT A ROLE: whoever can read the chat may
     * put any post of the group in it, once (the route's 409 after that). A
     * held or not yet published post is nobody's to share. Not while
     * suspended (OSO-1105): a card is writing in the chat, which a suspended
     * member may read and not write in (`refuseSuspendedInGroupChat`).
     */
    shareInChat: post.inChatToShare && post.isPublished && !post.isHidden && viewer.suspendedUntil == null,
    removalNotifiesAuthor: removalNotifiesAuthor(post, viewer, isAuthor),
    bookmark: signedIn && post.mayBookmark,
  };
}

/**
 * WHETHER A REMOVAL BY THIS VIEWER REACHES THE AUTHOR (OSO-672). Not a verb:
 * the fact the removal dialog's "Forfatteren får besked" and rule picker are
 * drawn from. The routes notify when a MODERATOR removes somebody else's
 * content (`POST /posts/{id}/hide`, `DELETE /posts/{id}`), and
 * `notifyPostRejected` then drops it when there is no author row to tell (an
 * account deleted since, `posts.author_id` SET NULL). The client cannot tell
 * that case from an anonymous post, whose author IS told: both arrive with
 * `author: null`. So the server says it.
 */
function removalNotifiesAuthor(post: PostSubject, viewer: PostViewer, isAuthor: boolean): boolean {
  return viewer.canModerate && !isAuthor && post.authorId != null;
}

export interface CommentCapabilities {
  edit: boolean;
  delete: boolean;
  hide: boolean;
  unhide: boolean;
  react: boolean;
  reply: boolean;
  flag: boolean;
  /**
   * OSO-1594: may report this to Theta as illegal content
   * (`POST /posts/{id}/reports`). Anybody signed in who is served it and did
   * not write it: a moderator and a non-member reading a public post too.
   * NOT false once used: the route's 409 says so, and the client keeps the
   * affordance apart from `flag`, which is the group's own queue.
   */
  reportIllegal: boolean;
  /** OSO-1143, as on a post. */
  addToDocuments: boolean;
  /** OSO-672, as on a post. */
  removalNotifiesAuthor: boolean;
  /** OSO-2354: "Gem kommentar", `PUT /posts/{id}/bookmark` would save it. */
  bookmark: boolean;
}

/**
 * The same rules, at comment depth (§2.6 #49/#50).
 *
 * It is a separate function and not `postCapabilities` with a renamed key,
 * because the two vocabularies genuinely differ: a comment cannot be pinned
 * and has no title to edit, and `reply` is the predicate
 * `POST /posts/{id}/comments` enforces where a post's `comment` is. Every
 * predicate they DO share is spelled identically here on purpose — if one of
 * them ever needs to diverge, it should be visible as a change to this file.
 */
export function commentCapabilities(
  comment: PostSubject & {
    /** OSO-2354: `contentRepo.bookmarkableSql`, read off the row as on a post. */
    mayBookmark: boolean;
  },
  viewer: PostViewer,
): CommentCapabilities {
  const signedIn = viewer.id != null;
  const isAuthor =
    signedIn && comment.authorId != null && comment.authorId === viewer.id;

  return {
    edit: isAuthor && viewer.suspendedUntil == null,
    delete: isAuthor || viewer.canModerate,
    hide: viewer.canModerate && !comment.isHidden,
    unhide: viewer.canModerate && comment.isHidden,
    // The same second axis as a post's, for the same reason and against the
    // same reader: `findVisiblePost` filters `hidden_at IS NULL` for everyone,
    // and a moderator's thread view (`includeHidden: viewer.canModerate`) is
    // where a held comment's `can` block is actually rendered.
    // OSO-2326 (v2): nothing under an article from Theta takes a reaction or a reply.
    react: participates(viewer) && !comment.isHidden && !viewer.thetaNews,
    reply: participates(viewer) && !viewer.thetaNews,
    // A COMMENT IS FLAGGABLE on exactly the same terms — `findFlaggablePost`
    // has never restricted reporting to root posts and
    // `moderation_flags.post_id` is any post — so the fourth arm is here too.
    flag:
      viewer.isActiveMember &&
      !viewer.groupless &&
      !isAuthor &&
      !viewer.canModerate &&
      !comment.hasFlagged,
    reportIllegal: signedIn && !isAuthor,
    addToDocuments: viewer.canUploadDocument && comment.isPublished && !comment.isHidden,
    removalNotifiesAuthor: removalNotifiesAuthor(comment, viewer, isAuthor),
    bookmark: signedIn && comment.mayBookmark,
  };
}

/**
 * MAY THIS VIEWER READ A POST THAT IS HELD? — the TypeScript twin of
 * `heldPostVisible` in src/db/visibility.ts
 *
 * `approval_mode` holds a post or comment by setting `hidden_at`, and a
 * moderator's `hide-post` verdict sets the same column. The row is not gone —
 * it is WITHDRAWN — and exactly two principals still read it: the person who
 * wrote it, and the person who has to decide about it. Everyone else gets the
 * 404 an absent post gets (D7): a 403 would confirm the post exists to the
 * very people it was hidden from.
 *
 * WHY A TWIN AND NOT ONE FUNCTION. A COLLECTION needs the answer per row,
 * inside the query, so `src/data/events.ts#eventPostsPage` and the event
 * comment counters take the SQL predicate; a single-row route already has the
 * facts in hand and cannot spend a round trip on them. What must not happen
 * again is the THIRD and FOURTH spelling — this rule was written out inline
 * twice in this file's routes and once more in the flag write, and the event
 * discussion grew a `hidden_at IS NULL` for every principal instead, which is
 * how a held comment came to be unreadable at every address in the surface
 * while its queue row said `content: null`. One function per language, and
 * they sit under one name.
 *
 * IT IS NOT A LICENCE TO INTERACT. `src/data/reactions.ts` filters
 * `hidden_at IS NULL` for everybody on purpose: the author and a moderator may
 * SEE a held post and neither may react to it or vote in its poll, so a caller
 * that admits a held row withdraws those affordances in the same breath.
 *
 * THAT SENTENCE USED TO END "— which is what `postCapabilities` already does
 * through `isHidden`", AND IT WAS FALSE WHEN IT WAS WRITTEN. `isHidden` was
 * consumed by `hide` and by nothing else, so `react` was `isActiveMember`
 * alone and every held row advertised a reaction the route answered 404 for.
 * It is true now, of `react` on both functions, AND of the ballot:
 * `pollCapabilities` (src/modules/reactions/capabilities.ts) takes
 * `postIsHidden` as a required subject fact, supplied per row through
 * `PostCardExtras.isHidden`. That was the last member of the class — it had
 * been recorded here as an open frontier, MEASURED as `can.vote: true` beside
 * `can.react: false` on the same held post's detail document, and closed in
 * the same round rather than handed on.
 *
 * IT IS ALSO A RULE ABOUT THE THREAD AND NOT ONLY THE ROW. A visible COMMENT
 * under a HELD ROOT passed `findVisiblePost` as well, so the five routes
 * behind it accepted an interaction with content the caller is answered 404
 * for at every read. `routes/v1/posts.ts#requireReactablePost` now asks
 * `contentRepo.threadRootWithheld` and then this file's twin,
 * `heldPostReadable`, through `requireReadableThread` — the same function the
 * reads use, so `can.react: true` on the two principals a withdrawn thread
 * still admits is honoured rather than contradicted.
 */
export function heldPostReadable(
  post: { hiddenAt: Date | null; staffHiddenAt: Date | null; authorId: number | null },
  viewer: PostViewer,
): boolean {
  if (post.hiddenAt == null) return true;
  if (viewer.id != null && post.authorId === viewer.id) return true;
  // OSO-1595: a hide by Theta's staff is not the group's to review.
  return viewer.canModerate && post.staffHiddenAt == null;
}
