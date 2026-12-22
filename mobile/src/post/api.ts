import type { ApiRequest } from "../dm/transport";
import type { Envelope } from "../dm/types";
import type { components } from "@theta/api-client";

import type { CardPost, Comment, EventPostCard, FeedEntry, Group, GroupRule, LinkPreview, Poll, Post, PostReactions, Reactor } from "./types";
import type { FeedSort } from "../../../next-app/lib/feedSort";

/** A path segment from a caller's string (a slug may be anything a link carried): encoded. Numbers are typed ids. */
export const seg = (ref: string | number) => encodeURIComponent(String(ref));

type S = components["schemas"];

export type Call = <T>(req: ApiRequest) => Promise<Envelope<T>>;

type Paged = { cursor?: string; limit?: number; ifChanged?: string };
export type { FeedSort };

/**
 * The content calls — the post card's writes, and the reads the feed, post and
 * group screens make — spread into `createApi` (src/dm/api.ts), so they ride
 * the same `ApiContext` and fixture transport as the DM screens.
 */
export function postCalls(call: Call) {
  return {
    feed: (q: Paged & { sort?: FeedSort } = {}) => call<FeedEntry[] | null>({ method: "GET", path: "/feed", query: q }),
    group: (ref: string | number) => call<Group>({ method: "GET", path: `/groups/${seg(ref)}` }),
    groupPosts: (ref: string | number, q: Paged & { sort?: FeedSort } = {}) =>
      call<CardPost[] | null>({ method: "GET", path: `/groups/${seg(ref)}/posts`, query: q }),
    post: (id: number, q: { ifChanged?: string } = {}) => call<Post | null>({ method: "GET", path: `/posts/${id}`, query: q }),
    comments: (id: number, q: Paged & { depth?: "1" | "all" } = {}) =>
      call<Comment[] | null>({ method: "GET", path: `/posts/${id}/comments`, query: q }),
    eventPosts: (eventId: number, q: Omit<Paged, "ifChanged"> = {}) =>
      call<EventPostCard[]>({ method: "GET", path: `/events/${eventId}/posts`, query: q }),
    /** A new post in an event's discussion; the key is the box's own, so a retry is replayed, not repeated. */
    createEventPost: (eventId: number, body: { bodyMarkdown: string }, idempotencyKey: string) =>
      call<EventPostCard>({ method: "POST", path: `/events/${eventId}/posts`, body, idempotencyKey }),

    /** One reaction per person: setting another swaps it. Both answer the whole summary. */
    setReaction: (postId: number, emoji: string) =>
      call<PostReactions>({ method: "PUT", path: `/posts/${postId}/reaction`, body: { emoji } }),
    removeReaction: (postId: number, emoji: string) => call<PostReactions>({ method: "DELETE", path: `/posts/${postId}/reaction`, query: { emoji } }),
    postReactors: (postId: number) => call<Reactor[]>({ method: "GET", path: `/posts/${postId}/reactions`, query: { limit: 100 } }),

    /** Both answer the complete poll, `myVotes` included. */
    vote: (postId: number, pollId: number, optionDigests: string[]) =>
      call<Poll>({ method: "PUT", path: `/posts/${postId}/polls/${pollId}/vote`, body: { optionDigests } }),
    unvote: (postId: number, pollId: number) => call<Poll>({ method: "DELETE", path: `/posts/${postId}/polls/${pollId}/vote` }),
    /**
     * A button on a connected app's card (OSO-1192): Theta asks the app and
     * answers with its new card and message. A refusal is an ApiError whose
     * problem carries the app's sentence (`appRefused`, or 502 `appUnavailable`).
     */
    pressCardAction: (postId: number, actionId: string) =>
      call<S["CardActionResult"]>({ method: "POST", path: `/posts/${postId}/card/actions/${seg(actionId)}` }),

    /** The rule cited travels in the QUERY: a DELETE body is what intermediaries drop. */
    deletePost: (postId: number, ruleId: number | null) =>
      call<null>({ method: "DELETE", path: `/posts/${postId}`, query: { ruleId } }),
    hidePost: (postId: number, ruleId: number | null) =>
      call<Post>({ method: "POST", path: `/posts/${postId}/hide`, body: { reason: null, ruleId } }),
    unhidePost: (postId: number) => call<Post>({ method: "POST", path: `/posts/${postId}/unhide`, body: { reason: null } }),
    /** OSO-876: a group admin pins a post to the top of the group's listing, or takes it down. */
    pinPost: (postId: number) => call<Post>({ method: "POST", path: `/posts/${postId}/pin` }),
    unpinPost: (postId: number) => call<Post>({ method: "POST", path: `/posts/${postId}/unpin` }),
    /** OSO-1640: the reader's own notifications about the post and its comments, as `/events/{id}/mute`. */
    mutePost: (postId: number, muted: boolean) => call<null>({ method: muted ? "PUT" : "DELETE", path: `/posts/${postId}/mute` }),
    /** Gemte: the reader's own saved posts and comments (OSO-2354), private. 204 either way, idempotent. */
    setBookmarked: (id: number, on: boolean) => call<null>({ method: on ? "PUT" : "DELETE", path: `/posts/${id}/bookmark` }),
    /**
     * Gemte (OSO-2354): saved posts and comments in one list, newest saved first. `q` keeps the
     * rows whose text or author's name holds it; a cursor is only good for the `q` it came with.
     */
    saved: (q: Omit<Paged, "ifChanged"> & { q?: string } = {}) => call<S["SavedItem"][]>({ method: "GET", path: "/me/saved", query: q }),
    /** OSO-1634: "Del i gruppechatten", on `can.shareInChat`. Answers the post, the row gone from its menu. */
    sharePostInChat: (postId: number) => call<Post>({ method: "POST", path: `/posts/${postId}/share-in-chat` }),
    /** OSO-931: the author makes a post in a private or Skjult group readable by anyone with the link, or not. */
    setPostPublic: (postId: number, makePublic: boolean) =>
      call<Post>({ method: "POST", path: `/posts/${postId}/${makePublic ? "make-public" : "make-private"}` }),
    flagPost: (postId: number, reason: string | null, ruleId: number | null) =>
      call<unknown>({ method: "POST", path: `/posts/${postId}/flags`, body: { reason, ruleId } }),
    /** OSO-1594: to Theta's staff as illegal content, never to the group's admins. `other` needs a text. */
    reportIllegalContent: (postId: number, body: { category: S["IllegalContentCategory"]; text: string | null }) =>
      call<S["ContentReportReceipt"]>({ method: "POST", path: `/posts/${postId}/reports`, body }),
    groupRules: (ref: string | number) => call<GroupRule[]>({ method: "GET", path: `/groups/${seg(ref)}/rules`, query: { limit: 50 } }),

    /**
     * A comment on the post, or a reply to a comment: THE PARENT IS THE URL
     * (C4). The key is the box's own, so "prøv igen" replays rather than repeats.
     */
    createComment: (parentId: number, body: S["CreateCommentInput"], idempotencyKey: string) =>
      call<Comment>({ method: "POST", path: `/posts/${parentId}/comments`, body, idempotencyKey }),
    /**
     * A new post in a group (the composer). The key is the composer's own, one
     * per compose session: a retry after a lost answer is replayed, not posted twice.
     */
    createPost: (ref: string | number, body: S["CreatePostInput"], idempotencyKey: string) =>
      call<S["PostCard"]>({ method: "POST", path: `/groups/${seg(ref)}/posts`, body, idempotencyKey }),
    /** A post or a comment; answers the post document (`bodyMarkdown` included). */
    updatePost: (id: number, body: S["UpdatePostInput"]) => call<Post>({ method: "PATCH", path: `/posts/${id}`, body }),
    /**
     * The @-mention autocomplete as the web asks it (OSO-2363, `useUserSearch`):
     * the group's people matching `q`, each typed word the start of a word of
     * the name, your contacts first. At most 20, `hasMore` past that.
     */
    groupPeople: (groupId: number, q: string) =>
      call<S["UserSearchResult"][]>({ method: "GET", path: "/users", query: { inGroup: String(groupId), q, limit: 20 } }),
    /** The group's first active members, for an `@` with nothing typed after it yet. */
    groupMembers: (ref: string | number, q: string) =>
      call<S["Membership"][]>({ method: "GET", path: `/groups/${seg(ref)}/members`, query: { q: q || undefined, limit: 6 } }),

    /** A 404 means "nothing the reader may see there" — the caller draws no card. */
    linkPreview: (url: string) => call<LinkPreview | null>({ method: "GET", path: "/link-previews", query: { url } }),
    /** The YouTube facade's title and channel (OSO-899), through us; null when there is none. */
    youtubeVideo: (videoId: string) => call<S["YouTubeVideo"] | null>({ method: "GET", path: `/link-previews/youtube/${seg(videoId)}` }),

    /** `seenAt` is a SERVER timestamp echoed back (the newest content the card showed), never the phone's clock. */
    markPostsRead: (marks: { id: number; seenAt: string }[]) =>
      call<unknown>({ method: "POST", path: "/posts/read", body: { marks } }),
  };
}
