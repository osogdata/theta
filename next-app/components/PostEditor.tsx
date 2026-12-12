"use client";

import { useState, useRef, useEffect, useCallback, useContext } from "react";
import { createPortal } from "react-dom";
import { RichTextInput, type RichTextInputHandle } from "./RichTextInput";
import { BORDERLESS_EDITOR_RING } from "./editorRing";
import { EmojiPicker } from "./EmojiPicker";
import { AttachmentTray, AddAttachmentButton } from "./AttachmentTray";
import { Dialog, DialogHeader, DialogTitle } from "./ui/Dialog";
import { updatePost } from "@/lib/api/posts";
import { showNotice } from "@/lib/notice";
import { errorText } from "@/lib/errors";
import { useAttachments } from "@/lib/hooks/useAttachments";
import { ThetaNewsContext, useContentUploadScope } from "@/lib/hooks/useGrouplessEvent";
import { PICTURE_TYPES, picturesOnly } from "./thetaNews/picturesOnly";
import { useBodyScrollLock } from "@/lib/hooks/useBodyScrollLock";
import type { Attachment } from "@theta/api-client";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cComposer";
import common from "@/lib/i18n/messages/common";

/**
 * Edit a post: its text, and add/remove/reorder of what is attached to it.
 *
 * Seeded from the DOCUMENT — `bodyMarkdown` plus `attachments` rows — rather
 * than from a body with `![name|800x600](upload://…)` tokens in it that had to
 * be parsed out on the way in and rebuilt on the way out (§1.12).
 */
