import { sql, type SQL } from "drizzle-orm";
import { posts } from "./schema/index.ts";

/**
 * OSO-1643: `PostCard.discussionEvent` for the row `posts` names: the event
 * whose discussion it is in, and whether that event is groupless. Groupless
 * is read off the post's own group (the host group takes a groupless event's
 * posts and nothing else, `posts_enforce_container`), so the answer needs no
 * read of an event the viewer might not be served. `null` on a group post.
 */
export function discussionEventSql(): SQL<{ id: number; groupless: boolean } | null> {
  return sql<{ id: number; groupless: boolean } | null>`(CASE WHEN ${posts.containerType} = 'event'
    THEN jsonb_build_object('id', ${posts.containerId}::text,
                            'groupless', ${posts.groupId} IS NOT DISTINCT FROM (SELECT app_event_host_group_id()))
  END)`.mapWith((v: unknown) => {
    if (v == null) return null;
    const o = (typeof v === "string" ? JSON.parse(v) : v) as { id: string; groupless: boolean };
    return { id: Number(o.id), groupless: o.groupless === true };
  });
}
