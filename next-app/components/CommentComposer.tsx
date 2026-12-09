"use client";

import { useId, useRef, useEffect, useState } from "react";
import { Avatar } from "./ui/Avatar";
import { RichTextInput, type RichTextInputHandle } from "./RichTextInput";
import { ComposerLinkPreview } from "./ComposerLinkPreview";
import { AttachmentTray, AddAttachmentButton } from "./AttachmentTray";
import { errorText } from "@/lib/errors";
import { useAttachments } from "@/lib/hooks/useAttachments";
import { useContentUploadScope } from "@/lib/hooks/useGrouplessEvent";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useCreateComment } from "@/lib/hooks/useCreateComment";
import { enterThread } from "@/lib/hooks/useThreadFocus";
import { useDraft } from "@/lib/hooks/useDraft";
import { useDismissable } from "@/lib/hooks/useDismissable";
import { findFirstUrl } from "@/lib/linkDetect";
import { SubmitHint, SubmitTooltip } from "./SubmitShortcut";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cComments";
import { FIELD_EDGE } from "@/components/ui/forcedColors";
import { VerificationGate } from "./VerificationSheet";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import {
  AnonymousFace,
  anonymousRefused,
  AnonymousToggle,
  NamedCommentLine,
  useNamedCommentCheck,
  useOwnAnonymousPost,
  WritingAnonymouslyLine,
} from "./OwnAnonymousPost";

