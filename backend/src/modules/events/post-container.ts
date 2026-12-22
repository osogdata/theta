/**
 * A POST'S CONTAINER, AND WHICH `/posts/*` OPERATIONS CAN REACH IT
 *
 * `posts.container_type` is `'group'` or `'event'`. The `/posts/*` surface was
 * built for the first one: its readers filter `container_type = 'group'`, its
 * permalink is `/grupper/{slug}/opslag/{id}`, and §2.8 #76 gives an event
 * discussion no reply field at all. An event post is therefore reachable
 * through SOME of those operations and not others — and D11 requires the `can`
 * block on an event post card to say exactly which.
 *
 * WHY THIS IS A MODULE AND NOT TWO BOOLEANS IN A SERIALIZER
 *
 * Because it was two booleans in a serializer, and they were wrong. The event
 * card withdrew `comment` and left `edit` and `hide` advertised while both
 * routes answered 404 — after running the write and rolling it back. That
 * happened because two files independently decided what an event post's
 * reachability means: the readers in `src/data/content.ts` said one thing by
 * filtering, and `routes/v1/events.ts` said another by stripping one field.
 *
 * So the rule gets ONE spelling. `addressableAsPost()` is the predicate; the
 * table below is the per-operation answer, and every entry NAMES THE READER it
 * is derived from, so the day a reader changes there is exactly one line to
 * change with it — and `test/api-v1-events.test.ts` probes every one of the
 * six against its real route, so a reader that changes without this table
 * lands on a red assertion instead of shipping a lie.
 */

export type PostContainerType = "group" | "event";

/**
 * IS THIS POST ADDRESSABLE THROUGH THE `/posts/{id}` SURFACE?
 *
 * ONE SPELLING OF THE CONTAINER TEST, for the readers that really do want to
 * exclude a container rather than to authorise a viewer: `hydrateFeed` and
 * `feedItemPredicateSql` say `container_type = 'group'` because a FEED is
 * group content by definition (and because three partial indexes carry that
 * predicate verbatim), and the `/posts/{id}` surface is built on them.
 *
 * IT IS NOT THE VISIBILITY RULE, AND IT MUST NOT BE USED AS ONE. This
 * function's first version of this note asked the content domain to gate its
 * subject readers on it; that would have been wrong, and what actually landed
 * is right: a reader deciding whether THIS VIEWER may see a post uses
 * `postReadable` (`src/db/visibility.ts`), which carries the group half and
 * delegates the container half to `eventVisible` — so a member of the event
 * keeps their access instead of a whole container being cut off. Reach for
 * `postReadable` unless what you mean is literally "this collection is made of
 * group posts".
 */
export function addressableAsPost(containerType: PostContainerType): boolean {
  return containerType === "group";
}

/** The `can` block a post card carries (`schemas/posts.ts#PostCapabilities`). */
export interface PostAffordances {
  edit: boolean;
  delete: boolean;
  hide: boolean;
  unhide: boolean;
  react: boolean;
  comment: boolean;
  flag: boolean;
  reportIllegal: boolean;
  pin: boolean;
  unpin: boolean;
  makePublic: boolean;
  makePrivate: boolean;
  addToDocuments: boolean;
  shareInChat: boolean;
  removalNotifiesAuthor: boolean;
  bookmark: boolean;
}

/**
 * The `can` block a COMMENT carries (`schemas/posts.ts#CommentCapabilities`).
 *
 * The same six operations against the same six routes — `reply` is spelled
 * `comment` on a post and is the same `POST /posts/{id}/comments` — so the
 * table above answers for both and there is no second table.
 */
export interface CommentAffordances {
  edit: boolean;
  delete: boolean;
  hide: boolean;
  unhide: boolean;
  react: boolean;
  reply: boolean;
  flag: boolean;
  reportIllegal: boolean;
  addToDocuments: boolean;
  removalNotifiesAuthor: boolean;
  bookmark: boolean;
}

