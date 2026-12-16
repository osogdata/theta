"use client";

import { useState, useRef } from "react";
import { RichTextInput, type RichTextInputHandle } from "./RichTextInput";
import { AttachmentTray, AddAttachmentButton } from "./AttachmentTray";
import { SubmitTooltip } from "./SubmitShortcut";
import { updatePost } from "@/lib/api/posts";
import { showNotice } from "@/lib/notice";
import { errorText } from "@/lib/errors";
import { useAttachments } from "@/lib/hooks/useAttachments";
import { useContentUploadScope } from "@/lib/hooks/useGrouplessEvent";
import type { Attachment, Post } from "@theta/api-client";
import { useT } from "@/lib/i18n/client";
import common from "@/lib/i18n/messages/common";
import m from "@/lib/i18n/messages/cComments";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";

/**
 * Inline editor for a comment — the same text-plus-attachments treatment a post
 * gets from PostEditor, sized for a comment row.
 *
 * Seeded from the DOCUMENT, not from markdown: `GET /posts/{id}` hands back
 * `bodyMarkdown` and `attachments` as rows, so nothing here parses
 * `![name](upload://…)` out of a body and nothing writes it back.
 */
export function CommentEditor({
  commentId,
  initialText,
  initialBodyHtml,
  initialAttachments,
  hidden = false,
  groupId,
  groupSlug,
  onCancel,
  onSaved,
}: {
  commentId: number;
  initialText: string;
  /** The comment's cooked body, parsed for the names behind its `@[id]` tokens
   *  so they open as chips rather than raw tokens (OSO-702). */
  initialBodyHtml?: string | null;
  initialAttachments: Attachment[];
  /** The comment was out of sight when the edit opened (`isHidden`). */
  hidden?: boolean;
  groupId?: number;
  /** The group's slug, for the @alle capability lookup (OSO-681). */
  groupSlug?: string;
  onCancel: () => void;
  onSaved: (updated: Post) => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  const [body, setBody] = useState(initialText);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const mentionRef = useRef<RichTextInputHandle>(null);
  const files = useAttachments(useContentUploadScope(groupId), initialAttachments);

  const canSave =
    (body.trim().length > 0 || files.hasContent) && !files.isUploading && !saving;
  const error = saveError ?? files.error;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await updatePost(commentId, {
        bodyMarkdown: mentionRef.current?.getRaw() ?? body,
        attachments: files.uploadIds,
      });
      // The edit brought in one of the group's flagged words and is held (OSO-1535).
      if (updated.isHidden && !hidden) showNotice(t.heldAfterEdit);
      onSaved(updated);
    } catch (err) {
      setSaveError(errorText(err, t.commentNotSaved));
      setSaving(false);
    }
  };

  return (
    <div className="mt-1 space-y-2">
      <RichTextInput
        ref={mentionRef}
        ariaLabel={t.editComment}
        value={body}
        onChange={setBody}
        multiline
        groupId={groupId}
        groupSlug={groupSlug}
        hideMentionAll
        mentionSourceHtml={initialBodyHtml}
        autoFocus
        onPasteFiles={files.addFiles}
        onSubmit={handleSave}
        onEscape={onCancel}
        hideFormattingIcon
        className="w-full rounded-lg border border-border-strong bg-surface text-foreground px-2 py-1.5 text-content leading-normal focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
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

      {error && <p className="text-xs text-destructive">{error}</p>}

      <div className="flex items-center gap-2">
        <SubmitTooltip label={t.saveChanges} className="relative">
          <button
            onClick={handleSave}
            disabled={!canSave}
            className={`px-2.5 py-1 text-xs font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-lg hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
          >
            {saving ? t.savingDots : files.isUploading ? t.uploadingDots : tc.save}
          </button>
        </SubmitTooltip>
        <button
          onClick={onCancel}
          className="px-2.5 py-1 text-xs font-medium text-muted-foreground bg-muted rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
        >
          {tc.cancel}
        </button>
        <AddAttachmentButton
          onFiles={files.addFiles}
          label={t.addPhotoOrVideo}
          className="w-7 h-7 rounded-full hover:bg-havgroen-50 dark:hover:bg-gray-700 flex items-center justify-center text-havgroen-500 transition-colors"
        />
      </div>
    </div>
  );
}