export function CommentComposer({
  postId,
  parentId,
  replyTo,
  groupId,
  groupSlug,
  onSuccess,
  onCancel,
  currentUserId,
  value,
  onChange,
}: {
  /** The post the thread hangs off — what a successful write invalidates. */
  postId: number;
  /**
   * Who this is a reply TO — the post itself for a top-level comment, a
   * comment's id for a reply. THE PARENT IS THE URL (C4), so this is the path
   * segment, not a field in the body.
   */
  parentId?: number;
  /**
   * The author of the comment being answered, when this box was opened by
   * Svar (OSO-596). Their @-tag is put in the empty box for the writer, who is
   * then free to delete it — it is text, not a setting.
   *
   * OMITTED when there is nobody to tag: an anonymous comment, a deleted
   * account, or your own comment. The notification does not depend on it
   * either way — `reply` goes to the parent's author whether or not the body
   * names them, and the backend collapses the two into one when it does.
   */
  replyTo?: { id: number; name: string } | null;
  groupId?: number;
  /** The group's slug, for the @alle capability lookup (OSO-681). */
  groupSlug?: string;
  onSuccess?: () => void;
  onCancel?: () => void;
  currentUserId?: number | null;
  value?: string;
  onChange?: (v: string) => void;
}) {
  // If parent manages state (value/onChange), use those; otherwise use an
  // auto-saved draft scoped to this post (and parent comment, for replies).
  const t = useT(m);
  const mentionRef = useRef<RichTextInputHandle>(null);
  const { data: currentUser } = useCurrentUser();
  const target = parentId ?? postId;
  const controlled = value !== undefined && onChange !== undefined;
  const draftScope = controlled ? null : `comment:${postId}${parentId != null ? `:${parentId}` : ""}`;
  const draft = useDraft(draftScope);
  const body = value ?? draft.value;
  const write = onChange ?? draft.setValue;
  const setBody = (next: string) => {
    enterThread(postId);
    write(next);
  };

  const files = useAttachments(useContentUploadScope(groupId));

  /**
   * The link whose preview card the author closed (OSO-568). A comment draws
   * the same card as a post and had the same defect: the dismissal lived in
   * `ComposerLinkPreview` and never reached the server, so the published
   * comment previewed the link again.
   *
   * NOT in the draft. What survives navigation is the text; a card the author
   * closed and then walked away from is not worth a second storage key.
   */
  const [dismissedLink, setDismissedLink] = useState<string | null>(null);

  /**
   * OSO-1663: a reply on the writer's own anonymous post is anonymous unless
   * they turn it off (the card's `byDefault`, which also knows whether the
   * group still takes them). Everywhere else a reply is named, as it always
   * was here. Seeded at mount: the card's `can` is there before any reply box.
   * Where anonymity is not to be had (the card knows, or a `422
   * anonymousNotAllowed` here or in the card's box says so), the switch goes,
   * the box says the reply carries their name, and the first send asks.
   */
  const { own, byDefault, refuse } = useOwnAnonymousPost();
  const [anonymousChoice, setAnonymous] = useState(byDefault);
  const [refused, setRefused] = useState(false);
  const available = byDefault && !refused;
  const anonymous = anonymousChoice && available;
  const named = own && !available;
  const namedComment = useNamedCommentCheck(postId, named);
  const hintId = useId();
  const namedId = useId();

  useEffect(() => {
    mentionRef.current?.focus();
  }, []);

  /**
   * THE @-TAG THE Svar BUTTON PUTS THERE (OSO-596) — once, into an empty box.
   *
   * ONCE: it is a starting point for this reply, not something that comes back
   * and rewrites what the author has since typed or deleted.
   *
   * EMPTY: `prefillMention` refuses a box with anything in it, which covers
   * the controlled case — but a `useDraft` box is empty on mount whether or
   * not there is a draft, because hydration is an effect. Waiting for
   * `draft.hydrated` is what keeps the prefill from eating a saved reply.
   *
   * AND `body` DOES NOT MOVE. The chip lives in the editor, not in this
   * component's state, so the tag is never written to the draft and `canSubmit`
   * stays false until the author types something of their own — a box holding
   * nothing but the name of the person you are answering is not a reply. The
   * text still reaches the server: `submit` reads `getRaw()` off the editor,
   * which serializes the chip to `@[id]`.
   */
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !replyTo) return;
    if (!controlled && !draft.hydrated) return;
    prefilled.current = true;
    mentionRef.current?.prefillMention({ userId: replyTo.id, displayName: replyTo.name });
  }, [replyTo, controlled, draft.hydrated]);

  /**
   * THE SAME WRITE THE CARD'S OWN BOX MAKES, and the reason it is shared: this
   * used to invalidate two query keys and draw nothing, so a reply written in
   * the feed reached the database and then waited for a poll to notice it
   * (OSO-563). The hook splices the server's own row into the one thread cache
   * and draws a placeholder while it is in flight.
   */
  const createReply = useCreateComment({ rootPostId: postId, postedTo: target });

  /**
   * Hidden while it is sent, because the placeholder in the thread already
   * shows the reply — which `useCreateComment` draws only once it knows who is
   * writing. Without that the box stays, as it was, so the reply never
   * vanishes from the screen. A send paused offline shows the box again: it
   * may wait indefinitely, and the writer must be able to cancel or copy it.
   */
  const hidden = createReply.isPending && !createReply.isPaused && currentUser != null;

  // Shown again with the text still in it after a refusal: the writer's place
  // is the box — unless they have already moved on to somewhere else.
  useEffect(() => {
    if (!createReply.isError) return;
    const active = document.activeElement;
    if (!active || active === document.body) mentionRef.current?.focus();
  }, [createReply.isError]);

  const submit = () => {
    enterThread(postId);
    const raw = mentionRef.current?.getRaw() ?? body;
    const tray = files.attachments;
    createReply.mutate(
      {
        bodyMarkdown: raw,
        attachments: files.uploadIds,
        trayAttachments: tray,
        mentionLabels: mentionRef.current?.getMentionLabels(),
        isAnonymous: anonymous,
        ownAnonymousPost: own,
        // Only when it is still the link being sent — see `PostComposer`.
        dismissedLinkPreviewUrl:
          dismissedLink && findFirstUrl(raw) === dismissedLink ? dismissedLink : null,
      },
      {
        /**
         * BOTH THE CLEAR AND THE CLOSE WAIT FOR THE SAME MOMENT.
         *
         * Clearing the box eagerly (right after `mutate()`, before the
         * request settles) used to leave the composer open and EMPTY for the
         * round trip — text gone, box still there, right next to the
         * optimistic reply that already shows what was typed. That reads as
         * "did this send blank?" for exactly as long as the request takes.
         * Keeping it open and full instead showed the reply twice, the box
         * and the placeholder (2026-12-09). So the box is HIDDEN while it is
         * sent (`hidden`), with everything still in it, and clear
         * and close happen together once the server confirms.
         *
         * The composer closes only once the reply is really written, same as
         * before: while the request is in flight the placeholder is already
         * in the thread above, and if it fails the box is still on screen
         * with the text AND the pictures still in it (OSO-443) — which needs
         * no separate restore any more, since nothing was cleared to restore.
         */
        onSuccess: () => {
          setBody("");
          draft.clear();
          setDismissedLink(null);
          mentionRef.current?.clearMentions();
          files.reset();
          onSuccess?.();
        },
        onError: (error) => {
          if (!own || !anonymousRefused(error)) return;
          // Here, said out loud; and on the card, so no other box offers it again.
          setRefused(true);
          setAnonymous(false);
          refuse();
        },
      },
    );
  };

  const canSubmit =
    (body.trim().length > 0 || files.hasContent) &&
    !files.isUploading &&
    !createReply.isPending;

  // OSO-1577: the send itself, whatever called it (a restored draft needs no typing).
  const { intercept } = useVerificationGate();
  const handleSubmit = () => {
    if (intercept()) return;
    if (canSubmit) namedComment.check(submit);
  };

  /**
   * AN OUTSIDE CLICK ON AN EMPTY BOX CLOSES IT; ON A WRITTEN ONE, IT DOESN'T.
   *
   * Opening this box already hides the "Svar" button that opened it
   * (`CommentItem`), so an untouched, empty box left open is a dead end —
   * nothing to click to get back to where you were. Closing it costs nothing
   * once it's empty (the draft has nothing worth keeping either). A box with
   * something typed into it stays open on an outside click, same as it
   * always has: the click is likely aiming at something else on the page
   * (reacting to a different comment, scrolling), and discarding a real
   * reply on a stray click would be the wrong trade — Escape and Annullér
   * are still there for a deliberate close.
   */
  const isEmpty = body.trim().length === 0 && !files.hasContent;
  const rootRef = useDismissable<HTMLDivElement>(
    true,
    () => {
      if (isEmpty) onCancel?.();
    },
    { escape: false },
  );

  return (
    <div ref={rootRef} className={`${hidden ? "hidden" : "flex"} items-start gap-2 pt-2`}>
      {anonymous ? (
        <AnonymousFace />
      ) : currentUserId != null && currentUser && (
        <Avatar url={currentUser.avatar_template?.replace("{size}", "48")} name={currentUser.name} size="sm" />
      )}
      <form
        className="flex-1 min-w-0 group"
        onSubmit={(e) => {
          e.preventDefault();
          handleSubmit();
        }}
      >
        {/* OSO-1577: read-only until verified; typing or sending opens the sheet. */}
        <VerificationGate>
        <div className="relative">
          <RichTextInput
            ref={mentionRef}
            ariaLabel={t.writeReply}
            value={body}
            onChange={setBody}
            onSubmit={handleSubmit}
            onEscape={onCancel}
            onPasteFiles={files.addFiles}
            placeholder={t.writeReplyPlaceholder}
            disabled={createReply.isPending}
            groupId={groupId}
            groupSlug={groupSlug}
            multiline
            hideFormattingIcon
            /* `leading-normal` is EXPLICIT (OSO-629 follow-up): `text-content`
               sets font-size only, and the conversion silently traded
               text-sm's 20px line for the inherited 1.5 — which is the right
               height (it is what the sent comment renders at in CommentItem)
               but was nobody's decision. At that height one line plus `py-2`
               stands 40px, so `rounded-[20px]` keeps the box a true pill and
               `bottom-1.5` centers the 28px send button in it. */
            className={`w-full bg-muted rounded-[20px] px-4 py-2 pr-10 text-content leading-normal text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus:bg-surface transition-colors ${FIELD_EDGE}`}
          />
          <SubmitTooltip label={t.sendReply} className="absolute right-2 bottom-1.5">
            <button
              type="submit"
              disabled={!canSubmit}
              aria-label={t.sendReply}
              aria-describedby={named ? namedId : undefined}
              className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors ${
                !canSubmit
                  ? "text-subtle-foreground cursor-not-allowed"
                  : "bg-primary-solid hover:bg-primary-solid-hover text-primary-solid-foreground"
              }`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/>
              </svg>
            </button>
          </SubmitTooltip>
        </div>
        <WritingAnonymouslyLine anonymous={anonymous} id={hintId} />
        {named && <NamedCommentLine refused={refused} id={namedId} />}
        <SubmitHint value={body} />

        {/* Same rule as the post composer: the card follows the text */}
        <ComposerLinkPreview
          text={body}
          dismissed={dismissedLink}
          onDismiss={setDismissedLink}
        />

        {files.attachments.length > 0 && (
          <AttachmentTray
            attachments={files.attachments}
            onRemove={files.remove}
            onMove={files.move}
            onAltTextChange={files.setAltText}
            size="sm"
          />
        )}
        {files.error && (
          <p className="mt-1 text-xs text-destructive">{files.error}</p>
        )}
        {/* Same gap the post composer had (OSO-443): a comment the server
            refused just never appeared, with nothing said. */}
        {createReply.isError && !(own && anonymousRefused(createReply.error)) && (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {errorText(createReply.error, t.replyNotSent)}
          </p>
        )}
        </VerificationGate>
      </form>
      {/* Gated like the field (OSO-1577): a file added here could not be taken off again, the tray being behind the gate. */}
      <VerificationGate>
        <AddAttachmentButton
          onFiles={files.addFiles}
          label={t.addImageToReply}
          className="shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-subtle-foreground hover:bg-muted hover:text-havgroen-400 transition-colors"
        />
      </VerificationGate>
      {available && <AnonymousToggle anonymous={anonymous} onChange={setAnonymous} describedBy={hintId} />}
      {namedComment.dialog}
    </div>
  );
}
