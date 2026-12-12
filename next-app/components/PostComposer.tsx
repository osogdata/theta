"use client";

import { useState, useRef, useMemo, useEffect } from "react";
import { SHARED_POST_PATH } from "@/lib/shareMessage";
import { createPortal } from "react-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PostCard } from "@theta/api-client";
import { Avatar } from "./ui/Avatar";
import { RichTextInput, type RichTextInputHandle } from "./RichTextInput";
import { BORDERLESS_EDITOR_RING } from "./editorRing";
import { EmojiPicker } from "./EmojiPicker";
import { SubmitTooltip } from "./SubmitShortcut";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { PollBuilder, pollToInput, type PollConfig, type PollBuilderHandle } from "./PollBuilder";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Dialog, DialogHeader, DialogTitle } from "./ui/Dialog";
import { extractYoutubeIdsFromText } from "@/lib/processCooked";
import { findFirstUrl } from "@/lib/linkDetect";
import { AttachmentTray, AddAttachmentButton } from "./AttachmentTray";
import { ComposerLinkPreview } from "./ComposerLinkPreview";
import { YouTubeEmbed } from "./YouTubeEmbed";
import { useAttachments } from "@/lib/hooks/useAttachments";
import { useContentUploadScope } from "@/lib/hooks/useGrouplessEvent";
import { useBodyScrollLock } from "@/lib/hooks/useBodyScrollLock";
import { useDraft } from "@/lib/hooks/useDraft";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { thetaApi } from "@/lib/api/theta";
import { errorText } from "@/lib/errors";
import { groupPostsKey } from "@/lib/hooks/useGroupPage";
import { homeFeedKey } from "@/lib/hooks/useHomeFeed";
import { createEventPost, invalidateEventDiscussion } from "@/lib/hooks/useEvents";
import { Input } from "./ui/Input";
import { VerificationGate } from "./VerificationSheet";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cComposer";
import { useVerificationGate } from "@/lib/hooks/useVerification";
import { CHOSEN_FILL } from "@/components/ui/forcedColors";

/* PostComposer */

/** The reasons the composer stops to confirm. Every one of them is a way an
 *  in-progress post or poll would otherwise be dropped without a word. */
type ConfirmKind =
  | "discard-post"
  | "discard-post-with-poll"
  | "discard-poll"
  | "submit-without-poll";

type ComposerMessages = (typeof m)["da"];
/** The composer's plain-string messages — what a confirm dialog can show. */
type ComposerKey = {
  [K in keyof ComposerMessages]: ComposerMessages[K] extends string ? K : never;
}[keyof ComposerMessages];

const CONFIRM_COPY: Record<
  ConfirmKind,
  { title: ComposerKey; description: ComposerKey; confirmLabel: ComposerKey }
> = {
  "discard-post": {
    title: "discardPostTitle",
    description: "discardPostBody",
    confirmLabel: "discard",
  },
  "discard-post-with-poll": {
    title: "discardPostTitle",
    description: "discardPostWithPollBody",
    confirmLabel: "discard",
  },
  "discard-poll": {
    title: "discardPollTitle",
    description: "discardPollBody",
    confirmLabel: "discardPoll",
  },
  "submit-without-poll": {
    title: "unsavedPollTitle",
    description: "unsavedPollBody",
    confirmLabel: "submitWithoutPoll",
  },
};

/**
 * WHERE THE POST GOES: a group's feed, addressed by its slug (D8), or an
 * EVENT'S DISCUSSION (OSO-1227), so the event page opens the same "Opret
 * opslag" the group feed does instead of an inline box of its own.
 *
 * An event post is comment-shaped on the wire (`CreateEventPostBody`: text and
 * attachments, no title, no poll, no link-preview dismissal), so those tools
 * are not offered rather than offered and refused. `groupId` is then the
 * server's `discussionGroupId`, the group the post and its files are filed
 * under, or none for a groupless event (OSO-1643), whose files go under the
 * event; `attachments` is `can.commentWithAttachment`, which a private event
 * in a public group answers false.
 */
type ComposerTarget =
  | { groupSlug: string; event?: undefined }
  | { groupSlug?: undefined; event: { id: number; attachments: boolean } };

