import type { components } from "@theta/api-client";

/**
 * The event a discussion post is in, as the server says it on the post
 * (`discussionEvent`, OSO-1643). A GROUPLESS event's discussion is filed under
 * a hidden host group that answers 404 to everybody, so nothing keyed by the
 * post's group may be asked for or opened; the event stands in for it (its
 * people for @, its scope for files). A group event's posts carry the field
 * with `groupless: false`, and a server from before it has no groupless
 * events, so only `groupless: true` counts.
 */
type DiscussionEvent = components["schemas"]["DiscussionEvent"];

/** The groupless event a post is in, or `null` for any other post. */
export function grouplessEventOf(post: { discussionEvent?: DiscussionEvent } | undefined): number | null {
  const d = post?.discussionEvent;
  return d?.groupless === true ? d.id : null;
}
