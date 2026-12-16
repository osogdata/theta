import { Avatar } from "./ui/Avatar";
import { RichTextInput, type RichTextInputHandle } from "./RichTextInput";
import { SubmitHint, SubmitTooltip } from "./SubmitShortcut";
import { AttachmentTray, AddAttachmentButton } from "./AttachmentTray";
import type { useAttachments } from "@/lib/hooks/useAttachments";
import type { CurrentUser } from "@/lib/hooks/useCurrentUser";
import { useId, type RefObject } from "react";
import { cn } from "./ui/cn";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cPost";
import { FIELD_EDGE } from "@/components/ui/forcedColors";
import { VerificationGate } from "./VerificationSheet";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { AnonymousFace, AnonymousToggle, NamedCommentLine, useOwnAnonymousPost, WritingAnonymouslyLine } from "./OwnAnonymousPost";

/**
 * The comment-composer row: avatar, mention input, attachments, anonymous
 * toggle, send button and the shortcut hint.
 *
 * USED BY BOTH THE CARD AND THE LIGHTBOX. The lightbox used to carry its own
 * copy of this markup, which is how it came to be the one comment box with no
 * shortcut hint (OSO-532) and no send button at all (OSO-534) — both were added
 * here and the copy silently stayed behind. Two props are all the difference
 * amounted to, so there is no second copy to fall behind any more.
 */
/**
 * The row's frame — shared with the placeholder that holds this form's place
 * on a server-rendered card while the browser's first `GET /me` is in flight
 * (`PostCard`, OSO-675), so the two cannot drift apart and the swap cannot
 * move the layout.
 */
export const COMMENT_FORM_FRAME =
  "mx-gutter border-t border-border py-3 flex items-start gap-2";

/**
 * THE FORM'S PLACE, BEFORE THE FORM CAN BE DRAWN — the same frame, a circle
 * for the face, and a pill with the real input's padding and type metrics, so
 * the heights cannot drift apart. The 8px strip under it is the keyboard
 * hint's collapsed `pt-2` (`SubmitHint`), which a mouse-and-keyboard device
 * shows until the shortcut has been used a few times.
 */
export function CommentFormPlaceholder({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn(COMMENT_FORM_FRAME, className)}>
      <div className="shrink-0 w-8 h-8 rounded-full bg-muted placeholder-edge" />
      <div className="flex-1">
        <div className={`min-h-10 bg-muted rounded-2xl px-4 py-2 text-content leading-normal select-none ${FIELD_EDGE}`}>{"\u00a0"}</div>
        <div className="hidden [@media(hover:hover)_and_(pointer:fine)]:block h-2" />
      </div>
    </div>
  );
}