export function PostComposer({
  groupId,
  groupSlug,
  event,
  allowAnonymous = false,
  page = false,
  framed = false,
  onClose,
  onPosted,
  onDirtyChange,
  renderTrigger,
  prefillPath,
}: ComposerTarget & {
  groupId: number | undefined;
  allowAnonymous?: boolean;
  /**
   * The form as a whole page (`/grupper/{slug}/skriv`) instead of a trigger
   * and a dialog: always open, and it LEAVES rather than empties — `onClose`
   * after a discard, `onPosted` after a post, where the dialog resets itself.
   */
  page?: boolean;
  /**
   * The page was opened BY the app's composer frame (`?ramme=1`), which draws
   * its own title and ✕ — so the page's are hidden, where the shell also
   * announces `composer` (`native-composer:`). Reached any other way, even
   * inside the app, the page keeps its exits.
   */
  framed?: boolean;
  onClose?: () => void;
  onPosted?: (post: PostCard) => void;
  /** Whether there is anything to lose, on every change of that answer. */
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * Channel mode (OSO-855, OSO-869): draw your own closed trigger — its inline
   * one-line box — instead of the "Lav et nyt opslag i gruppen" button. `openWith`
   * opens this dialog, APPENDING any text and adding any files handed to it
   * (a saved draft is never overwritten); `draftLine` is the saved draft's
   * first line, so the trigger can say one is waiting. Without it: the button.
   */
  renderTrigger?: (props: {
    openWith: (text?: string, files?: File[]) => void;
    draftLine: string | undefined;
  }) => React.ReactNode;
  /**
   * "Del i en gruppe" (OSO-929): a post's `/opslag/{id}`, whose link goes in
   * the box. Anything else is ignored — it arrives in a URL anybody can craft,
   * and `/opslag/1 KØB BILLIGE PILLER` is a path too.
   */
  prefillPath?: string;
}) {
  const t = useT(m);
  const [open, setOpen] = useState(page);
  const [title, setTitle] = useState("");
  const [showTitle, setShowTitle] = useState(false);
  const [showFormatting, setShowFormatting] = useState(false);
  /**
   * NO DRAFT IN THE APP'S FRAME, whose ✕ asks "Kassér opslag?" and then
   * closes the WebView — nothing of the page runs after that answer, so a
   * saved draft would come back on the next open as the post the author had
   * just discarded.
   *
   * AND NONE ONCE THE PAGE IS LEAVING. After a post or a confirmed discard the
   * form stays editable until the navigation lands, and an edit in that window
   * would save the published (or discarded) text as the next draft.
   */
  const [leaving, setLeaving] = useState(false);
  const {
    value: body,
    setValue: setBody,
    clear: clearDraft,
    forget: forgetDraft,
    hydrated,
  } = useDraft(
    framed || leaving ? null : event ? `event-post:${event.id}` : `post:${groupSlug}`,
  );
  const [anonymous, setAnonymous] = useState(false);
  /**
   * The link whose preview card the author closed, if any (OSO-568). Held
   * here rather than inside `ComposerLinkPreview` because it has to be SENT:
   * the card under a published post is derived from the body at read time, so
   * a dismissal that never leaves the composer is a button that does nothing.
   */
  const [dismissedLink, setDismissedLink] = useState<string | null>(null);
  const files = useAttachments(useContentUploadScope(groupId));
  const [pollConfig, setPollConfig] = useState<PollConfig | null>(null);
  const [showPollBuilder, setShowPollBuilder] = useState(false);
  const { data: currentUser } = useCurrentUser();
  const queryClient = useQueryClient();
  /**
   * ONE REQUEST FOR THE GROUP, addressed by the slug this component already
   * has (D8) — `useGroupBySlug` resolved a slug to an id and then fetched the
   * group with it, which was two requests for one resource.
   */
  const { data: group } = useV1Group(
    // An event knows its discussion group only by id, and an attendee need not
    // be a member of it: asked once the dialog opens, not by every event page.
    groupSlug ?? (open && groupId != null ? String(groupId) : ""),
  );
  const canAttach = event?.attachments ?? true;
  const isGroupAdmin =
    group?.viewerMembership?.role === "admin" || group?.viewerMembership?.role === "moderator";
  const emojisEnabled = group?.customEmojisEnabled ?? true;
  const whoCanAdd = group?.customEmojisWhoCanAdd ?? "admins_only";
  // A member's right: an event's attendee may post here without being one (OSO-785).
  const canAddEmojis =
    emojisEnabled && group?.viewerMembership?.status === "active" && (isGroupAdmin || whoCanAdd === "members");
  const mentionRef = useRef<RichTextInputHandle>(null);
  const pollBuilderRef = useRef<PollBuilderHandle>(null);
  /** Which "are you sure?" is currently up, if any. One dialog, several
   *  reasons — see `confirmDialogs` below for the copy of each. */
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);

  useBodyScrollLock(open && !page);

  /**
   * THE SHARED POST'S LINK, ONCE, AFTER ANY SAVED DRAFT (OSO-929) — appended
   * to it, never over it, as channel mode's `openWith` does; and not again if
   * the draft has it already (a reload of the same `?del=`). Through the
   * input's `insertEmoji`, which is "append at the end as an edit, caret
   * after it": the link is then the draft's like anything typed, and the
   * caret is where the author writes their own words.
   */
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !prefillPath || !SHARED_POST_PATH.test(prefillPath) || !hydrated) return;
    prefilled.current = true;
    const link = `${window.location.origin}${prefillPath}`;
    if (body.includes(link)) return;
    mentionRef.current?.focus();
    mentionRef.current?.insertEmoji(link);
  }, [prefillPath, hydrated, body]);

  /**
   * The post's TEXT, and nothing else.
   *
   * Attachments used to be appended to it as `![name|800x600](upload://…)`
   * tokens which the server then parsed back out (`lib/postRaw.ts` +
   * `content.ts`'s compensating reconstruction — the same regex written twice,
   * in two languages). A POLL used to be appended to it too, as a
   * `[poll name="…"]` block. Both are rows in the request now (§1.12), so
   * there is nothing to build: the body is what the author typed.
   */
  const buildRaw = () => {
    const raw = mentionRef.current?.getRaw() ?? body;
    // A poll-only post still needs a body, and the question is the obvious one.
    if (!raw.trim() && pollConfig) return pollConfig.question;
    return raw;
  };

  /**
   * `null` MEANS NO TITLE (§1.12, C3).
   *
   * This used to return `crypto.randomUUID()`, because the old model required
   * every post to hang off a topic and a topic required a title — so one was
   * generated for all 55,049 of them and the rest of the codebase spent its
   * time making sure no UI ever showed it.
   */
  const getTitle = (): string | null =>
    showTitle && title.trim() ? title.trim() : null;

  const createPost = useMutation({
    mutationFn: async (data: {
      title: string | null;
      raw: string;
      anonymous: boolean;
      poll: PollConfig | null;
      dismissedLinkPreviewUrl: string | null;
    }): Promise<PostCard> => {
      if (event) {
        return createEventPost(event.id, { bodyMarkdown: data.raw, attachments: files.uploadIds });
      }
      // Addressed by SLUG (D8). The composer has one and the group id is the
      // same resource, so nothing here resolves one to the other.
      return thetaApi.createPost(groupSlug, {
        bodyMarkdown: data.raw,
        title: data.title,
        /**
         * Ordered upload ids. An attachment still uploading has no id yet, and
         * `canSubmit` already refuses to submit while any is in flight.
         *
         * THE CAST THAT USED TO BE HERE IS GONE. The file was uploaded through
         * `POST /uploads.json`, which answered a plain `number`; it goes
         * through `POST /api/v1/uploads` now and answers `EntityId<"upload">`,
         * so this is a plain read of a branded id.
         */
        attachments: files.uploadIds,
        // A POLL IS A ROW (§1.12). It used to be a `[poll …]` block smuggled
        // into the body for the server to parse back out.
        ...(data.poll ? { polls: [pollToInput(data.poll)] } : {}),
        // A REQUEST FIELD, not `<!-- theta:anonymous -->` appended to the body
        // (C2). The server answers 422 if the group forbids it, rather than
        // silently posting under the author's name.
        isAnonymous: data.anonymous,
        // A REQUEST FIELD too, for the same reason (OSO-568): the card under
        // the published post is derived from the body, so the only record of
        // "I closed that one" is the one the composer sends.
        dismissedLinkPreviewUrl: data.dismissedLinkPreviewUrl,
      });
    },
    onSuccess: (post) => {
      if (event) {
        invalidateEventDiscussion(queryClient, event.id);
      } else {
        queryClient.invalidateQueries({ queryKey: groupPostsKey(groupSlug) });
        queryClient.invalidateQueries({ queryKey: homeFeedKey });
      }
      // The page is on its way out and is not reset like the dialog, but the
      // published text must not come back as the next draft.
      if (page) {
        forgetDraft();
        setLeaving(true);
        onPosted?.(post);
        return;
      }
      files.reset();
      setTitle("");
      clearDraft();
      setShowTitle(false);
      setAnonymous(false);
      setDismissedLink(null);
      setPollConfig(null);
      setShowPollBuilder(false);
      setOpen(false);
      mentionRef.current?.clearMentions();
    },
  });

  const submitPost = (poll: PollConfig | null = pollConfig) => {
    const raw = buildRaw();
    createPost.mutate({
      title: getTitle(),
      raw,
      anonymous,
      poll,
      /**
       * ONLY IF IT IS STILL THE LINK BEING POSTED. Dismissing a card and then
       * replacing the link leaves a stale url in state — harmless, since the
       * post never matches it, but the column is meant to be a fact about the
       * post rather than a trace of how it was drafted.
       */
      dismissedLinkPreviewUrl:
        dismissedLink && findFirstUrl(raw) === dismissedLink ? dismissedLink : null,
    });
  };

  const youtubeIds = useMemo(() => extractYoutubeIdsFromText(body), [body]);

  const isUploading = files.isUploading;
  // Text, a poll, or any finished attachment alone (OSO-1189), as an edit already allowed.
  const canSubmit =
    (body.trim().length > 0 || pollConfig !== null || files.hasContent) &&
    !isUploading &&
    !createPost.isPending &&
    // The page is not reset after a post, so it must not be sent twice.
    !(page && createPost.isSuccess);

  /**
   * A render-time answer, so an opened poll builder counts even when empty:
   * what is typed into it does not re-render the composer (see
   * `hasUnsavedPoll` below), so "open" is the most that can be known here.
   */
  const hasDraft =
    body.trim().length > 0 ||
    title.trim().length > 0 ||
    files.attachments.length > 0 ||
    pollConfig !== null;
  const dirty = hasDraft || showPollBuilder;
  const draftLine = body.split("\n").find((line) => line.trim())?.trim();
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  /** The poll builder owns its own draft state, so ask it rather than
   *  mirroring it here. Called from click handlers only — the ref is current
   *  there, which a render-time read would not be (typing in the builder
   *  doesn't re-render the composer). */
  const hasUnsavedPoll = () =>
    showPollBuilder && !pollConfig && (pollBuilderRef.current?.hasUnsavedContent() ?? false);

  const resetAndClose = () => {
    if (page) {
      // The author confirmed the discard; the draft goes with it.
      forgetDraft();
      setLeaving(true);
      setConfirm(null);
      onClose?.();
      return;
    }
    // The mutation's error outlives the dialog otherwise, and reopening an
    // empty composer redrew the refusal of a post that no longer exists.
    createPost.reset();
    files.reset();
    setTitle("");
    clearDraft();
    setShowTitle(false);
    setAnonymous(false);
    setDismissedLink(null);
    setPollConfig(null);
    setShowPollBuilder(false);
    setConfirm(null);
    setOpen(false);
    mentionRef.current?.clearMentions();
  };

  // OSO-1577: read-only until verified. The gate around the box stops the
  // pointer and the keyboard; this stops the send itself, whatever called it.
  const { intercept } = useVerificationGate();
  const handleSubmit = () => {
    if (intercept()) return;
    // The poll builder is open but its content hasn't been folded into
    // pollConfig (via "Tilføj afstemning") — submitting now would silently
    // drop it, so ask first.
    if (hasUnsavedPoll()) {
      setConfirm("submit-without-poll");
      return;
    }
    submitPost();
  };

  const handleClose = () => {
    // A half-built poll counts as content: the submit button is disabled until
    // there's a body, a saved poll or an attachment, so with only the builder
    // open closing is the *only* exit — and it used to take the poll with it.
    const unsavedPoll = hasUnsavedPoll();
    if (!hasDraft && !unsavedPoll) {
      resetAndClose();
      return;
    }
    setConfirm(unsavedPoll ? "discard-post-with-poll" : "discard-post");
  };

  // The builder's own X discards just the poll — still a loss worth confirming.
  const handlePollBuilderCancel = () => {
    if (hasUnsavedPoll()) {
      setConfirm("discard-poll");
    } else {
      setShowPollBuilder(false);
    }
  };

  const handleConfirm = () => {
    switch (confirm) {
      case "discard-post":
      case "discard-post-with-poll":
        resetAndClose();
        break;
      case "discard-poll":
        setConfirm(null);
        setShowPollBuilder(false);
        break;
      case "submit-without-poll":
        setConfirm(null);
        setShowPollBuilder(false);
        submitPost(null);
        break;
    }
  };

  const confirmCopy = confirm ? CONFIRM_COPY[confirm] : null;

  /**
   * THE FORM, and the header's title and ✕ with it — hidden only on a page
   * the app's frame opened (`framed`), which draws both itself.
   */
  const form = (
    <>
      <DialogHeader className={`shrink-0 ${framed ? "native-composer:hidden" : ""}`} onClose={handleClose}>
        <DialogTitle>
          {t.createPost}
        </DialogTitle>
      </DialogHeader>

      <div className="flex-1 overflow-y-auto px-8 pt-4 pb-6">
        {currentUser && (
          <div className="flex items-center gap-3 mb-3">
            {anonymous ? (
              <>
                <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted-foreground">
                    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                    <line x1="23" y1="11" x2="17" y2="11" />
                  </svg>
                </div>
                <span className="font-semibold text-sm text-muted-foreground">
                  {t.anonymous}
                </span>
              </>
            ) : (
              <>
                <Avatar
                  url={currentUser.avatar_template?.replace(
                    "{size}",
                    "80"
                  )}
                  name={currentUser.name}
                />
                <span className="font-semibold text-sm text-foreground">
                  {currentUser.name}
                </span>
              </>
            )}
          </div>
        )}

        {showTitle && (
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label={t.titleLabel}
            placeholder={t.titlePlaceholder}
            className="w-full text-lg font-semibold text-foreground placeholder:text-subtle-foreground bg-transparent focus:outline-none mb-1"
            autoFocus
          />
        )}

        <RichTextInput
          ref={mentionRef}
          ariaLabel={t.writePost}
          value={body}
          onChange={setBody}
          placeholder={event ? t.writePost : t.whatToShare}
          kind="post"
          // The purple ring every field has when it is the one you type in (WCAG 2.4.7), inside the box so it stays off the words.
          className={`text-foreground text-content leading-relaxed ${BORDERLESS_EDITOR_RING}`}
          multiline
          minHeight={80}
          autoResize
          autoFocus={!showTitle}
          groupId={groupId}
          groupSlug={groupSlug}
          // A new event post notifies nobody yet (NP7), so `@alle` there
          // would promise a notice the write never sends.
          hideMentionAll={anonymous || event !== undefined}
          onPasteFiles={canAttach ? files.addFiles : undefined}
          onSubmit={() => {
            if (canSubmit) handleSubmit();
          }}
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
        {files.error && (
          <p className="mt-2 text-xs text-destructive">{files.error}</p>
        )}

        {/* Link preview — follows the text; removing the link removes it.
            Not for an event post, whose write has no field for the dismissal:
            its ✕ would close a card that comes back on the published post. */}
        {!event && (
          <ComposerLinkPreview
            linksDisabled={framed}
            text={body}
            dismissed={dismissedLink}
            onDismiss={setDismissedLink}
          />
        )}

        {youtubeIds.map((id) => (
          <div key={id} className="mt-3">
            {/* Click-to-play, like everywhere else the video is shown:
                the composer preview must not start playing while you
                are still writing (OSO-437), and nothing of YouTube's
                loads until you ask for it (OSO-770). */}
            <YouTubeEmbed videoId={id} />
          </div>
        ))}

        {showPollBuilder && !pollConfig && (
          <div className="mt-3">
            <PollBuilder
              ref={pollBuilderRef}
              onSave={(config) => {
                setPollConfig(config);
                setShowPollBuilder(false);
              }}
              onCancel={handlePollBuilderCancel}
            />
          </div>
        )}

        {pollConfig && (
          <div className="mt-3 border border-violet-200 dark:border-violet-800 rounded-xl bg-violet-50/50 dark:bg-violet-950/30 p-4">
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-sm font-semibold text-foreground">
                {pollConfig.question}
              </h4>
              <button
                onClick={() => {
                  setPollConfig(null);
                  setShowPollBuilder(false);
                }}
                className="w-7 h-7 rounded-full hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center text-subtle-foreground transition-colors"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="space-y-1">
              {pollConfig.options.map((opt, i) => (
                <div key={i} className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border text-sm text-foreground">
                  <div className={`w-4 h-4 rounded-${pollConfig.type === "multiple" ? "sm" : "full"} border-2 border-border-strong shrink-0`} />
                  {opt}
                </div>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-3 text-xs text-muted-foreground">
              {pollConfig.type === "multiple" && <span>{t.multipleChoice}</span>}
              {pollConfig.anonymous && <span>{t.anonymous}</span>}
            </div>
          </div>
        )}
      </div>

      <div className="px-8 pb-6 shrink-0">
        {/* Wraps: at a larger text size (OSO-1243) the icons no longer fit beside the words. */}
        <div className="flex flex-wrap items-center gap-1 mb-3 border border-border rounded-lg px-3 py-2">
          <span className="text-sm font-medium text-foreground flex-1">
            {t.addToPost}
          </span>

          {canAttach && (
            <>
              <AddAttachmentButton
                onFiles={files.addFiles}
                label={t.photoVideo}
                className="w-9 h-9 rounded-full hover:bg-havgroen-50 dark:hover:bg-gray-800 flex items-center justify-center text-havgroen-500 transition-colors"
              />

              <AddAttachmentButton
                onFiles={files.addFiles}
                accept="*/*"
                label={t.attachFile}
                className="w-9 h-9 rounded-full hover:bg-blue-50 dark:hover:bg-gray-800 flex items-center justify-center text-blue-500 transition-colors"
              >
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
              </AddAttachmentButton>
            </>
          )}

          <EmojiPicker
            groupId={groupId}
            canAdd={canAddEmojis}
            // Through the input, not `setBody` — see `insertEmoji` (OSO-805).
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
                ? `bg-primary-muted text-primary-muted-foreground ${CHOSEN_FILL}`
                : "hover:bg-muted text-muted-foreground"
            }`}
          >
            Aa{/* i18n-ignore: the formatting glyph */}
          </button>

          {!event && (
            <button
              type="button"
              onClick={() => setShowTitle(!showTitle)}
              aria-pressed={showTitle}
              className={`h-9 px-3 rounded-full text-sm font-medium transition-colors ${
                showTitle
                  ? `bg-primary-muted/50 text-primary-muted-foreground ${CHOSEN_FILL}`
                  : "hover:bg-muted text-muted-foreground"
              }`}
              title={t.addTitle}
            >
              {t.title}
            </button>
          )}

          {!pollConfig && !event && (
            <button
              type="button"
              onClick={() => setShowPollBuilder(!showPollBuilder)}
              aria-pressed={showPollBuilder}
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
                showPollBuilder
                  ? `bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300 ${CHOSEN_FILL}`
                  : "hover:bg-purple-50 dark:hover:bg-muted text-purple-500 dark:text-subtle-foreground"
              }`}
              title={t.poll}
              aria-label={t.poll}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="4" height="18" rx="1" />
                <rect x="10" y="8" width="4" height="13" rx="1" />
                <rect x="17" y="5" width="4" height="16" rx="1" />
              </svg>
            </button>
          )}

          {allowAnonymous && (
            <button
              type="button"
              onClick={() => setAnonymous(!anonymous)}
              aria-pressed={anonymous}
              className={`h-9 px-3 rounded-full text-sm font-medium transition-colors ${
                anonymous
                  ? `bg-foreground text-background ${CHOSEN_FILL}`
                  : "hover:bg-muted text-muted-foreground"
              }`}
              title={t.postAnonymously}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="inline-block mr-1 -mt-0.5">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <line x1="23" y1="11" x2="17" y2="11" />
              </svg>
              {t.anonymous}
            </button>
          )}
        </div>

        {/* THE SERVER'S REFUSAL, WHICH THIS COMPOSER USED TO SWALLOW.
            There was no `isError` branch anywhere in the file: a post
            the server rejected left the dialog open with the button
            back on "Opret opslag" and nothing said why (OSO-443).
            `errorText` prefers the per-field messages, because for a
            422 the envelope's own is "Ugyldige felter." */}
        {createPost.isError && (
          <p role="alert" className="text-sm text-destructive bg-destructive-muted rounded-lg px-3 py-2">
            {errorText(createPost.error, t.createFailed)}
          </p>
        )}

        <SubmitTooltip label={t.publish} className="relative w-full">
          <button
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="w-full py-2.5 rounded-lg text-sm font-semibold transition-colors bg-primary-solid text-primary-solid-foreground hover:bg-primary-solid-hover disabled:bg-gray-200 dark:disabled:bg-gray-700 disabled:text-subtle-foreground disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {/* THE DISABLED BUTTON SAYS WHY (OSO-578). After OSO-490
                it is only ever the UPLOAD that holds it — a transcode
                runs after the post exists and disables nothing — so a
                button that just went grey read as "waiting for the
                video to be processed", which is the wait it is
                explicitly not waiting for. */}
            {createPost.isPending
              ? t.creating
              : isUploading
                ? t.uploading
                : t.publish}
          </button>
        </SubmitTooltip>
      </div>
    </>
  );

  // Every "you're about to lose this" confirmation, in one dialog.
  const confirmDialog = confirmCopy && (
    <ConfirmDialog
      open
      title={t[confirmCopy.title]}
      description={t[confirmCopy.description]}
      confirmLabel={t[confirmCopy.confirmLabel]}
      cancelLabel={t.keepEditing}
      onConfirm={handleConfirm}
      onCancel={() => setConfirm(null)}
    />
  );

  if (page) {
    return (
      <div className="h-dvh max-w-lg mx-auto flex flex-col bg-surface">
        {form}
        {confirmDialog}
      </div>
    );
  }

  return (
    <>
      {/* OSO-1577: read-only until verified. The box looks as it always does; using it opens the sheet. */}
      <VerificationGate>
      {renderTrigger ? (
        renderTrigger({
          openWith: (text, handed) => {
            const extra = text?.trim();
            if (extra) setBody(body.trim() ? `${body}\n\n${extra}` : extra);
            if (handed?.length) files.addFiles(handed);
            setOpen(true);
          },
          draftLine,
        })
      ) : (
        <button
          onClick={() => setOpen(true)}
          className="w-full flex items-center gap-3 bg-surface rounded-card border border-border p-4 text-left text-subtle-foreground text-sm hover:border-border-strong transition-colors"
        >
          {/* "Write new", the same pen on paper as "Ny besked" in the header. */}
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
          </svg>
          {event ? t.eventPrompt : t.newPostInGroup}
        </button>
      )}
      </VerificationGate>

      {/*
        Modal — the shared `Dialog`, not a hand-rolled overlay. What that buys,
        and what this used to be missing (OSO-402): `role="dialog"`, an
        accessible name, focus moved into the write field on open, a focus trap
        while it is open, focus handed back to the trigger on close, and
        Escape-to-close — which routes through `handleClose` like every other
        exit, so it asks before dropping a half-written post rather than
        binning it.

        Still portalled to `document.body`: `position: fixed` is relative to
        the nearest transformed ancestor, and the composer sits inside the
        group page's own layout.
      */}
      {open &&
        createPortal(
          <Dialog
            open
            onClose={handleClose}
            className="max-w-lg"
          >
            {form}
            {/* Inside the composer, so it becomes the composer's next step
                with a ‹ back to the post (ui/Dialog), not a dialog over it. */}
            {confirmDialog}
          </Dialog>,
          document.body
        )}
    </>
  );
}