/**
 * PER OPERATION: DOES THE ROUTE'S SUBJECT READER ADMIT A `container_type =
 * 'event'` POST TODAY?
 *
 * MEASURED, not assumed — every `true` here is a route that really answers
 * 2xx on an event post, and every `false` is a route that really answers 404.
 * `test/api-v1-events.test.ts` probes all six against their real routes, per
 * principal, so a reader that changes lands on a red assertion.
 *
 * THE PREDICTION THIS TABLE CARRIED WAS WRONG, AND THE CORRECTION IS THE
 * INTERESTING PART. It used to say the three `true`s were "true only because
 * their readers carry NO container predicate yet", and that `delete` would
 * flip to `addressableAsPost("event")` the day the content domain closed the
 * anonymous leak. That day came and `delete` did NOT flip: the fix was
 * `postReadable` — a VISIBILITY predicate that delegates to `eventVisible` —
 * and not a hard `container_type = 'group'` filter, so `findPostForWrite`
 * still resolves an event post for a viewer the EVENT admits. Which is the
 * right shape: `/posts/{id}` is not addressable for an event post because its
 * FEED hydrator excludes the container, not because a post inside an event is
 * unreachable in principle.
 *
 * So the two questions really are different, and the table is the place they
 * are kept apart:
 *   ADDRESSABILITY  does this route's subject reader admit the row at all
 *                   (`hydrateFeed` says no, `findPostForWrite` says yes);
 *   VISIBILITY      may THIS viewer see it (`postReadable`, everywhere).
 */
const REACHABLE_ON_AN_EVENT_POST: Readonly<PostAffordances> = Object.freeze({
  /**
   * `PATCH /posts/{id}` -> `readPostDetail`, which serves an event's posts
   * and comments through `readEventPostDetail`. 200.
   */
  edit: true,
  /**
   * `POST /posts/{id}/hide` and `/unhide` — the same read-back, with the
   * event's moderators (`eventPostViewer`) as the principals. 200.
   */
  hide: true,
  unhide: true,
  /**
   * `POST /posts/{id}/comments` takes an event post as its parent: the
   * parent is read through `findPostForWrite` (`postReadable`, the EVENT's
   * rule), the comment is stored in the event like its root, and the
   * membership check there is the event's own comment rule. 201.
   */
  comment: true,
  /**
   * `DELETE /posts/{id}` -> `contentRepo.findPostForWrite`, which carries
   * `postReadable` (group AND container — so the EVENT's rule) and does NOT
   * re-read through the feed hydrator afterwards. 204, measured.
   */
  delete: true,
  /**
   * `POST /posts/{id}/pin` and `/unpin` (OSO-876) refuse a non-group container
   * outright (`requireAddressableAsPost`, 404): a pin sorts a GROUP's listing,
   * and an event discussion has no pinned block to sort into.
   */
  pin: addressableAsPost("event"),
  unpin: addressableAsPost("event"),
  /**
   * `POST /posts/{id}/make-public` / `make-private` (OSO-931) refuse a
   * non-group container the same way (`requireAddressableAsPost`, 404), and
   * the visibility arm admits a group post only.
   */
  makePublic: addressableAsPost("event"),
  makePrivate: addressableAsPost("event"),
  /**
   * `POST /groups/{ref}/documents` takes a file attached to a post in the
   * GROUP's own container only (`documentsRepo.findGroupFileAttachment`,
   * OSO-1143): an event post's readers are not the group's.
   */
  addToDocuments: addressableAsPost("event"),
  /**
   * `POST /posts/{id}/share-in-chat` (OSO-1634) refuses a non-group
   * container (`requireAddressableAsPost`, 404): an event's discussion is
   * not the group's to put in its chat.
   */
  shareInChat: addressableAsPost("event"),
  /**
   * `PUT /posts/{id}/bookmark` refuses a non-group container (404,
   * `contentRepo.bookmarkableSql`), a comment in an event's discussion too
   * (OSO-2354): "Gemte" lists what sits in a group's own feed only.
   */
  bookmark: addressableAsPost("event"),
  /**
   * `PUT /posts/{id}/reaction` -> `reactionsRepo.findVisiblePost`, likewise
   * `postReadable`. 200, measured — but that reader ALSO filters `hidden_at
   * IS NULL` for everyone, which is the second axis below.
   */
  react: true,
  /**
   * `POST /posts/{id}/flags` -> `groupsRepo.findFlaggablePost`, which carries
   * `postContainerVisible`. 201, measured.
   */
  flag: true,
  /** `POST /posts/{id}/reports` (OSO-1594) -> `findPostForWrite`, as a comment's parent. 201, measured. */
  reportIllegal: true,
  /**
   * Not an address but a fact about one: `DELETE /posts/{id}` and `/hide`
   * take an event post (above) and notify its author as on any (OSO-672).
   */
  removalNotifiesAuthor: true,
});