export function PostCommentForm({
  mentionRef,
  currentUser,
  commentAnonymous,
  setCommentAnonymous,
  commentText,
  setCommentText,
  groupId,
  groupSlug,
  submitComment: send,
  commentFiles,
  canAttach = true,
  isSubmitting,
  canSubmitComment,
  anonymousAllowed,
  error,
  onEscape,
  placeholder,
  className,
}: {
  mentionRef: RefObject<RichTextInputHandle | null>;
  currentUser: CurrentUser;
  commentAnonymous: boolean;
  setCommentAnonymous: (fn: (v: boolean) => boolean) => void;
  commentText: string;
  setCommentText: (value: string) => void;
  groupId: number;
  /** The group's slug, for the @alle capability lookup (OSO-681). */
  groupSlug?: string;
  submitComment: () => void;
  commentFiles: ReturnType<typeof useAttachments>;
  /** False where the comment's files would be refused (an event's `can.commentWithAttachment`). */
  canAttach?: boolean;
  isSubmitting: boolean;
  canSubmitComment: boolean;
  anonymousAllowed: boolean;
  /** What the server said when it refused the last attempt, if it did. */
  error?: string | null;
  /**
   * Escape, where the surface itself answers to it. The lightbox passes a blur:
   * without one the key falls through to the handler that closes the lightbox,
   * and it came down mid-sentence. `RichTextInput` marks the key spent when
   * this fires, which is what stops that.
   */
  onEscape?: () => void;
  /** In place of "Skriv en kommentar…" — channel mode's thread says "Svar …". */
  placeholder?: string;
  /** Extra classes for the row — the lightbox needs `shrink-0` in its column. */
  className?: string;
}) {
  const t = useT(m);
  const hintId = useId();
  const namedId = useId();
  // OSO-1663: the anonymous post's author, where anonymity is not to be had.
  const { own, byDefault, refused } = useOwnAnonymousPost();
  const named = own && !byDefault;
  // OSO-1577: the send itself, whatever called it (a restored draft needs no typing).
  const { intercept } = useVerificationGate();
  const submitComment = () => {
    if (!intercept()) send();
  };
  return (
    <div className={cn(COMMENT_FORM_FRAME, className)}>
      {commentAnonymous ? (
        <AnonymousFace />
      ) : (
        <Avatar
          url={currentUser.avatar_template?.replace("{size}", "48")}
          name={currentUser.name || currentUser.username}
          size="sm"
        />
      )}
      <form
        className="flex-1 min-w-0 group"
        onSubmit={(e) => {
          e.preventDefault();
          submitComment();
        }}
      >
        {/* OSO-1577: read-only until verified; typing or sending opens the sheet. */}
        <VerificationGate>
        <div className="relative">
          <RichTextInput
            ref={mentionRef}
            ariaLabel={t.writeComment}
            value={commentText}
            onChange={setCommentText}
            groupId={groupId}
            groupSlug={groupSlug}
            hideMentionAll={commentAnonymous}
            onSubmit={submitComment}
            onEscape={onEscape}
            onPasteFiles={canAttach ? commentFiles.addFiles : undefined}
            placeholder={commentAnonymous ? t.commentAnonymouslyPlaceholder : (placeholder ?? t.writeCommentPlaceholder)}
            disabled={isSubmitting}
            multiline
            hideFormattingIcon
            /* `text-content leading-normal`, the size AND line-height the sent
               comment renders at (`CommentItem`) — this was the one comment box
               OSO-629 missed, still typing at 14px against a 16px result on
               every post card and in the lightbox. */
            className={`w-full bg-muted rounded-2xl px-4 py-2 pr-10 text-content leading-normal text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus:bg-surface transition-colors ${FIELD_EDGE}`}
          />
          <SubmitTooltip label={t.sendComment} className="absolute right-2 bottom-1.5">
            <button
              type="submit"
              disabled={!canSubmitComment}
              aria-label={t.sendComment}
              aria-describedby={named ? namedId : undefined}
              className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors ${
                !canSubmitComment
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
        {commentFiles.attachments.length > 0 && (
          <AttachmentTray
            attachments={commentFiles.attachments}
            onRemove={commentFiles.remove}
            onMove={commentFiles.move}
            onAltTextChange={commentFiles.setAltText}
            size="sm"
          />
        )}
        {/* The write's own refusal, which this box never used to show: the
            text simply came back and nothing said why (OSO-563). */}
        {error && (
          <p role="alert" className="mt-1 text-xs text-destructive">{error}</p>
        )}
        {commentFiles.error && (
          <p className="mt-1 text-xs text-destructive">{commentFiles.error}</p>
        )}
        <WritingAnonymouslyLine anonymous={commentAnonymous} id={hintId} />
        {named && <NamedCommentLine refused={refused} id={namedId} />}
        <SubmitHint value={commentText} />
        </VerificationGate>
      </form>
      {canAttach && (
        // Gated like the field (OSO-1577): a file added here could not be taken off again, the tray being behind the gate.
        <VerificationGate>
          <AddAttachmentButton
            onFiles={commentFiles.addFiles}
            label={t.addImageToComment}
            className="shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-subtle-foreground hover:bg-muted hover:text-havgroen-500 transition-colors"
          />
        </VerificationGate>
      )}
      {anonymousAllowed && (
        <AnonymousToggle anonymous={commentAnonymous} onChange={(next) => setCommentAnonymous(() => next)} describedBy={hintId} />
      )}
    </div>
  );
}
