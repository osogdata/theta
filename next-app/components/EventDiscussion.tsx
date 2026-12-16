"use client";

import { PostCard } from "./PostCard";
import { PostComposer } from "./PostComposer";
import { Loader } from "./ui/Loading";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useV1EventPosts, type ThetaEvent } from "@/lib/hooks/useEvents";
import { GrouplessEventContext } from "@/lib/hooks/useGrouplessEvent";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/cEvents";

/**
 * THE EVENT DISCUSSION, ON /api/v1 — spec §2.8 #75
 *
 * `/comments` IS `/posts`, AND THE ROWS ARE POST CARDS. Each one is the same
 * `PostCard` the group feed serves — with its permalink pointed at the event —
 * so this renders the SAME component the feed does instead of a bespoke
 * comment thread. `topicId` is gone from the payload entirely rather than
 * shipped as a hard-coded `null` (E8): there are no topics.
 *
 * AND IT IS LAID OUT AS THE GROUP FEED IS (OSO-1227): a heading on the page,
 * the group feed's own "Opret opslag" (`PostComposer`, pointed at the event),
 * and the cards beneath it. It used to be one white card holding a white card
 * per post and an inline box at the bottom, which read as boxes in a box.
 *
 * WHAT WENT AWAY WITH IT:
 *
 *  - THE OPTIMISTIC COMMENT, and the merge that reconciled it. Thirty lines
 *    built a fake `TopComment` out of `currentUser` — username, avatar
 *    template, a hand-escaped `<p>` of cooked HTML, a `reply_to_post_number`,
 *    an empty reaction array — then matched it back to the server's row by a
 *    negative id. `username` is gone from the wire (O-21) and `cooked` is now
 *    server-rendered from `bodyMarkdown`, so the forgery cannot be built and
 *    does not need to be: the write answers the finished card.
 *  - `buildPostBody`. Attachments are ROWS in the request (§1.12), not
 *    `![name](upload://…)` tokens appended to the text.
 *  - The unpaged read. The legacy route returned the whole discussion; this is
 *    cursor-paged, oldest first.
 *
 * `can.comment` IS THE GATE, and it is stricter than what stood here: the
 * legacy rule let any signed-in reader of a public group write, and ruling 4
 * requires an ACTIVE MEMBERSHIP of the event's discussion group. Attaching a
 * FILE asks a second question, `can.commentWithAttachment`, because a post's
 * attachments are found by their group and would otherwise outrun a private
 * event's own visibility.
 */
