import { useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { isThetaError, type Attachment } from "@theta/api-client";
import { deletePost, getPost, hidePost, unhidePost } from "@/lib/api/posts";
import type { GroupRule } from "@/lib/api/groupRules";
import { invalidateGroupRules, useGroupRules } from "@/lib/hooks/useGroupRules";
import { errorText } from "@/lib/errors";
import { useT } from "@/lib/i18n/client";
import { useHiddenGroup } from "./useGrouplessEvent";
import m from "@/lib/i18n/messages/lib";

interface UseContentModerationOptions {
  /** The post id being moderated — a post's own id, or a comment's (a comment
   *  IS a post row, and both are addressed at `/posts/{id}`). */
  postId: number | null | undefined;
  /** Whose rules the removal dialog offers to cite. */
  groupId?: number;
  /** What is being moderated — the subject of the error messages. */
  kind: "post" | "comment";
  /** Invalidated after a successful delete, hide or unhide. */
  invalidateOnRemove: QueryKey[];
  onDeleted: () => void;
  onHidden: () => void;
  /**
   * Optional, unlike `onHidden`: a card that hides itself on hide has nothing
   * to do on unhide beyond the invalidation, which refetches it with
   * `isHidden: false` and a `can` block that offers Skjul again.
   */
  onUnhidden?: () => void;
}

/**
 * Delete/hide/unhide/start-edit for a post or comment — the same actions
 * (and the same routes) either content type moderates itself with,
 * previously hand-duplicated with only the id source and Danish wording
 * differing between them.
 */
export function useContentModeration({
  postId,
  groupId: groupIdProp,
  kind,
  invalidateOnRemove,
  onDeleted,
  onHidden,
  onUnhidden,
}: UseContentModerationOptions) {
  const queryClient = useQueryClient();
  // A groupless event's discussion (OSO-1643): its organizers moderate, and its host group has no rules.
  // Nor has the blog's (OSO-2326), whose posts site staff moderate.
  const groupId = useHiddenGroup() ? undefined : groupIdProp;
  const t = useT(m);

  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [editAttachments, setEditAttachments] = useState<Attachment[]>([]);
  /**
   * The SAME document's cooked body, so the composer can name the `@[id]`
   * tokens in `editText` and draw them as chips (OSO-702). Read off the one
   * `getPost` below, which is what keeps the composer's chips and the page's
   * links the same set.
   */
  const [editBodyHtml, setEditBodyHtml] = useState<string | null>(null);
  const [editLoading, setEditLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /**
   * The removal awaiting confirmation (OSO-663). Delete used to go through
   * `window.confirm` and hide asked nothing at all; both now open
   * `RemoveContentDialog`, which is also where a moderator cites the rule.
   */
  const [removal, setRemoval] = useState<"delete" | "hide" | null>(null);
  const [removalRuleId, setRemovalRuleId] = useState<GroupRule["id"] | null>(null);
  const [removalPending, setRemovalPending] = useState(false);

  /**
   * The group's rules, for the removal dialog's picker (OSO-663) — fetched
   * only once it is actually open, so a feed of fifty cards costs nothing.
   * `groupId` finally earns its keep here (see its comment above). Reporting
   * is `ContentReport`'s, with its own (OSO-1532).
   */
  const rulesQuery = useGroupRules(groupId, {
    enabled: removal !== null && groupId !== undefined,
  });
  const removalRules = rulesQuery.data ?? [];
  /**
   * The first open of the dialog pays for the fetch, so `[]` and "this group
   * wrote no rules" are the same value for a moment — and `FlagRuleSelect`
   * renders NOTHING for an empty list. Without this a moderator who confirms
   * promptly never saw that a citation was on offer. A disabled query reports
   * `isLoading: false`, so this is false until something actually opens.
   */
  const rulesLoading = rulesQuery.isLoading;

  const invalidate = () => {
    for (const queryKey of invalidateOnRemove) {
      queryClient.invalidateQueries({ queryKey });
    }
    // The moderation page's lists, the Skjult tab among them: a hide from
    // this menu adds a row there, Vis igen takes one away.
    queryClient.invalidateQueries({ queryKey: ["v1", "moderation-queue"] });
  };

  const startEdit = async () => {
    if (!postId) return;
    setEditLoading(true);
    setActionError(null);
    try {
      // `GET /posts/{id}` carries `bodyMarkdown` when the viewer may edit it,
      // and the attachments as ROWS — so the editor is seeded from one read
      // and never parses `![name](upload://…)` back out of a body (§1.12).
      const answer = await getPost(postId);
      /**
       * `unchanged` is unreachable here — this call sends no `ifChanged` — and
       * `data` is nullable only because the route is pollable (OSO-489). The
       * branch exists because the type is discriminated; `fetchMe` carries the
       * same one for the same reason.
       */
      const post = answer.unchanged ? null : answer.data;
      if (!post) throw new Error("no document");
      setEditText(post.bodyMarkdown ?? "");
      setEditBodyHtml(post.bodyHtml);
      setEditAttachments(post.attachments);
      setIsEditing(true);
    } catch {
      setActionError(t.editLoadFailed(kind));
    }
    setEditLoading(false);
  };

  /** Opens the confirm dialog; `confirmRemoval` is what actually writes. */
  const remove = () => {
    if (!postId) return;
    setActionError(null);
    setRemovalRuleId(null);
    setRemoval("delete");
  };

  const hide = () => {
    if (!postId) return;
    setActionError(null);
    setRemovalRuleId(null);
    setRemoval("hide");
  };

  const cancelRemoval = () => {
    setRemoval(null);
    setRemovalRuleId(null);
    setActionError(null);
  };

  const confirmRemoval = async () => {
    if (!postId || !removal) return;
    setRemovalPending(true);
    setActionError(null);
    try {
      if (removal === "delete") {
        await deletePost(postId, { ruleId: removalRuleId });
      } else {
        await hidePost(postId, { ruleId: removalRuleId });
      }
      invalidate();
      const done = removal === "delete" ? onDeleted : onHidden;
      setRemoval(null);
      setRemovalRuleId(null);
      done();
    } catch (err) {
      // The dialog stays open with the error in it, so the retry is a click.
      const fallback = removal === "delete" ? t.deleteFailed(kind) : t.hideFailed(kind);
      /**
       * A 422 SAYS WHAT WAS WRONG (OSO-672): in practice the cited rule was
       * deleted while the dialog was open ("Reglen findes ikke i denne
       * gruppe."). Say that rather than "prøv igen", and re-read the rules
       * with the choice cleared, or the picker keeps offering the dead rule
       * (`useGroupRules` is 60 s stale) and the next click fails the same way.
       */
      if (isThetaError(err) && err.status === 422) {
        setActionError(errorText(err, fallback));
        if (err.fields.some((f) => f.path === "ruleId")) {
          setRemovalRuleId(null);
          invalidateGroupRules(queryClient);
        }
      } else {
        setActionError(fallback);
      }
    } finally {
      /**
       * `finally`, because `done()` above is the CALLER's callback and a
       * throw from it would otherwise leave this true for good — and while it
       * is true `ConfirmDialog` disables both buttons AND withholds
       * `onClose`, so the next removal opens a modal with no way out of it.
       */
      setRemovalPending(false);
    }
  };

  const unhide = async () => {
    if (!postId) return;
    setActionError(null);
    try {
      await unhidePost(postId);
      invalidate();
      onUnhidden?.();
    } catch {
      setActionError(t.unhideFailed(kind));
    }
  };

  return {
    isEditing,
    setIsEditing,
    editText,
    editBodyHtml,
    editAttachments,
    editLoading,
    startEdit,
    remove,
    hide,
    unhide,
    removal,
    removalRuleId,
    setRemovalRuleId,
    removalPending,
    confirmRemoval,
    cancelRemoval,
    removalRules,
    rulesLoading,
    actionError,
  };
}
