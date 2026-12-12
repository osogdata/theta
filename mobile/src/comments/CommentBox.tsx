import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Pressable, Text as RNText, StyleSheet } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";

import { findFirstUrl, sameLinkTarget } from "../../../next-app/lib/linkDetect";
import { normalizeAltText } from "../../../next-app/lib/altText";
import { describedKind, type AttachmentInput, type Draft } from "../dm/attachments";
import { Composer, type ComposerHandle } from "../dm/Composer";
import { EmojiPickerSheet } from "../dm/EmojiPickerSheet";
import { useApi } from "../dm/hooks";
import type { Theme } from "../ui/theme";
import { authorLabel } from "../post/Author";
import { commentText } from "../post/CommentRow";
import type { Attachment, CardComment, GroupSummary, UserSummary } from "../post/types";
import { interFace, Text } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import { useDebounced } from "../group/ui";
import { FormatRow } from "../compose/RichField";
import { markdownSpans } from "../compose/MarkdownSpans";
import { applyMarkdown, continueList, type MarkdownTool } from "../compose/markdownTools";
import { attachmentDraft, blockMentions, ComposerLinkPreview, EmojiPreview, MentionSuggestions, useMentionTyping } from "./ComposerParts";
import { getDraft, setDraft } from "./drafts";
import { serverMessage, useThreadWrites } from "./hooks";
import { fromMarkdown, keptMentions, mentionLabels, mentionRuns, toMarkdown, type Mention } from "./mentions";
import { markdownToBlocks } from "../compose/richMarkdown";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/comments";
import common from "../i18n/messages/common";
import compose from "../i18n/messages/compose";
import { Ionicons } from "../ui/icons";
import { useToast } from "../ui/Toast";
import { useConfirm } from "../ui/confirm";
import { ApiError } from "../dm/transport";
import { errorCode } from "../auth/http";
import { allowNamedComments, isOwnAnonymousPost, mayCommentNamed } from "../../../next-app/lib/ownAnonymousPost";
import anonymousAuthor from "../../../next-app/lib/i18n/messages/cAnonymousAuthor";

export type CommentBoxHandle = { focus: () => void };

/** What the box is doing besides a new comment: answering one, or editing one. */
export type BoxTarget = { kind: "reply" | "edit"; comment: CardComment } | null;

type Props = {
  post: { id: number; group: GroupSummary; isAnonymous: boolean; can: { edit: boolean } };
  /**
   * The group allows anonymous posts (`Group.allowAnonymousPosts`) — the web shows the toggle then.
   * `undefined` while the group is still loading.
   */
  allowAnonymous: boolean | undefined;
  /**
   * The GROUPLESS event the post is in (OSO-1643): its discussion is filed
   * under a hidden group nobody may read, so files go under the event, @
   * names the event's people, and there is no group emoji.
   */
  grouplessEventId?: number;
  /**
   * A "Nyheder fra Theta" post (OSO-2326), under a hidden group nobody is a
   * member of: files go under the blog's own scope, and there are no group
   * members to @ and no group emoji.
   */
  thetaNews?: boolean;
  me: UserSummary | null;
  selfId: number | null;
  target: BoxTarget;
  onTargetDone: () => void;
  /** The comment landed: the screen scrolls to it. */
  onSent: (commentId: number) => void;
  /** The field took focus. */
  onFocus?: () => void;
  bottomInset: number;
  t: Theme;
};

/**
 * THE POST SCREEN'S COMMENT BOX — the web's PostCommentForm / CommentComposer
 * / CommentEditor in one native box (spec §1 Writing, "full web parity"):
 * text with @-mentions of group members (drawn as chips, sent as `@[id]`),
 * emoji incl. the group's own (`:shortcode:` in the field, its picture over it: `EmojiPreview`), several attachments incl. files
 * (the DM composer's tray and attach panel), "Kommenter anonymt" where the
 * group allows it, the link-preview card with its ✕, a draft per post, "Svar"
 * (the parent's author tagged, the reply posted to the comment) and editing
 * your own comment in place of writing a new one.
 *
 * FORMATTING (OSO-1592) is asked for: "Formatering" under the "+" puts the
 * post composer's row over the field until the comment is sent, new, reply or
 * edit alike. The field is a plain TextInput, so the row writes markdown at
 * the selection and the field draws it as it will look, which is the post
 * composer's own field in a binary without the rich-text box
 * (src/compose/RichField.tsx `useMarkdownBox`). What is sent is that markdown.
 */
