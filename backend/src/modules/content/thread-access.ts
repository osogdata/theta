import type { DataContext } from "../../data/context.ts";
import { contentRepo } from "../../data/index.ts";
import { Problem } from "../../http/problems.ts";
import { heldPostReadable, type PostViewer } from "./capabilities.ts";

/**
 * MAY THIS VIEWER READ THIS ROW *AND* THE THREAD IT HANGS FROM?
 *
 * `heldPostReadable` answers the first half: a row whose `hidden_at` is set is
 * a 404 for everybody but its author and a moderator (D7), byte-identical to a
 * post that never existed.
 *
 * THE SECOND HALF IS THE ONE THAT KEEPS BEING FORGOTTEN, and it is not
 * redundant: a VISIBLE comment under a HELD root is readable through nothing
 * else on the surface — `GET /posts/{root}/comments` 404s the whole thread —
 * while its id sits in the same global sequence as every other post. Whichever
 * route admits it becomes the one door that hands its body back, and the
 * 2xx-vs-404 split enumerates which ids are comments inside withdrawn threads.
 *
 * `routes/v1/moderation.ts` spelled this rule out in full for the flag write
 * ("A COMMENT IS ONLY AS READABLE AS ITS THREAD") and it was the only place
 * that had it — as a pair of hand-written `hiddenAt && !isAuthor &&
 * !canModerate` conditions. Then `GET /posts/{id}` learned to serve comments
 * (§2.6 #49/#50, `CommentCapabilities.edit`), which is the change that makes a
 * comment addressable at all, and the read half of the same door opened with
 * it. So the rule gets one spelling and every route that resolves a post by a
 * URL-supplied id goes through it.
 *
 * WHOSE AUTHORSHIP COUNTS ONE LEVEL UP: the ROOT's. It is the person whose
 * withdrawn thread this is, not the author of the comment inside it — a member
 * who commented in somebody else's held thread does not get to keep reading it
 * through their own reply. Copied verbatim from the flag write, which is where
 * it was decided.
 *
 * IT IS CALLED BEFORE THE FIRST WRITE, NEVER AFTER. §0.2: the caller's
 * capability is decided before the target's state, and a refusal discovered by
 * a re-read is work that ran and was rolled back — the exact defect that made
 * `PATCH /posts/{id}` answer 404 for every comment id after editing it.
 */
export async function requireReadableThread(
  ctx: DataContext,
  subject: {
    id: number;
    parentId: number | null;
    rootId: number;
    hiddenAt: Date | null;
    staffHiddenAt: Date | null;
    authorId: number | null;
  },
  viewer: PostViewer,
): Promise<void> {
  if (!heldPostReadable(subject, viewer)) throw new Problem("notFound");
  if (subject.parentId == null) return;

  /**
   * ONE EXTRA READ, AND ONLY FOR A COMMENT. A root post is its own thread, so
   * the common path costs nothing. `findPostForWrite` and not a narrower
   * lookup because it is the reader that carries `postReadable` — the group
   * half AND the container half — so a root the viewer may not see at all is
   * already `null` here rather than a row with a `hidden_at` to inspect.
   */
  const root = await contentRepo.findPostForWrite(ctx, subject.rootId);
  if (!root || root.deletedAt) throw new Problem("notFound");
  if (!heldPostReadable(root, viewer)) throw new Problem("notFound");
}