export function PostEditor({
  postId,
  initialText,
  initialBodyHtml,
  initialAttachments,
  hidden = false,
  groupId,
  groupSlug,
  onClose,
  onSaved,
  page = false,
  framed = false,
  onDirtyChange,
}: {
  postId: number;
  initialText: string;
  /** The post's cooked body, parsed for the names behind its `@[id]` tokens so
   *  they open as chips rather than raw tokens (OSO-702). */
  initialBodyHtml?: string | null;
  initialAttachments: Attachment[];
  /** The post was out of sight when the edit opened (`isHidden`). */
  hidden?: boolean;
  /** Group id — powers @-mentions, the group's custom emojis, and upload scope. */
  groupId: number;
  /** The group's slug, for the @alle capability lookup (OSO-681). */
  groupSlug?: string;
  onClose: () => void;
  onSaved: () => void;
  /** The form as a whole page (`…/opslag/{id}/rediger`) instead of a modal. */
  page?: boolean;
  /** Opened by the app's composer frame (`?ramme=1`) — see `PostComposer`. */
  framed?: boolean;
  /** Whether there is anything to lose, on every change of that answer. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  const [body, setBody] = useState(initialText);
  const [showFormatting, setShowFormatting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const mentionRef = useRef<RichTextInputHandle>(null);
  const files = useAttachments(useContentUploadScope(groupId), initialAttachments);
  // An article from Theta: pictures only, no video, no file (review of #257).
  const thetaNews = useContext(ThetaNewsContext);
  const addFiles = thetaNews ? picturesOnly(files.addFiles) : files.addFiles;

  useBodyScrollLock(!page);

  /**
   * TWO FORMS OF ONE TEXT (OSO-805). `body` is the display text the input
   * echoes back through `value`; nothing else may write it, or the input
   * redraws from it and loses every chip and bold run. `raw` (`@[12]`,
   * `**word**`) is what dirtiness compares, against the raw of the first draw.
   */
  const [raw, setRaw] = useState(initialText);
  // An empty post is never drawn, so it never reports a baseline: it is "".
  const [openedRaw, setOpenedRaw] = useState<string | null>(initialText === "" ? "" : null);
  const handleRaw = useCallback((next: string) => {
    setRaw(next);
    setOpenedRaw((opened) => opened ?? next);
  }, []);
  // The tray's order and contents, as one string.
  const attachmentKey = files.attachments.map((a) => a.uploadId ?? "…").join();
  const [openedAttachments] = useState(attachmentKey);
  const dirty =
    (openedRaw !== null && raw !== openedRaw) || attachmentKey !== openedAttachments;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const canSave =
    (body.trim().length > 0 || files.hasContent) && !files.isUploading && !saving;
  const error = saveError ?? files.error;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await updatePost(postId, {
        // Read NOW: an edit that never passed `emit` (an IME composition not
        // yet flushed) is in the editor but not in `raw`, which is for dirtiness.
        bodyMarkdown: mentionRef.current?.getRaw() ?? raw,
        attachments: files.uploadIds,
      });
      // The edit brought in one of the group's flagged words and is held (OSO-1535).
      if (updated.isHidden && !hidden) showNotice(t.heldAfterEdit);
      onSaved();
    } catch (err) {
      setSaveError(errorText(err, t.saveFailed));
      setSaving(false);
    }
  };

  const form = (
    <>
      {/* The app's composer frame draws the title and ✕ itself. */}
      <DialogHeader className={`shrink-0 ${framed ? "native-composer:hidden" : ""}`} onClose={onClose}>
        <DialogTitle>
          {t.editPost}
        </DialogTitle>
      </DialogHeader>

      <div className="flex-1 overflow-y-auto px-8 pt-4 pb-6">
        <RichTextInput
          ref={mentionRef}
          ariaLabel={t.editThePost}
          value={body}
          onChange={setBody}
          onRawChange={handleRaw}
          placeholder={t.writeYourPost}
          kind="post"
          // The purple ring every field has when it is the one you type in (WCAG 2.4.7), inside the box so it stays off the words.
          className={`text-foreground text-content leading-relaxed ${BORDERLESS_EDITOR_RING}`}
          multiline
          minHeight={80}
          autoResize
          autoFocus
          groupId={groupId}
          groupSlug={groupSlug}
          hideMentionAll
          mentionSourceHtml={initialBodyHtml}
          onPasteFiles={addFiles}
          onSubmit={handleSave}
          hideFormattingIcon
          formattingOpen={showFormatting}
          onFormattingOpenChange={setShowFormatting}
        />

        {files.attachments.length > 0 && (
          <AttachmentTray
            attachments={files.attachments}
            onRemove={files.remove}
            onMove={files.move}
            onAltTextChange={files.setAltText}
          />
        )}

        {error && (
          <p className="mt-3 text-xs text-destructive">{error}</p>
        )}
      </div>

      <div className="px-8 pb-6 shrink-0">
        {/* Wraps: at a larger text size (OSO-1243) the icons no longer fit beside the words. */}
        <div className="flex flex-wrap items-center gap-1 mb-3 border border-border rounded-lg px-3 py-2">
          <span className="text-sm font-medium text-foreground flex-1">
            {files.attachments.length > 0 ? t.editAttachments : t.addToPost}
          </span>

          {thetaNews ? (
            <AddAttachmentButton onFiles={addFiles} accept={PICTURE_TYPES} />
          ) : (
            <AddAttachmentButton onFiles={addFiles} label={t.addPhotoOrVideo} />
          )}
          {!thetaNews && (
            <AddAttachmentButton
              onFiles={addFiles}
              accept="*/*"
              label={t.attachFile}
              className="w-9 h-9 rounded-full hover:bg-blue-50 dark:hover:bg-gray-800 flex items-center justify-center text-blue-500 transition-colors"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </AddAttachmentButton>
          )}

          <EmojiPicker
            groupId={groupId}
            canAdd={false}
            onSelect={(text) => mentionRef.current?.insertEmoji(text)}
          />

          <button
            type="button"
            onClick={() => setShowFormatting((v) => !v)}
            aria-pressed={showFormatting}
            aria-label={t.formatting}
            title={t.formatting}
            className={`w-9 h-9 rounded-full flex items-center justify-center text-sm font-semibold transition-colors ${
              showFormatting
                ? "bg-primary-muted text-primary-muted-foreground"
                : "hover:bg-muted text-muted-foreground"
            }`}
          >
            Aa{/* i18n-ignore: the formatting glyph */}
          </button>
        </div>

        {/* No "Annullér": the ✕ in the header closes, as in every dialog. */}
        <button
          onClick={handleSave}
          disabled={!canSave}
          className="w-full py-2.5 rounded-lg text-sm font-semibold transition-colors bg-primary-solid text-primary-solid-foreground hover:bg-primary-solid-hover disabled:bg-gray-200 dark:disabled:bg-gray-700 disabled:text-subtle-foreground disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {saving ? t.savingDots : files.isUploading ? t.uploadingDots : tc.save}
        </button>
      </div>
    </>
  );

  if (page) {
    return <div className="h-dvh max-w-lg mx-auto flex flex-col bg-surface">{form}</div>;
  }

  // The same `Dialog` frame as "Opret opslag" (PostComposer): its border,
  // corners, width, focus trap and Escape. Portalled for the same reason —
  // a post card sits inside the page's own layout.
  return createPortal(
    <Dialog open onClose={onClose} className="max-w-lg">
      {form}
    </Dialog>,
    document.body
  );
}
