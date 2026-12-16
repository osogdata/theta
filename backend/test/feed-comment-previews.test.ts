import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withData } from "../src/data/context.ts";
import { contentRepo } from "../src/data/index.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
} from "./factories.ts";

/**
 * `commentPreviewsFor` — the selection rule, against the real database.
 *
 * THE RULE (OSO-646 — reprioritized from "newest, ancestor-closed" to "what
 * the client renders by default, ancestor-closed"), in order:
 *
 *   1. the oldest `DEFAULT_TOP_LEVEL_PREVIEW` (3) top-level comments, always
 *      (all of them under 6), plus the replies of a chosen comment with 1–2
 *   2. every comment/reply unread by the viewer, a reply also bringing its
 *      own `REPLY_CONTEXT_BEFORE` (3) preceding siblings
 *   3. ancestors of anything above, all the way up a chain, not one level
 *   4. whatever budget is left, filled with the newest remaining
 *
 * A pick that would not fit is SKIPPED, not stopped on — a cheaper pick
 * later in the same tier may still fit.
 *
 * STRUCTURAL INVARIANTS THAT DO NOT DEPEND ON THE PRIORITY ORDER (still
 * covered below): a deleted comment is never picked on its own, but comes
 * along as a tombstone above a reply the card shows (OSO-1048); a HIDDEN
 * comment is shown, spends a slot and drags its ancestors in, but only for the
 * two principals `heldPostVisible` admits — its author and a moderator of
 * the group (OSO-582) — and for anyone else it takes its replies with it, as
 * on the post page (OSO-1048).
 */

let author: { id: number };
let group: { id: number };
let viewer: { id: number; isStaff: boolean };
/** A plain active member who wrote none of it — the third principal (OSO-582). */
let stranger: { id: number; isStaff: boolean };

/** Comment ids in the preview, in the order the API would render them. */
async function preview(
  rootId: number,
  limit: number,
  as: { id: number; isStaff: boolean } = viewer,
  lastSeenByRoot?: ReadonlyMap<number, Date | null>,
): Promise<number[]> {
  const { previews } = await withData(as, (ctx) =>
    contentRepo.commentPreviewsFor(ctx, [rootId], limit, lastSeenByRoot),
  );
  return (previews.get(rootId) ?? []).map((c) => c.id);
}

/** `created_at` is what "oldest"/"newest" mean; the factory does not take one. */
async function at(postId: number, iso: string): Promise<void> {
  await admin`UPDATE posts SET created_at = ${iso}::timestamptz WHERE id = ${postId}`;
}

beforeAll(async () => {
  const user = await createUser({});
  author = { id: user.id };
  viewer = { id: user.id, isStaff: false };
  group = await createGroup({ privacyLevel: "public_group" });
  await createMembership(user.id, group.id, { status: "active", role: "member" });

  const other = await createUser({});
  stranger = { id: other.id, isStaff: false };
  await createMembership(other.id, group.id, { status: "active", role: "member" });
});

afterAll(async () => {
  await closeFactories();
});

async function comment(
  rootId: number,
  body: string,
  iso: string,
  parentId?: number,
): Promise<number> {
  const id = await createPost({
    groupId: group.id,
    authorId: author.id,
    bodyRaw: body,
    parentId: parentId ?? rootId,
  });
  await at(id, iso);
  return id;
}