/**
 * AND WHAT A *HELD* POST WITHDRAWS ON TOP — a second axis, not a special case
 *
 * `GET /events/{id}/posts` shows a post held by `approval_mode` to its AUTHOR
 * and to a MODERATOR (`heldPostVisible`, src/db/visibility.ts). Those two can
 * SEE it; what they cannot do is keep interacting with it, and the routes say
 * so already:
 *
 *   · `PUT`/`DELETE /posts/{id}/reaction`, `GET /posts/{id}/reactions` and
 *     both poll-vote verbs resolve through `reactionsRepo.findVisiblePost`,
 *     which filters `hidden_at IS NULL` FOR EVERYONE — deliberately: "the
 *     author and a moderator may SEE a hidden post, and neither may keep
 *     INTERACTING with it. Hiding a post withdraws it from circulation."
 *     So `react` is 404 on a held row and the card must not advertise it.
 *
 *   · `POST /posts/{id}/flags` refuses a held post to everyone but its author
 *     and a moderator (routes/v1/moderation.ts), and refuses THOSE TWO for
 *     other reasons ("not your own", "act directly"). `postCapabilities`
 *     already returns `flag: false` for both, so this is belt and braces —
 *     but it is the structural statement, and it is here rather than implied.
 *
 * `delete` survives: `DELETE /posts/{id}` resolves through
 * `contentRepo.findPostForWrite`, which carries no `hidden_at` filter, and
 * the author of a held comment withdrawing it is exactly what should work.
 */
const REACHABLE_ON_A_HELD_POST: Readonly<Pick<PostAffordances, "react" | "flag">> =
  Object.freeze({ react: false, flag: false });

/**
 * A DISCUSSION CARD, FINISHED: `can` reduced to what the routes can honour,
 * and the hold declared.
 *
 * It withdraws and never grants: a capability the viewer does not have stays
 * false. The container question — "is this operation reachable at this address
 * at all" — and the hold question are answered here; "may THIS viewer do it"
 * was already answered by `postCapabilities`.
 *
 * `isHidden` IS PRODUCED HERE, not by the caller, so a card cannot be built
 * without answering it. The two call sites (the collection and the 201) go
 * through this one function for the same reason the `can` block does: two
 * places deciding what an event post looks like is how the last one of these
 * bugs was born.
 */
export function eventPostCard<
  T extends {
    can: PostAffordances;
    /** OSO-582: the preview carries its own hold now — see the map below. */
    comments?: { can: CommentAffordances; isHidden: boolean }[];
  },