export const CommentBox = forwardRef<CommentBoxHandle, Props>(function CommentBox({ post, allowAnonymous, grouplessEventId, thetaNews = false, me, selfId, target, onTargetDone, onSent, onFocus, bottomInset, t }, ref) {
  const locale = useLocale();
  const tm = useT(m);
  const tc = useT(common);
  const tp = useT(compose);
  const api = useApi();
  const toast = useToast();
  const writes = useThreadWrites(post.id, me);
  const composer = useRef<ComposerHandle>(null);
  const saved = useRef(getDraft(post.id));
  const [text, setText] = useState(saved.current?.text ?? "");
  const textRef = useRef(text);
  textRef.current = text;
  const [mentions, setMentions] = useState<Mention[]>(saved.current?.mentions ?? []);
  const [sel, setSel] = useState({ start: text.length, end: text.length });
  const caret = sel.end;
  const setCaret = (at: number) => setSel({ start: at, end: at });
  const [formatting, setFormatting] = useState(false);
  /**
   * OSO-1663: on the reader's own anonymous post a comment or a reply is
   * anonymous unless they turn it off, and turning it off asks first. Until
   * the group has loaded, their post being anonymous stands in for its
   * setting; a group known to refuse them, or a `422 anonymousNotAllowed`
   * (`refused`), takes the switch away. Seeded at mount, which waits for the
   * post and its `can` (the screen draws the box only with them).
   */
  const own = isOwnAnonymousPost(post);
  const ta = useT(anonymousAuthor);
  const { confirm } = useConfirm();
  const [refused, setRefused] = useState(false);
  const allowed = !refused && (allowAnonymous ?? own);
  const byDefault = own && allowed;
  // The author where anonymity is not to be had: the box says the comment
  // carries their name, and the first send under the post asks (this session).
  const named = own && !allowed;
  const [anonymousChoice, setAnonymous] = useState(byDefault);
  // What the box is: never anonymous where the group (now known) takes none.
  const anonymous = anonymousChoice && allowed;
  const toggleAnonymous = () => {
    if (anonymous && byDefault) confirm(ta.nameTitle, ta.nameBody, ta.nameConfirm, () => setAnonymous(false), false);
    else setAnonymous(!anonymous);
  };
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [emoji, setEmoji] = useState(false);
  const [seed, setSeed] = useState<Draft[] | undefined>(undefined);
  const [loadingEdit, setLoadingEdit] = useState(false);
  const editing = target?.kind === "edit" ? target.comment : null;
  const replyTo = target?.kind === "reply" ? target.comment : null;
  // One send at a time: the box keeps everything until it has landed.
  const [sending, setSending] = useState(false);
  // What the box is doing NOW, for an answer that lands after the reader moved on.
  const targetNow = useRef<BoxTarget>(target);
  targetNow.current = target;

  useImperativeHandle(ref, () => ({ focus: () => composer.current?.focus() }));

  const typing = useMentionTyping();
  const change = (next: string, nextMentions = mentions) => {
    setText(next);
    const kept = keptMentions(next, nextMentions);
    setMentions(kept);
    setError(null);
    // An edit is not a draft: the draft is the new comment waiting underneath.
    if (!editing) setDraft(post.id, next, kept);
  };

  /**
   * The composer as it was before an edit took it over — the new comment's
   * text, mentions and already-uploaded tray — given back when the edit ends,
   * however it ends: saved, cancelled, or another comment's "Svar"/"Redigér".
   */
  const stash = useRef<{ text: string; mentions: Mention[]; drafts: Draft[]; dismissed: string | null } | null>(null);
  const mentionsRef = useRef(mentions);
  mentionsRef.current = mentions;

  useEffect(() => {
    let base = textRef.current;
    if (stash.current && !editing) {
      const back = stash.current;
      stash.current = null;
      setText(back.text);
      setMentions(back.mentions);
      setDismissed(back.dismissed);
      // An upload still running when the edit began reported to a tray that was not there: offer it again.
      setSeed(back.drafts.map((d) => (d.uploadId === null ? { ...d, failed: true } : d)));
      base = back.text;
    }

    // "Redigér": the stored markdown (a comment row does not carry it), its
    // mentions as chips again, its attachments in the tray.
    if (editing) {
      // Editing one comment after another keeps the first stash: that is the composer to go back to.
      stash.current ??= { text: textRef.current, mentions: mentionsRef.current, drafts: composer.current?.drafts() ?? [], dismissed };
      setText("");
      setMentions([]);
      // The card its author already said no to stays gone, and a ✕ while editing is saved (OSO-898).
      setDismissed(editing.dismissedLinkPreviewUrl ?? null);
      setSeed([]);
      let live = true;
      setLoadingEdit(true);
      writes
        .source(editing.id)
        .then((doc) => {
          if (!live) return;
          const labels = mentionLabels(editing.bodyHtml);
          for (const [id, name] of blockMentions(editing.bodyBlocks)) labels.set(id, name);
          const back = fromMarkdown(doc.bodyMarkdown ?? "", labels);
          setText(back.text);
          setMentions(back.mentions);
          setSeed(doc.attachments.map(attachmentDraft));
          composer.current?.focus();
        })
        .catch(() => live && setError(tm.loadFailed))
        .finally(() => live && setLoadingEdit(false));
      return () => {
        live = false;
      };
    }

    // "Svar": the author's @-tag in an EMPTY box (the web's OSO-596 rule) —
    // never an anonymous comment's, a deleted account's or your own.
    if (replyTo) {
      const a = replyTo.author;
      if (a?.name && !replyTo.isAnonymous && a.id !== selfId && !base.trim()) {
        setText(`@${a.name} `);
        setMentions([{ id: a.id, name: a.name }]);
      }
      // A reply starts as a new comment does (the web's fresh reply box).
      setAnonymous(byDefault);
      composer.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per target
  }, [target]);

  /** ✕ on the bar, or a saved edit: the effect above puts the composer back. */
  const endTarget = () => {
    setError(null);
    // The row is for the comment it was asked for: with it, the row goes.
    setFormatting(false);
    onTargetDone();
  };

  /**
   * THE SEND (the composer holds on to everything: `holdOnSend`). While it is
   * in flight the box keeps the text, mentions, tray, "Anonymt" and the reply
   * or edit — the button is off, typing is not. Landed: the box empties (and
   * with it the post's draft). Refused: nothing moves; the server's words
   * under the box. The draft, saved as the reader types and cleared only on
   * success, is what survives the app being killed mid-send.
   */
  /**
   * Through the author's question first, where their name is about to go on
   * it (OSO-1663). `sending` is not set while it asks, so the Composer's own
   * guard would let a second tap through: `asking` stops a second alert, and
   * an answer that arrives with a send already out does nothing.
   */
  const asking = useRef(false);
  const sendingNow = useRef(sending);
  sendingNow.current = sending;
  const onSend = (body: string, uploads: AttachmentInput[], drafts: Draft[]) => {
    if (asking.current) return;
    if (named && !editing && !mayCommentNamed(post.id)) {
      asking.current = true;
      confirm(ta.nameTitle, ta.nameBody, ta.nameConfirm, () => {
        asking.current = false;
        if (sendingNow.current) return;
        allowNamedComments(post.id);
        send(body, uploads, drafts);
      }, false, () => {
        asking.current = false;
      });
      return;
    }
    send(body, uploads, drafts);
  };

  const send = (body: string, uploads: AttachmentInput[], drafts: Draft[]) => {
    const markdown = toMarkdown(body, mentions);
    const was = target;
    const still = () => targetNow.current === was;
    const failed = (fallback: string) => (e: unknown) => {
      setSending(false);
      setError(serverMessage(e, fallback));
    };
    setError(null);
    setSending(true);
    const link = findFirstUrl(markdown);
    // Only when it is still the link being sent (the web's PostComposer rule).
    const dismissedLinkPreviewUrl = dismissed && link && sameLinkTarget(link, dismissed) ? dismissed : null;
    if (editing) {
      // An untouched dismissal is left out — absent leaves it on the server. Sent as is, it could clear a
      // ✕ on a card whose link is no longer the first (a YouTube link added before it).
      const untouched = dismissed === (editing.dismissedLinkPreviewUrl ?? null);
      writes.edit(editing.id, markdown, uploads, untouched ? undefined : dismissedLinkPreviewUrl).then((updated) => {
        setSending(false);
        // The edit brought in one of the group's flagged words and is held (OSO-1535).
        if (updated.isHidden && !editing.isHidden) toast(tm.heldAfterEdit);
        if (still()) endTarget();
      }, failed(tm.saveFailed));
      return;
    }
    writes
      .create({
        bodyMarkdown: markdown,
        displayText: body,
        bodyBlocks: markdownToBlocks(markdown, new Map(mentions.map((m) => [String(m.id), m.full ?? m.name]))),
        uploads,
        attachments: drafts.map(draftAttachment),
        isAnonymous: anonymous,
        ownAnonymousPost: own,
        dismissedLinkPreviewUrl,
        postedTo: replyTo?.id ?? post.id,
      })
      .then((newId) => {
        setSending(false);
        const typed = { text: textRef.current, mentions: mentionsRef.current };
        composer.current?.clear();
        // Typed on during "Sender…": that stays, as the next comment's start.
        if (typed.text.trim() !== body) change(typed.text, typed.mentions);
        setDismissed(null);
        // Not under an edit or a reply begun while this one was on its way.
        if (still()) setFormatting(false);
        if (replyTo && still()) onTargetDone();
        // The next one starts as a new one does, as on the web (OSO-1663).
        if (still()) setAnonymous(byDefault);
        onSent(newId);
      }, (e: unknown) => {
        // The group stopped taking anonymous comments since: the switch goes
        // off and away, the text stays, and the box's line says the next one
        // carries the name, which the send asks about first (OSO-1663).
        if (own && e instanceof ApiError && errorCode(e.body) === "anonymousNotAllowed") {
          setRefused(true);
          setSending(false);
          return;
        }
        failed(tm.sendFailed)(e);
      });
  };

  const pickMention = (next: { text: string; caret: number; mentions: Mention[] }) => {
    setCaret(next.caret);
    change(next.text, next.mentions);
  };

  const insertEmoji = (e: { emoji: string; url: string | null }) => {
    const ins = e.url ? `:${e.emoji}:` : e.emoji;
    const at = Math.min(caret, text.length);
    change(text.slice(0, at) + ins + text.slice(at));
    setCaret(at + ins.length);
    // The keyboard comes back as the drawer goes (`keepsCaret`).
    setEmoji(false);
  };

  /** A tool of the row: its markdown at the selection, the keyboard back for what comes next. */
  const format = (tool: MarkdownTool) => {
    const next = applyMarkdown(text, { start: Math.min(sel.start, text.length), end: Math.min(sel.end, text.length) }, tool, tp.linkText);
    change(next.text);
    setSel(next.sel);
    composer.current?.focus();
    composer.current?.select(next.sel.start, next.sel.end);
  };

  const url = useDebounced(findFirstUrl(text), 600);
  const showPreview = !!url && !sameLinkTarget(url, dismissed);

  const bar = editing
    ? { icon: "pencil" as const, title: loadingEdit ? tm.loadingComment : tm.editingComment, body: commentText(editing) }
    : replyTo
      ? { icon: "arrow-undo" as const, title: tm.replyingTo(authorLabel(replyTo, selfId, locale).name), body: commentText(replyTo) }
      : null;

  return (
    <>
      <Composer
        ref={composer}
        t={t}
        bottomInset={bottomInset}
        replyTo={null}
        editing={null}
        bar={bar}
        onCancel={endTarget}
        onSend={onSend}
        onFocus={onFocus}
        onUpload={async (d, onProgress, signal) =>
          (thetaNews
            ? await api.uploadToThetaNews(d, onProgress, signal)
            : grouplessEventId !== undefined
              ? await api.uploadToEvent(grouplessEventId, d, onProgress, signal)
              : await api.uploadToGroup(post.group.id, d, onProgress, signal)
          ).id
        }
        seedDrafts={seed}
        holdOnSend
        sending={sending}
        text={text}
        onChangeText={(s) => {
          // With the row: Enter in a list item starts the next one, as in the post composer (OSO-1291).
          const list = formatting && sel.start === sel.end ? continueList(text, s, sel.end) : null;
          const typed = typing(text, list?.text ?? s, mentions);
          change(typed.text, typed.mentions);
          if (list) {
            setCaret(list.caret);
            composer.current?.select(list.caret, list.caret);
          }
        }}
        onSelectionChange={(end, start) => setSel({ start, end })}
        runs={
          formatting
            ? markdownSpans(text, mentions, t, 16)
            : mentionRuns(text, mentions).map((r, i) => (
                <RNText key={i} style={r.mention ? [{ color: t.primary }, interFace("500")] : undefined}>
                  {r.text}
                </RNText>
              ))
        }
        placeholder={editing ? tm.editComment : replyTo ? tm.writeReplyDots : anonymous ? tm.commentAnonymouslyDots : tm.writeCommentDots}
        inputLabel={editing ? tm.editComment : replyTo ? tm.writeReply : tm.writeComment}
        sendLabel={editing ? tm.saveChanges : replyTo ? tm.sendReply : tm.sendComment}
        above={
          <>
            {sending && (
              <LiveText style={[styles.error, { color: t.muted }]}>
                {tc.sending}
              </LiveText>
            )}
            {!!error && (
              <LiveText style={[styles.error, { color: t.danger }]} accessibilityRole="alert">
                {error}
              </LiveText>
            )}
            {byDefault && anonymous && !editing && (
              <Text style={[styles.hint, { color: t.muted }]}>{ta.writingAnonymously}</Text>
            )}
            {named && !editing &&
              (refused ? (
                // The answer to the send: said out loud.
                <LiveText style={[styles.hint, { color: t.muted }]} accessibilityRole="alert">
                  {ta.anonymousRefused}
                </LiveText>
              ) : (
                <Text style={[styles.hint, { color: t.muted }]}>{ta.anonymousRefused}</Text>
              ))}
            {!thetaNews && <MentionSuggestions groupId={grouplessEventId !== undefined ? { eventId: grouplessEventId } : post.group.id} text={text} caret={caret} mentions={mentions} t={t} onPick={pickMention} />}
            {showPreview && <ComposerLinkPreview url={url} t={t} onDismiss={() => setDismissed(url)} />}
            {grouplessEventId === undefined && !thetaNews && <EmojiPreview groupId={post.group.id} text={text} t={t} />}
          </>
        }
        tools={
          formatting && (
            <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut.duration(150)}>
              <FormatRow t={t} onPress={format} />
            </Animated.View>
          )
        }
        onEmoji={() => setEmoji(true)}
        onFormat={() => {
          setFormatting((on) => !on);
          // The panel stood where the keyboard was: back to writing.
          composer.current?.focus();
        }}
        extra={
          allowed &&
          !editing && (
            <Pressable
              onPress={toggleAnonymous}
              style={[styles.icon, anonymous && { backgroundColor: t.anonBg, borderRadius: 19 }]}
              hitSlop={4}
              accessibilityRole="switch"
              accessibilityState={{ checked: anonymous }}
              accessibilityLabel={tm.commentAnonymously}
              accessibilityHint={byDefault && anonymous ? ta.writingAnonymously : undefined}
            >
              <Ionicons name="person-remove-outline" size={21} color={anonymous ? t.anon : t.muted} />
            </Pressable>
          )
        }
      />
      <EmojiPickerSheet open={emoji} t={t} groups={grouplessEventId !== undefined || thetaNews ? [] : [post.group]} keepsCaret refocus={() => composer.current?.focus()} onPick={insertEmoji} onClose={() => setEmoji(false)} />
    </>
  );
});

/** The placeholder row's picture of a tray item until the server's attachment arrives. */
let localSeq = 0;
function draftAttachment(d: Draft, position: number): Attachment {
  const id = -++localSeq;
  return {
    id: id as Attachment["id"],
    uploadId: d.uploadId as Attachment["uploadId"],
    kind: d.isImage ? "image" : d.isVideo ? "video" : "file",
    position,
    status: d.isVideo ? "processing" : "ready",
    url: d.uri,
    renditions: null,
    posterUrl: null,
    hlsUrl: null,
    durationSeconds: null,
    waveform: null,
    unplayable: false,
    filename: d.name,
    contentType: d.type,
    filesize: 0,
    width: null,
    height: null,
    altText: describedKind(d) ? normalizeAltText(d.altText) : null,
  };
}

const styles = StyleSheet.create({
  error: { fontSize: 13, paddingHorizontal: 6, paddingBottom: 6 },
  hint: { fontSize: 13, paddingHorizontal: 6, paddingBottom: 6 },
  icon: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
});