describe("commentPreviewsFor", () => {
  /**
   * OSO-1676: the walk reads the thread's shape only and a second query
   * hydrates the rows the card keeps. Every kept row must come back whole —
   * the selection tests below compare ids and would pass on empty bodies.
   */
  it("hydrates every kept row's body, author and edit stamp", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const ids: number[] = [];
    for (let i = 1; i <= 12; i++) {
      ids.push(await comment(post, `hydrated ${i}`, `2026-03-${String(i).padStart(2, "0")}T10:00:00Z`));
    }
    const reply = await comment(post, "hydrated reply", "2026-03-20T10:00:00Z", ids[11]);
    await admin`UPDATE posts SET edited_at = '2026-03-21T10:00:00Z', dismissed_link_preview_url = 'https://example.test/x'
                WHERE id = ${reply}`;
    const [{ name } = { name: null }] = await admin<{ name: string | null }[]>`
      SELECT name FROM users WHERE id = ${author.id}`;

    const { previews } = await withData(viewer, (ctx) =>
      contentRepo.commentPreviewsFor(ctx, [post], 10),
    );
    const rows = previews.get(post) ?? [];
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      const n = row.id === reply ? "reply" : String(ids.indexOf(row.id) + 1);
      expect(row.bodyHtml).toBe(`<p>hydrated ${n}</p>`);
      expect(row.authorName).toBe(name);
      expect(row.authorIsBot).toBe(false);
    }
    const r = rows.find((c) => c.id === reply)!;
    expect(r.editedAt?.toISOString()).toBe("2026-03-21T10:00:00.000Z");
    expect(r.dismissedLinkPreviewUrl).toBe("https://example.test/x");
    expect(r.parentId).toBe(ids[11]);
  });

  it("returns every comment when the thread is under the limit, oldest first", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const c1 = await comment(post, "one", "2026-01-01T10:00:00Z");
    const c2 = await comment(post, "two", "2026-01-02T10:00:00Z");

    // Rendered chronologically regardless of selection priority — there's
    // nothing to prioritize when everything fits.
    expect(await preview(post, 10)).toEqual([c1, c2]);
  });

  it("keeps the oldest 3 unconditionally, then fills the rest with the newest (OSO-646)", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const ids: number[] = [];
    for (let i = 1; i <= 14; i++) {
      ids.push(await comment(post, `c${i}`, `2026-02-${String(i).padStart(2, "0")}T10:00:00Z`));
    }

    // Budget 10: the 3 oldest (the client's own default) always ride along,
    // then the remaining 7 slots go to the newest — the 4 comments in
    // between (c4-c7) are the ones a gap button would reveal.
    const got = await preview(post, 10);
    expect(got).toEqual([...ids.slice(0, 3), ...ids.slice(7)]);
  });

  it("seats all top-level comments when there are fewer than 6 — the client shows rather than folds 1–2", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const c: number[] = [];
    for (let i = 1; i <= 5; i++) c.push(await comment(post, `c${i}`, `2026-07-0${i}T10:00:00Z`));
    // 3 replies on c5, newest of all: a folded set, so not part of the default.
    for (let i = 1; i <= 3; i++) await comment(post, `r${i}`, `2026-07-1${i}T10:00:00Z`, c[4]);

    expect(await preview(post, 5)).toEqual(c);
  });

  it("brings the 1–2 replies of a chosen comment along, ahead of the newest-fill", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const c: number[] = [];
    for (let i = 1; i <= 7; i++) c.push(await comment(post, `c${i}`, `2026-08-0${i}T10:00:00Z`));
    const r1 = await comment(post, "r1", "2026-08-20T10:00:00Z", c[0]);
    const r2 = await comment(post, "r2", "2026-08-21T10:00:00Z", c[0]);

    expect(await preview(post, 5)).toEqual([c[0], c[1], c[2], r1, r2]);
  });

  it("no longer needs unread to pull in an ancestor — the default-3 rule does it for a top-level comment", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const d1 = await comment(post, "depth 1", "2026-04-01T10:00:00Z");
    const d2 = await comment(post, "depth 2", "2026-04-02T10:00:00Z", d1);
    const d3 = await comment(post, "depth 3", "2026-04-03T10:00:00Z", d2);

    // d1 is the only (and therefore one of the oldest 3) top-level comment,
    // so priority 1 seats it; the remaining budget then goes to the newest
    // remaining rows (priority 4) — d3, which drags d2 with it as its
    // ancestor. Selecting d3 must bring BOTH d2 and d1: an implementation
    // that unrolls two levels returns [d2, d3] and orphans the top reply.
    expect(await preview(post, 3)).toEqual([d1, d2, d3]);
  });

  it("pulls an unread reply's whole ancestor chain in, even past the default-3 top-level comments", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const c1 = await comment(post, "c1", "2026-03-01T10:00:00Z");
    const c2 = await comment(post, "c2", "2026-03-02T10:00:00Z");
    const c3 = await comment(post, "c3", "2026-03-03T10:00:00Z");
    await comment(post, "c4", "2026-03-04T10:00:00Z");
    await comment(post, "c4b", "2026-03-04T11:00:00Z");
    const c5 = await comment(post, "c5", "2026-03-05T10:00:00Z");
    // A reply to the NEWEST top-level comment (not one of the default-3),
    // written after the viewer's mark.
    const r1 = await comment(post, "r1", "2026-03-06T10:00:00Z", c5);
    const lastSeen = new Map([[post, new Date("2026-03-05T12:00:00Z")]]);

    // Budget 5: c1-c3 (default-3; 6 top-level, so not all) cost 3; r1 costs
    // 2 more (itself + its parent c5, which is NOT one of the default-3) —
    // exactly 5. c4 and c4b, neither in the default-3 nor unread, do not fit
    // and are left for a gap button.
    expect(await preview(post, 5, viewer, lastSeen)).toEqual([c1, c2, c3, c5, r1]);
  });

  it("brings an unread reply's up to 3 preceding siblings as context", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const parent = await comment(post, "parent", "2026-03-10T10:00:00Z");
    await comment(post, "s1", "2026-03-10T11:00:00Z", parent);
    const s2 = await comment(post, "s2", "2026-03-10T12:00:00Z", parent);
    const s3 = await comment(post, "s3", "2026-03-10T13:00:00Z", parent);
    const s4 = await comment(post, "s4", "2026-03-10T14:00:00Z", parent);
    // Unread reply #5 in the chain — its 3 immediately preceding siblings
    // (s2, s3, s4) come with it; s1 does not (it is the 4th-back).
    const s5 = await comment(post, "s5", "2026-03-10T15:00:00Z", parent);
    const lastSeen = new Map([[post, new Date("2026-03-10T14:30:00Z")]]);

    // Budget exactly 5 — parent(1) + s5(1) + its 3-before context(3) — so
    // there is no room for priority 4 to also sweep in s1 as "leftover
    // newest" and mask the 3-not-4 behavior this test is actually about.
    expect(await preview(post, 5, viewer, lastSeen)).toEqual([parent, s2, s3, s4, s5]);
  });

  it("does not double-count a preceding sibling that's already an unread row itself", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const parent = await comment(post, "parent", "2026-03-20T10:00:00Z");
    const s1 = await comment(post, "s1", "2026-03-20T11:00:00Z", parent);
    const s2 = await comment(post, "s2", "2026-03-20T12:00:00Z", parent);
    const lastSeen = new Map([[post, new Date("2026-03-20T10:30:00Z")]]);

    // Both s1 and s2 are unread on their own; s2's "3 before" context is
    // just s1, already counted. No duplicates, no wasted budget.
    expect(await preview(post, 10, viewer, lastSeen)).toEqual([parent, s1, s2]);
  });

  it("skips a pick that would not fit rather than stopping, so a cheaper later pick still lands", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const c1 = await comment(post, "c1", "2026-03-25T10:00:00Z");
    const c2 = await comment(post, "c2", "2026-03-25T11:00:00Z");
    const c3 = await comment(post, "c3", "2026-03-25T12:00:00Z");
    // Read, and past the default-3 (6 top-level in all, so not every one).
    await comment(post, "c4", "2026-03-25T12:10:00Z");
    // An unread reply, expensive (parent not in the default-3, costs 2)...
    const parent = await comment(post, "parent", "2026-03-25T13:00:00Z");
    await comment(post, "expensive", "2026-03-25T14:00:00Z", parent);
    // ...followed by a cheap unread top-level comment.
    const cheap = await comment(post, "cheap", "2026-03-25T15:00:00Z");
    const lastSeen = new Map([[post, new Date("2026-03-25T12:30:00Z")]]);

    // Budget 4: c1-c3 cost 3, leaving 1. `expensiveReply` needs 2 (itself +
    // `parent`) and does not fit — skipped, not a stop. `cheap` needs only
    // 1 and does, landing even though it's unread-priority order put it
    // after the one that failed.
    expect(await preview(post, 4, viewer, lastSeen)).toEqual([c1, c2, c3, cheap]);
  });

  it("returns nothing at limit 1 when the thread has no top-level comment yet", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    expect(await preview(post, 1)).toEqual([]);
  });

  it("shows a top-level comment with none of its replies at a tight limit — the ordinary default now, not a bug", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const parent = await comment(post, "parent", "2026-06-01T10:00:00Z");
    await comment(post, "reply", "2026-06-02T10:00:00Z", parent);

    // Replies collapse by default under OSO-646 — a top-level comment
    // showing with 0 of its replies is the normal starting state, so this
    // is no longer the "empty preview" case it used to be.
    expect(await preview(post, 1)).toEqual([parent]);
  });

  it("ignores a hidden comment for a reader who is neither its author nor a moderator", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const kept = await comment(post, "kept", "2026-07-01T10:00:00Z");
    const hidden = await comment(post, "hidden", "2026-07-02T10:00:00Z");
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${hidden}`;
    const alsoKept = await comment(post, "also kept", "2026-07-03T10:00:00Z");

    // Budget 2 and three comments: without the exclusion the hidden one
    // would eat a slot and push `kept` out of the default-3.
    expect(await preview(post, 2, stranger)).toEqual([kept, alsoKept]);
  });

  it("shows a hidden comment to its AUTHOR, spending a slot, flagged isHidden (OSO-582)", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const older = await comment(post, "older", "2026-07-11T10:00:00Z");
    const hidden = await comment(post, "hidden", "2026-07-12T10:00:00Z");
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${hidden}`;
    const newest = await comment(post, "newest", "2026-07-13T10:00:00Z");

    // Budget 2: the held row is on the page for its author, spending a
    // slot — the default-3 rule (oldest first) is what pushes `newest` out
    // this time, not recency.
    expect(await preview(post, 2)).toEqual([older, hidden]);
    expect(await preview(post, 3)).toEqual([older, hidden, newest]);

    // …and it says so, because the card has to draw it dimmed and marked.
    const { previews } = await withData(viewer, (ctx) =>
      contentRepo.commentPreviewsFor(ctx, [post], 3),
    );
    const rows = previews.get(post) ?? [];
    expect(rows.map((c) => [c.id, c.isHidden])).toEqual([
      [older, false],
      [hidden, true],
      [newest, false],
    ]);
  });

  /**
   * OSO-1048. A reply whose parent was deleted keeps its place — the walk goes
   * THROUGH a deleted row — and the parent comes along as a tombstone, as on
   * the post page, so the card does not draw the reply as a new conversation.
   */
  it("keeps a reply whose parent was deleted, under its parent's tombstone", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const parent = await comment(post, "parent", "2026-08-01T10:00:00Z");
    const reply = await comment(post, "reply", "2026-08-02T10:00:00Z", parent);
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${parent}`;

    const { previews, topLevelCounts } = await withData(viewer, (ctx) =>
      contentRepo.commentPreviewsFor(ctx, [post], 10),
    );
    const rows = previews.get(post) ?? [];
    expect(rows.map((c) => [c.id, c.parentId, c.isDeleted])).toEqual([
      [parent, null, true],
      [reply, parent, false],
    ]);
    // The post page draws the tombstone as a comment too.
    expect(topLevelCounts.get(post)).toBe(1);
  });

  it("nests an orphan under every deleted ancestor between it and a visible one", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const grandparent = await comment(post, "gp", "2026-08-10T10:00:00Z");
    const middle = await comment(post, "mid", "2026-08-11T10:00:00Z", grandparent);
    const leaf = await comment(post, "leaf", "2026-08-12T10:00:00Z", middle);
    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${middle}`;

    const { previews } = await withData(viewer, (ctx) =>
      contentRepo.commentPreviewsFor(ctx, [post], 10),
    );
    const rows = previews.get(post) ?? [];
    expect(rows.map((c) => [c.id, c.parentId, c.isDeleted])).toEqual([
      [grandparent, null, false],
      [middle, grandparent, true],
      [leaf, middle, false],
    ]);
  });

  it("carries no tombstone that is not above a reply it shows", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const c1 = await comment(post, "c1", "2026-08-20T10:00:00Z");
    const c2 = await comment(post, "c2", "2026-08-21T10:00:00Z");
    const c3 = await comment(post, "c3", "2026-08-22T10:00:00Z");
    // A deleted leaf, and a deleted comment whose reply the budget leaves out.
    const leaf = await comment(post, "leaf", "2026-08-23T10:00:00Z");
    const gone = await comment(post, "gone", "2026-08-24T10:00:00Z");
    await comment(post, "left out", "2026-08-25T10:00:00Z", gone);
    await admin`UPDATE posts SET deleted_at = now() WHERE id IN (${leaf}, ${gone})`;

    const { previews, topLevelCounts } = await withData(viewer, (ctx) =>
      contentRepo.commentPreviewsFor(ctx, [post], 3),
    );
    expect((previews.get(post) ?? []).map((c) => c.id)).toEqual([c1, c2, c3]);
    // An unshipped tombstone is not counted: the card could not reach it, and
    // a count above what it can reach leaves its gap button unknowable.
    expect(topLevelCounts.get(post)).toBe(3);
  });

  /**
   * OSO-1048, as on the post page (`threadPage`): a hidden comment takes its
   * replies with it for a reader who may not see it — shown without it, they
   * would quote what was withheld. A moderator sees both.
   */
  it("prunes the replies under a hidden comment for a reader who may not see it", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const kept = await comment(post, "kept", "2026-08-30T10:00:00Z");
    const hidden = await comment(post, "hidden", "2026-08-31T10:00:00Z");
    const reply = await comment(post, "reply", "2026-09-01T09:00:00Z", hidden);
    await admin`UPDATE posts SET hidden_at = now() WHERE id = ${hidden}`;

    const mod = await createUser({});
    await createMembership(mod.id, group.id, { status: "active", role: "moderator" });

    expect(await preview(post, 10, stranger)).toEqual([kept]);
    expect(await preview(post, 10, { id: mod.id, isStaff: false })).toEqual([kept, hidden, reply]);
  });

  it("batches several posts in one call without mixing their threads", async () => {
    const a = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "a" });
    const b = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "b" });
    const a1 = await comment(a, "a1", "2026-09-01T10:00:00Z");
    const b1 = await comment(b, "b1", "2026-09-02T10:00:00Z");
    const b2 = await comment(b, "b2", "2026-09-03T10:00:00Z", b1);

    const { previews } = await withData(viewer, (ctx) =>
      contentRepo.commentPreviewsFor(ctx, [a, b], 10),
    );
    expect((previews.get(a) ?? []).map((c) => c.id)).toEqual([a1]);
    expect((previews.get(b) ?? []).map((c) => c.id)).toEqual([b1, b2]);
  });

  it("reports a reply's parent and a top-level comment's absence of one", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
    const top = await comment(post, "top", "2026-10-01T10:00:00Z");
    const reply = await comment(post, "reply", "2026-10-02T10:00:00Z", top);

    const { previews } = await withData(viewer, (ctx) =>
      contentRepo.commentPreviewsFor(ctx, [post], 10),
    );
    const rows = previews.get(post) ?? [];
    // `parentId` is null for a top-level comment even though the row's real
    // parent is the post: the client should never need the post's id to know
    // whether something is a reply.
    expect(rows.find((c) => c.id === top)?.parentId).toBeNull();
    expect(rows.find((c) => c.id === reply)?.parentId).toBe(top);
  });

  it("is empty for a post with no comments", async () => {
    const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "quiet" });
    expect(await preview(post, 10)).toEqual([]);
  });

  /**
   * ==========================================================================
   * `topLevelCounts` — the honest number behind a trailing gap button
   * ==========================================================================
   */
  describe("topLevelCounts", () => {
    it("counts every top-level comment, not the ≤limit selection and not replyCount's nested total", async () => {
      const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
      const c1 = await comment(post, "c1", "2026-11-01T10:00:00Z");
      await comment(post, "c2", "2026-11-02T10:00:00Z");
      await comment(post, "c3", "2026-11-03T10:00:00Z");
      await comment(post, "c4", "2026-11-04T10:00:00Z");
      // A reply — counts toward replyCount, not toward topLevelCounts.
      await comment(post, "r1", "2026-11-05T10:00:00Z", c1);

      const { topLevelCounts } = await withData(viewer, (ctx) =>
        contentRepo.commentPreviewsFor(ctx, [post], 2),
      );
      expect(topLevelCounts.get(post)).toBe(4);
    });

    it("does not count a comment hidden from this viewer", async () => {
      const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
      await comment(post, "kept", "2026-11-11T10:00:00Z");
      const hidden = await comment(post, "hidden", "2026-11-12T10:00:00Z");
      await admin`UPDATE posts SET hidden_at = now() WHERE id = ${hidden}`;

      const { topLevelCounts } = await withData(stranger, (ctx) =>
        contentRepo.commentPreviewsFor(ctx, [post], 10),
      );
      expect(topLevelCounts.get(post)).toBe(1);
    });

    it("is absent (not zero) for a post with no comments, same contract as unreadCounts", async () => {
      const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "quiet" });
      const { topLevelCounts } = await withData(viewer, (ctx) =>
        contentRepo.commentPreviewsFor(ctx, [post], 10),
      );
      expect(topLevelCounts.has(post)).toBe(false);
    });
  });

  /**
   * The stored `posts.reply_count` column reads 0 on every comment, so a
   * card said "no replies" until a thread fetch corrected it.
   */
  describe("replyCount", () => {
    it("counts every visible descendant from the walk, even ones outside the selection", async () => {
      const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
      const parent = await comment(post, "parent", "2026-12-01T10:00:00Z");
      const r1 = await comment(post, "r1", "2026-12-01T11:00:00Z", parent);
      await comment(post, "r2", "2026-12-01T12:00:00Z", parent);
      await comment(post, "r1a", "2026-12-01T13:00:00Z", r1);
      const gone = await comment(post, "gone", "2026-12-01T14:00:00Z", parent);
      await admin`UPDATE posts SET deleted_at = now() WHERE id = ${gone}`;

      // Limit 1: only `parent` is selected, and its count still covers all
      // three live replies below it, nested one included.
      const { previews } = await withData(viewer, (ctx) =>
        contentRepo.commentPreviewsFor(ctx, [post], 1),
      );
      expect(previews.get(post)?.map((c) => [c.id, c.replyCount])).toEqual([[parent, 3]]);
    });
  });

  /**
   * `unreadFirst` — the home feed, whose highlighted cards show their unread
   * comments INSTEAD of the oldest 3.
   */
  describe("unreadFirst", () => {
    async function fivePostsWithNewestUnread() {
      const post = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "p" });
      const ids: number[] = [];
      for (let i = 1; i <= 5; i++) {
        ids.push(await comment(post, `c${i}`, `2026-12-1${i}T10:00:00Z`));
      }
      // Unread reads `publishedAt ?? createdAt`; the factory stamps
      // `published_at` at insert, so back-date it with `created_at`.
      await admin`UPDATE posts SET published_at = created_at WHERE parent_id = ${post}`;
      return { post, ids };
    }

    it("seats unread rows before the oldest 3, which take what budget is left", async () => {
      const { post, ids } = await fivePostsWithNewestUnread();
      const lastSeen = new Map([[post, new Date("2026-12-14T12:00:00Z")]]);

      const pick = (unreadFirst: boolean) =>
        withData(stranger, (ctx) =>
          contentRepo.commentPreviewsFor(ctx, [post], 3, lastSeen, { unreadFirst }),
        ).then(({ previews }) => previews.get(post)!.map((c) => c.id));

      expect(await pick(false)).toEqual(ids.slice(0, 3));
      expect(await pick(true)).toEqual([ids[0], ids[1], ids[4]]);
    });

    it("takes the NEWEST unread rows when the budget cannot hold them all (OSO-1411)", async () => {
      const { post, ids } = await fivePostsWithNewestUnread();
      // c3, c4 and c5 are unread; room for two.
      const lastSeen = new Map([[post, new Date("2026-12-12T12:00:00Z")]]);

      const { previews, unreadCounts } = await withData(stranger, (ctx) =>
        contentRepo.commentPreviewsFor(ctx, [post], 2, lastSeen, { unreadFirst: true }),
      );
      expect(previews.get(post)!.map((c) => c.id)).toEqual([ids[3], ids[4]]);
      // The count still says three, so the card knows to fetch the third.
      expect(unreadCounts.get(post)).toBe(3);
    });

    it("changes nothing for a card with nothing unread", async () => {
      const { post, ids } = await fivePostsWithNewestUnread();

      const { previews } = await withData(stranger, (ctx) =>
        contentRepo.commentPreviewsFor(ctx, [post], 3, new Map([[post, null]]), {
          unreadFirst: true,
        }),
      );
      expect(previews.get(post)!.map((c) => c.id)).toEqual(ids.slice(0, 3));
    });
  });
});