>(card: T, row: { hiddenAt: Date | null }): T & { isHidden: boolean } {
  const can = card.can;
  const held = row.hiddenAt != null;
  return {
    ...card,
    isHidden: held,
    can: {
      edit: can.edit && REACHABLE_ON_AN_EVENT_POST.edit,
      delete: can.delete && REACHABLE_ON_AN_EVENT_POST.delete,
      hide: can.hide && REACHABLE_ON_AN_EVENT_POST.hide,
      unhide: can.unhide && REACHABLE_ON_AN_EVENT_POST.unhide,
      react:
        can.react &&
        REACHABLE_ON_AN_EVENT_POST.react &&
        (!held || REACHABLE_ON_A_HELD_POST.react),
      comment: can.comment && REACHABLE_ON_AN_EVENT_POST.comment,
      flag:
        can.flag &&
        REACHABLE_ON_AN_EVENT_POST.flag &&
        (!held || REACHABLE_ON_A_HELD_POST.flag),
      reportIllegal: can.reportIllegal && REACHABLE_ON_AN_EVENT_POST.reportIllegal,
      pin: can.pin && REACHABLE_ON_AN_EVENT_POST.pin,
      unpin: can.unpin && REACHABLE_ON_AN_EVENT_POST.unpin,
      makePublic: can.makePublic && REACHABLE_ON_AN_EVENT_POST.makePublic,
      makePrivate: can.makePrivate && REACHABLE_ON_AN_EVENT_POST.makePrivate,
      addToDocuments: can.addToDocuments && REACHABLE_ON_AN_EVENT_POST.addToDocuments,
      shareInChat: can.shareInChat && REACHABLE_ON_AN_EVENT_POST.shareInChat,
      removalNotifiesAuthor: can.removalNotifiesAuthor && REACHABLE_ON_AN_EVENT_POST.removalNotifiesAuthor,
      bookmark: can.bookmark && REACHABLE_ON_AN_EVENT_POST.bookmark,
    },
    ...(card.comments
      ? {
          comments: card.comments.map((comment) => ({
            ...comment,
            /**
             * THE REAL HOLD, SINCE OSO-582. This used to pass a hardcoded
             * `{ hiddenAt: null }` on the argument that
             * `contentRepo.commentPreviewsFor` selects `hidden_at IS NULL`
             * for every reader without exception, so a preview could not
             * contain a held row. That stopped being true when the feed's
             * previews started carrying held rows to their author and to a
             * moderator, and the preview now says which it is.
             *
             * Nothing was leaking while it lied — `commentCapabilities`
             * withdraws `react` upstream and `flag` is already false for both
             * principals a hold admits, and this table only ever ANDs. But a
             * second axis that is fed a constant is one that stops being a
             * check, so it is fed the row.
             */
            can: eventPostCommentCan(comment.can, comment),
          })),
        }
      : {}),
  };
}

/**
 * THE SAME TWO AXES AT COMMENT DEPTH — one rename and no second table.
 *
 * `reply` is `POST /posts/{id}/comments`, which is the operation a post calls
 * `comment`; nothing else about the six differs, so they read off the tables
 * above rather than off a copy of them. This is what the moderation domain
 * used to do by renaming its block into `PostAffordances`, running
 * `eventPostCard` over a bare `{ can }`, and renaming it back.
 *
 * IT EXISTS BECAUSE THE PREVIEW GREW A `can` (OSO-538): the rows under a
 * discussion card are event posts too, and a card that advertises `reply` on
 * one is advertising a 404. `test/api-v1-events.test.ts` asserts the
 * withdrawal against the real routes, the way the card's is asserted.
 */
export function eventPostCommentCan(
  can: CommentAffordances,
  /**
   * The hold, from whichever shape the caller is holding: the moderation
   * queue has the `posts` row and its `hidden_at`, the discussion preview has
   * the serialized `PostComment` and its `isHidden` (OSO-582). One boolean
   * either way, rather than a second overload of one table.
   */
  row: { hiddenAt: Date | null } | { isHidden: boolean },
): CommentAffordances {
  const held = "isHidden" in row ? row.isHidden : row.hiddenAt != null;
  return {
    edit: can.edit && REACHABLE_ON_AN_EVENT_POST.edit,
    delete: can.delete && REACHABLE_ON_AN_EVENT_POST.delete,
    hide: can.hide && REACHABLE_ON_AN_EVENT_POST.hide,
    unhide: can.unhide && REACHABLE_ON_AN_EVENT_POST.unhide,
    react:
      can.react &&
      REACHABLE_ON_AN_EVENT_POST.react &&
      (!held || REACHABLE_ON_A_HELD_POST.react),
    reply: can.reply && REACHABLE_ON_AN_EVENT_POST.comment,
    flag:
      can.flag &&
      REACHABLE_ON_AN_EVENT_POST.flag &&
      (!held || REACHABLE_ON_A_HELD_POST.flag),
    reportIllegal: can.reportIllegal && REACHABLE_ON_AN_EVENT_POST.reportIllegal,
    addToDocuments: can.addToDocuments && REACHABLE_ON_AN_EVENT_POST.addToDocuments,
    removalNotifiesAuthor: can.removalNotifiesAuthor && REACHABLE_ON_AN_EVENT_POST.removalNotifiesAuthor,
    bookmark: can.bookmark && REACHABLE_ON_AN_EVENT_POST.bookmark,
  };
}