export function EventDiscussion({ event, asPage = false }: {
  event: ThetaEvent;
  /** The discussion IS the page (`/begivenheder/[id]/diskussion`): its heading is the page's h1. */
  asPage?: boolean;
}) {
  const t = useT(m);
  const tc = useT(common);
  const { data: currentUser } = useCurrentUser();

  /**
   * A PUBLIC event (OSO-785) opens its page to anybody with the link and its
   * discussion only to members and attendees; `can.readDiscussion` is that
   * answer, so the posts are not even asked for where they would be a 404.
   */
  const readable = event.can.readDiscussion;
  const postsQuery = useV1EventPosts(event.id, { enabled: readable });
  const posts = postsQuery.data?.pages.flatMap((page) => page.items) ?? [];

  /**
   * THE DISCUSSION GROUP IS THE SERVER'S ANSWER, NOT `groups[0]` (OSO-417).
   *
   * This read `event.groups[0]?.id` under a comment calling it "the event's
   * most permissive hosting group (E5)". It is not: `groups` is ordered by id,
   * while the server orders by PRIVACY first with id only as the tie-break
   * (`data/events.ts#discussionGroupSelect`). On a co-hosted event those are
   * different groups, and the consequences were not cosmetic — the attachment
   * was uploaded against one group and checked against the other (`422
   * attachmentNotOwned`), and the @-mention scope named the wrong group's
   * members. The comment simply could not be sent.
   *
   * The client cannot compute it either: `GroupSummary` carries no
   * `privacyLevel`, so the rule is not expressible here. So the server states
   * it, and the composer is scoped to exactly that group. `can.comment` is
   * false whenever it is `null` (there is nothing to file the post under), so
   * the second half of the gate below withholds nothing the server allows.
   *
   * AN EVENT WITH NO GROUP (OSO-1643) is the exception: `null` there, and its
   * discussion is filed under a hidden host group the client never names.
   * `GrouplessEventContext` tells the composer to ask the event instead
   * (mentions, uploads) and the group nothing; each card says so of itself
   * (`discussionEvent`, see `PostCard`).
   */
  const groupId = event.discussionGroupId ?? undefined;
  const writable = groupId !== undefined || event.groupless;

  return (
    <GrouplessEventContext value={event.groupless ? event.id : null}>
    {/* The group feed's reading width (672px, centred), not the event page's
        full one: posts here read like the feed's. No `aside:max-w-none`, since
        this page has no right-hand column to make room for (pageColumns.ts). */}
    <section aria-labelledby="event-discussion-heading" className="w-full max-w-2xl mx-auto space-y-4 pt-2">
      <EventDiscussionHeading count={event.postCount} page={asPage ? { event: event.title } : undefined} />

      {!readable ? (
        <DiscussionNote>
          {currentUser && event.can.rsvp ? t.signUpToTalk : t.talkIsForParticipants}
        </DiscussionNote>
      ) : (
        <>
          {/* `can.comment`, the route's own predicate. A private event in a
              public group answers 422 for an attachment, so the file tools
              are drawn from the second capability, not the first. */}
          {currentUser && event.can.comment && writable && (
            <PostComposer
              groupId={groupId}
              event={{ id: event.id, attachments: event.can.commentWithAttachment }}
            />
          )}
          {/* Readable but not yet theirs to write in: a stranger on an open
              sign-up event in a public group is one answer away (OSO-785). */}
          {currentUser && !event.can.comment && event.can.rsvp && (
            <DiscussionNote>{t.signUpToTalk}</DiscussionNote>
          )}

          {postsQuery.isLoading ? (
            <Loader />
          ) : posts.length > 0 ? (
            <div className="space-y-4">
              {/* THE TARGET OF `#opslag-{id}`. The server mints that fragment for
                  every event post it serialises (`eventPostPermalink`), and the
                  moderation queue's "Vis i kontekst" link now uses it too — so the
                  anchor has to exist here or the deep link lands on the page and
                  nowhere in it. */}
              {posts.map((post) => (
                <div key={post.id} id={`opslag-${post.id}`}>
                  <PostCard post={post} commentAttachments={event.can.commentWithAttachment} />
                </div>
              ))}
              {postsQuery.hasNextPage && (
                <button
                  type="button"
                  onClick={() => postsQuery.fetchNextPage()}
                  disabled={postsQuery.isFetchingNextPage}
                  className="w-full py-2 text-sm text-primary hover:underline disabled:opacity-50"
                >
                  {postsQuery.isFetchingNextPage ? t.loadingDots : tc.showMore}
                </button>
              )}
            </div>
          ) : (
            <DiscussionNote>{t.noPostsYet}</DiscussionNote>
          )}
        </>
      )}
    </section>
    </GrouplessEventContext>
  );
}

/**
 * The heading, on the page and not in a card: its left edge is the cards' edge.
 *
 * ON THE DISCUSSION'S OWN PAGE IT IS THE H1 (OSO-1339), and the same size, so
 * nothing moves. The event's name belongs in it — "Diskussion" alone does not
 * say whose — but the back chip right above already shows that name, so it is
 * there for a screen reader only (`event`) rather than drawn a second time.
 */
function EventDiscussionHeading({ count, page }: { count?: number; page?: { event?: string } }) {
  const t = useT(m);
  const Heading = page ? "h1" : "h2";
  return (
    <Heading id="event-discussion-heading" className="font-bold text-foreground">
      {t.discussion}
      {page?.event && <span className="sr-only">{` · ${page.event}`}</span>}
      {/* The event's OWN count, which counts exactly these rows — not the
          length of whichever pages happen to be loaded. */}
      {count !== undefined && count > 0 && (
        <span className="ml-2 text-sm font-normal text-muted-foreground">({count})</span>
      )}
    </Heading>
  );
}

function DiscussionNote({ children }: { children: React.ReactNode }) {
  return <p className="py-4 text-sm text-subtle-foreground text-center">{children}</p>;
}

/**
 * THE SECTION BEFORE ITS EVENT HAS LOADED (the discussion page). The heading
 * is known up front; the count beside it is not.
 */
export function EventDiscussionLoading() {
  return (
    <section className="space-y-4 pt-2">
      <EventDiscussionHeading page={{}} />
      <Loader />
    </section>
  );
}
