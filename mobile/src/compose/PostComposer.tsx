import { useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { router, useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { findFirstUrl, sameLinkTarget } from "../../../next-app/lib/linkDetect";
import { attachmentDraft, blockMentions, ComposerLinkPreview } from "../comments/ComposerParts";
import { getDraft, setDraft } from "../comments/drafts";
import { isGone, serverMessage } from "../comments/hooks";
import { grouplessEventOf } from "../events/discussion";
import { keptMentions, mentionLabels, toMarkdown } from "../comments/mentions";
import { FIXTURES } from "../config";
import { draftsFromShared, pickFiles, pickPhotos, takePhoto } from "../dm/attachments";
import { useSharedFor } from "../share/incoming";
import { Avatar } from "../ui/Avatar";
import { EmojiPickerSheet, type PickedEmoji } from "../dm/EmojiPickerSheet";
import { useApi } from "../dm/hooks";
import { ComposerScroll, StickyComposer, useKeyboardHeight } from "../dm/keyboard";
import { useTheme, type Theme } from "../ui/theme";
import { Button } from "../ui/Button";
import { newIdempotencyKey } from "../dm/transport";
import { groupKey, useGroup, type PostPage } from "../group/hooks";
import { useDebounced } from "../group/ui";
import { patchPostEverywhere } from "../post/hooks";
import type { Group, GroupSummary, Post, UserSummary } from "../post/types";
import { hrefFor } from "../shell/routes";
import { useShell } from "../shell/Shell";
import { Text, TextInput } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import { fieldOf, useRichField } from "./RichField";
import type { Rich } from "./richMarkdown";
import { useActionSheet } from "../ui/ActionSheet";
import { useToast } from "../ui/Toast";
import { AttachmentGrid, useUploads } from "./Attachments";
import { advancedIssue, emptyPoll, filledOptions, hasContent, pollToInput, type PollDraft } from "./poll";
import { PollBuilder } from "./PollBuilder";
import { useT } from "../i18n";
import m from "../i18n/messages/compose";
import common from "../i18n/messages/common";
import { Ionicons } from "../ui/icons";
import { LoadingScreen } from "../ui/Loading";
import { HeaderStart, pullBearing } from "../ui/HeaderButtons";
import { usePageColor } from "../shell/sides";

const TOOLBAR_H = 52;
/** Slå op under the tools: 44 tall, 4 above, 8 below. */
const SUBMIT_H = 56;
/** The formatting row above the tools (OSO-1226, `FORMAT_TOOLS`). */
const FORMAT_H = 40;
const NO_AVATAR = { small: "", medium: "", large: "" };

/**
 * THE POST COMPOSER (spec 2026-09-25 §2.8) — the web's PostComposer and
 * PostEditor (next-app/components/PostComposer.tsx, PostEditor.tsx; pages
 * next-app/app/grupper/[slug]/skriv and …/opslag/[id]/rediger), native, in
 * the full-screen modal `openComposer` opens (app/skriv.tsx).
 *
 * This part loads what the form needs — the group for a new post, the post's
 * markdown for an edit — and says so when it cannot; `ComposerForm` is the rest.
 */
export function PostComposer({ slug, postId, share }: { slug: string; postId?: number; /** Opened by "Del i Theta" (OSO-1585): which share is this composer's. */ share?: string }) {
  const t = useTheme();
  // A white page: the side strips sideways are white too (src/shell/sides.tsx).
  usePageColor(t.bg);
  const tm = useT(m);
  const tc = useT(common);
  const api = useApi();
  const navigation = useNavigation();
  const edit = postId !== undefined;
  const group = useGroup(edit ? undefined : slug);
  const post = useQuery({
    queryKey: ["compose", "post", postId],
    queryFn: async () => (await api.post(postId!)).data,
    enabled: edit,
    // An edit starts from the stored text as it is now, never a cached copy.
    gcTime: 0,
    retry: (n, e) => !isGone(e) && n < 2,
  });

  // A groupless event's post (OSO-1643) is left for its event, never the host group.
  const discussionOf = post.data ? grouplessEventOf(post.data) : null;
  const eventPath = discussionOf !== null ? `/begivenheder/${discussionOf}` : null;
  useLayoutEffect(() => {
    navigation.setOptions({
      title: edit ? tm.editPost : tm.createPost,
      headerLeft: () => (
        <HeaderStart>
          <Pressable onPress={() => (navigation.canGoBack() ? navigation.goBack() : leaveComposer(eventPath ?? slug))} hitSlop={12} accessibilityRole="button" accessibilityLabel={tc.close}>
            {/* The ✕'s stroke starts 128 of 512 into its 26pt box: that room is pulled out of sight. */}
            <Ionicons name="close" size={26} color={t.text} style={pullBearing(6)} />
          </Pressable>
        </HeaderStart>
      ),
    });
  }, [navigation, edit, t, slug, tm, tc, eventPath]);

  const q = edit ? post : group;
  if (q.isPending) return <LoadingScreen background={t.bg} />;
  // The rediger page's words (next-app/app/grupper/[slug]/opslag/[id]/rediger/page.tsx).
  const problem = q.isError
    ? isGone(q.error)
      ? edit
        ? tm.postGone
        : tm.groupGone
      : edit
        ? tm.postLoadFailed
        : tm.groupLoadFailed
    : edit && (!post.data?.can.edit || post.data.bodyMarkdown == null)
      ? tm.cannotEdit
      : null;
  if (problem || !q.data) {
    return (
      <View style={[styles.center, { backgroundColor: t.bg }]}>
        <Text style={{ color: t.muted, textAlign: "center" }}>{problem}</Text>
        {q.isError && !isGone(q.error) && (
          <Pressable onPress={() => void q.refetch()} style={[styles.retry, { borderColor: t.border }]} accessibilityRole="button">
            <Text style={{ color: t.text, fontWeight: "500" }}>{tc.tryAgain}</Text>
          </Pressable>
        )}
      </View>
    );
  }
  return edit ? <ComposerForm slug={slug} group={post.data!.group} post={post.data!} /> : <ComposerForm slug={slug} group={group.data!} share={share} />;
}

/**
 * The form. A new post: the author row (with "Anonym" where the group allows
 * it), an optional title, the body with @-mentions and emoji, attachments,
 * the first link's preview, a poll; kept as a draft per group while typed. An
 * edit: the body and the attachments only (the web's PostEditor), no draft.
 */
function ComposerForm({ slug, group, post, share }: { slug: string; group: GroupSummary & Partial<Pick<Group, "allowAnonymousPosts" | "can">>; post?: Post; share?: string }) {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const sheet = useActionSheet();
  const toast = useToast();
  const api = useApi();
  const qc = useQueryClient();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const shell = useShell();
  const edit = !!post;
  const draftKey = `post:${slug}`;
  // A groupless event's post (OSO-1643): its group is a hidden host nobody may ask about, so
  // files go up in the event's scope, @ offers its people, and no group emoji or name shows.
  const eventId = post ? grouplessEventOf(post) : null;

  // What the form opens on: the stored post (its mentions as chips again), or this group's draft.
  const [start] = useState((): { body: Rich; title: string } => {
    if (post) {
      const labels = mentionLabels(post.bodyHtml);
      for (const [id, name] of blockMentions(post.bodyBlocks)) labels.set(id, name);
      return { body: fieldOf(post.bodyMarkdown ?? "", labels), title: "" };
    }
    const saved = getDraft(draftKey);
    return { body: { text: saved?.text ?? "", mentions: saved?.mentions ?? [], ...(saved?.labels ? { labels: saved.labels } : {}) }, title: saved?.title ?? "" };
  });
  const [body, setBody] = useState<Rich>(start.body);
  const { text, mentions } = body;
  const [title, setTitle] = useState(start.title);
  const [showTitle, setShowTitle] = useState(!!start.title);
  const [anonymous, setAnonymous] = useState(post?.isAnonymous ?? false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [poll, setPoll] = useState<PollDraft | null>(null);
  const [pollDraft, setPollDraft] = useState<PollDraft>(emptyPoll);
  const [pollOpen, setPollOpen] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [closing, setClosing] = useState(false);
  const uploads = useUploads((d, onProgress, signal) => (eventId !== null ? api.uploadToEvent(eventId, d, onProgress, signal) : api.uploadToGroup(group.id, d, onProgress, signal)), () => (post?.attachments ?? []).map(attachmentDraft));
  const [startAttachments] = useState(() => uploads.drafts.map((d) => d.key).join());
  // Shared from another app to this group (OSO-1585): attached, uploading, as a pick.
  // Only the composer that share opened: another for the same group may be up underneath.
  useSharedFor(post || !share ? undefined : `post:${slug}:${share}`, (files) => void uploads.add(() => draftsFromShared(files)));
  /**
   * THE KEY IS BOUND TO THE PAYLOAD (D13): pressing "Slå op" again, unchanged,
   * after an answer that never came is replayed by the server, not posted
   * twice. A changed post is another act — the server hashes the body with the
   * key and would answer 409 — so it gets a fresh key. Trade-off, decided: a
   * lost answer followed by an edit can post twice (rare, visible, deletable),
   * where one key per session locked the composer in 409s for good.
   */
  const sentWith = useRef<{ key: string; payload: string } | null>(null);
  // Set synchronously: two quick taps on "Slå op" land in the same render.
  const inFlight = useRef(false);

  const me: UserSummary | null = shell.me
    ? { id: shell.me.id as UserSummary["id"], name: shell.me.name, avatar: shell.me.avatar ?? NO_AVATAR, isBot: false, nameVerified: !!shell.me.verifiedName }
    : FIXTURES
      ? { id: 1 as UserSummary["id"], name: "Jakob Ørum", avatar: NO_AVATAR, isBot: false, nameVerified: false } // i18n-ignore: a fixture person's name
      : null;

  // The server refuses @alle on an anonymous post: while anonymous it is plain text.
  const sentMentions = anonymous ? mentions.filter((m) => m.id !== "alle") : mentions;

  /** A new post's text and title, kept per group as they are typed (not an edit's). */
  const keep = (b: Rich, nextTitle: string) => {
    if (!edit) setDraft(draftKey, b.text, b.mentions, nextTitle, b.labels);
  };
  const change = (next: Rich) => {
    const kept = { ...next, mentions: keptMentions(next.text, next.mentions) };
    setBody(kept);
    setError(null);
    keep(kept, showTitle ? title : "");
  };
  const changeTitle = (next: string) => {
    setTitle(next);
    keep(body, next);
  };
  const toggleTitle = () => {
    setShowTitle(!showTitle);
    keep(body, showTitle ? "" : title);
  };

  const mentionAll = !edit && !anonymous && group.can?.moderate === true;
  /**
   * The body, with the formatting row (OSO-1226) and the mention suggestions,
   * which sit over the keyboard: a rich-text box where the app has one
   * (OSO-1297), the markdown before. Either way it is markdown that is kept and sent.
   */
  const field = useRichField({
    value: body,
    onChange: change,
    label: edit ? tm.editThePost : tm.writePost,
    placeholder: edit ? tm.writeYourPost : tm.whatToShare,
    groupId: eventId !== null ? { eventId } : group.id,
    allowAll: mentionAll,
    noAll: anonymous,
    size: 17,
    lineHeight: 24,
    minHeight: 120,
    autoFocus: !showTitle,
    style: styles.body,
    rowStyle: styles.formatBar,
    toolHeight: FORMAT_H,
  });
  const insertEmoji = (e: PickedEmoji) => {
    field.insert(e.url ? `:${e.emoji}:` : e.emoji);
    // The keyboard comes back as the drawer goes (`keepsCaret`).
    setEmoji(false);
  };

  const url = useDebounced(edit ? null : findFirstUrl(text), 600);
  const showPreview = !!url && !sameLinkTarget(url, dismissed);

  const hasText = text.trim().length > 0;
  const blocked = uploads.uploading || uploads.failed || sending;
  // The web's rule: text, a poll or any attachment (OSO-1189: a new post may be only attachments).
  const canSubmit = (hasText || poll !== null || uploads.drafts.length > 0) && !blocked;
  const unsavedPoll = !poll && hasContent(pollDraft);
  const dirty = edit
    ? text !== start.body.text || uploads.drafts.map((d) => d.key).join() !== startAttachments
    : hasText || (showTitle && !!title.trim()) || uploads.drafts.length > 0 || poll !== null || unsavedPoll;

  const send = async (withPoll: PollDraft | null) => {
    if (inFlight.current) return;
    inFlight.current = true;
    // The rich-text box's markdown has its tokens already (`toMarkdown` leaves it be). Its @alle chip
    // turns to text when the post turns anonymous; made so here too, in case the box has not caught up.
    const written = toMarkdown(text.trim(), sentMentions);
    const typed = anonymous ? written.replace(/@\[alle\]/g, "@alle") : written;
    setError(null);
    setSending(true);
    try {
      if (post) {
        const res = await api.updatePost(post.id, { bodyMarkdown: typed, attachments: uploads.inputs.map((a) => ({ ...a, uploadId: a.uploadId as never })) });
        patchPostEverywhere(qc, post.id, res.data);
        // The edit brought in one of the group's flagged words and is held (OSO-1535).
        if (res.data.isHidden && !post.isHidden) toast(tm.heldAfterEdit);
      } else {
        // A poll-only post sends the question as its body (the web's rule).
        const markdown = typed.trim() ? typed : (withPoll?.question.trim() ?? "");
        const link = findFirstUrl(markdown);
        const input = {
          bodyMarkdown: markdown,
          title: showTitle && title.trim() ? title.trim() : null,
          attachments: uploads.inputs.map((a) => ({ ...a, uploadId: a.uploadId as never })),
          isAnonymous: anonymous,
          // Only when it is still the link being posted (OSO-568).
          dismissedLinkPreviewUrl: dismissed && link && sameLinkTarget(link, dismissed) ? dismissed : null,
          ...(withPoll ? { polls: [pollToInput(withPoll)] } : {}),
        };
        const payload = JSON.stringify(input);
        if (sentWith.current?.payload !== payload) sentWith.current = { key: newIdempotencyKey(), payload };
        await api.createPost(slug, input, sentWith.current.key);
        setDraft(draftKey, "", []);
        // The group's list shows it at its top. The home feed is left alone —
        // refetching its loaded pages would reorder what is being read
        // (FeedScreen); its poll finds the post and the "N nye opslag" pill
        // offers it (a createdAt after the list was taken, src/feedOrder.ts).
        const posts = [...groupKey(slug), "posts"];
        // Every order of them (`groupPostsKey`): each refetches its first page only.
        qc.setQueriesData<InfiniteData<PostPage, string>>({ queryKey: posts }, (d) => d && { pages: d.pages.slice(0, 1), pageParams: d.pageParams.slice(0, 1) });
        void qc.invalidateQueries({ queryKey: posts });
      }
      setClosing(true);
    } catch (e) {
      inFlight.current = false;
      setError(serverMessage(e, edit ? tm.saveFailed : tm.createFailed));
      setSending(false);
    }
  };

  /** The added poll back in its builder, to change (its "Tilføj" replaces it). */
  const openPoll = (p: PollDraft) => {
    setPollDraft(p);
    setPollOpen(true);
  };

  const submit = () => {
    if (!canSubmit) return;
    // A started poll not yet added would be dropped without a word (the web asks too).
    if (unsavedPoll) {
      Alert.alert(tm.unsavedPollTitle, tm.unsavedPollBody, [
        { text: tm.keepEditing, style: "cancel" },
        { text: tm.submitWithoutPoll, onPress: () => void send(null) },
      ]);
      return;
    }
    // A close time that passed while the post was written: the builder says so, and fixes it.
    if (poll && advancedIssue(poll.results, poll.closeAt, Date.now())) return openPoll(poll);
    void send(poll);
  };

  // Closing waits for the guard to be off (a render), or it would ask. Opened
  // with nothing beneath it (a cold-start link), it goes to the group instead.
  useEffect(() => {
    if (closing) leaveComposer(eventId !== null ? `/begivenheder/${eventId}` : slug);
  }, [closing, slug, eventId]);

  /**
   * Every way out — ✕, the iOS swipe-down, Android's back — asks first while
   * there is something to lose. A new post: three choices; the
   * draft is kept as it is typed, so "Gem som kladde" just leaves (pictures,
   * files and a poll are not part of a draft, and the row says so). An edit: the web's "Kassér ændringer?".
   */
  usePreventRemove(dirty && !closing, ({ data }) => {
    // Leaving now would not stop the post: the request is already on its way.
    if (inFlight.current) {
      Alert.alert(edit ? tm.beingSaved : tm.beingSent, edit ? tm.waitSaved : tm.waitSent);
      return;
    }
    const leave = () => navigation.dispatch(data.action);
    if (edit) {
      Alert.alert(tm.discardChangesTitle, tm.discardChangesBody, [
        { text: tm.keepWriting, style: "cancel" },
        { text: tm.discard, style: "destructive", onPress: leave },
      ]);
      return;
    }
    // Staying is closing the drawer (as Forlad gruppen's), so no row for it.
    // A draft is the text and title only: with neither, "Gem som kladde" would
    // close as if saved and lose the pictures, so it is not offered (OSO-1189).
    const savable = hasText || (showTitle && !!title.trim());
    const leftBehind = uploads.drafts.length > 0 || poll !== null || unsavedPoll;
    sheet(tm.discardPostTitle, [
      ...(savable ? [{ text: leftBehind ? tm.saveTextAsDraft : tm.saveAsDraft, icon: "document-text-outline" as const, onPress: leave }] : []),
      {
        text: tm.discardPost,
        icon: "trash-outline",
        destructive: true,
        onPress: () => {
          setDraft(draftKey, "", []);
          leave();
        },
      },
    ]);
  });

  const label = sending ? null : uploads.uploading ? tm.uploading : edit ? tc.save : tm.publish;

  const tools: { icon: keyof typeof Ionicons.glyphMap; label: string; hint?: string; color?: string; selected?: boolean; disabled?: boolean; onPress: () => void }[] = [
    { icon: "images-outline", label: tm.photoVideo, color: t.green, disabled: uploads.full, onPress: () => void uploads.add((room) => pickPhotos(room)) },
    { icon: "camera-outline", label: tm.camera, disabled: uploads.full, onPress: () => void uploads.add(() => takePhoto()) },
    { icon: "attach-outline", label: tm.attachFile, disabled: uploads.full, onPress: () => void uploads.add(() => pickFiles()) },
    ...(edit
      ? []
      : [
          { icon: "stats-chart-outline" as const, label: tm.poll, disabled: poll !== null, selected: unsavedPoll, onPress: () => setPollOpen(true) },
          { icon: "text-outline" as const, label: tm.title, hint: tm.addTitle, selected: showTitle, onPress: toggleTitle },
        ]),
    // The drawer puts the keyboard away itself, keeping the caret, and takes its place (ui/Sheet.tsx).
    { icon: "happy-outline", label: tm.insertEmoji, onPress: () => setEmoji(true) },
    { icon: "at-outline", label: tm.mentionSomeone, onPress: field.startMention },
  ];

  const problem = error ?? uploads.error;
  // SIDEWAYS, WITH THE KEYBOARD UP (WCAG 1.3.4): the keyboard takes half the
  // screen, and the whole bar over it left the text no room at all — Android
  // then put the keyboard away again. Over the keyboard only the formatting
  // row stays; the tools and Slå op are back as it goes. Only sideways: a
  // small phone upright keeps its whole bar, as before.
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const keyboard = useKeyboardHeight();
  const tight = windowWidth > windowHeight && keyboard > 0 && windowHeight - keyboard < TIGHT;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <ComposerScroll bottomInset={insets.bottom} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        <View style={styles.author}>
          {anonymous ? (
            <View style={[styles.anonAvatar, { backgroundColor: t.anonBg }]}>
              <Ionicons name="person-remove-outline" size={20} color={t.anon} />
            </View>
          ) : (
            <Avatar user={me} size={40} />
          )}
          <View style={{ flex: 1 }}>
            <Text style={[styles.authorName, { color: anonymous ? t.anon : t.text }]} numberOfLines={1}>
              {anonymous ? tm.anonymous : (me?.name ?? "")}
            </Text>
            {eventId === null && (
              <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={1}>
                {tm.inGroup(group.name)}
              </Text>
            )}
          </View>
          {!edit && group.allowAnonymousPosts && (
            <Pressable
              onPress={() => setAnonymous(!anonymous)}
              style={[styles.anonPill, { borderColor: anonymous ? t.anon : t.border, backgroundColor: anonymous ? t.anonBg : "transparent" }]}
              accessibilityRole="switch"
              accessibilityState={{ checked: anonymous }}
              accessibilityLabel={tm.postAnonymously}
            >
              <Ionicons name="person-remove-outline" size={16} color={anonymous ? t.anon : t.muted} />
              <Text style={{ color: anonymous ? t.anon : t.muted, fontSize: 14, fontWeight: "500" }}>{tm.anonymous}</Text>
            </Pressable>
          )}
        </View>

        {showTitle && (
          <TextInput value={title} onChangeText={changeTitle} placeholder={tm.titlePlaceholder} style={[styles.title, { color: t.text }]} accessibilityLabel={tm.title} autoFocus returnKeyType="next" onSubmitEditing={field.focus} />
        )}

        {field.input}

        <AttachmentGrid uploads={uploads} t={t} describe />
        {showPreview && (
          <View style={{ marginTop: 12 }}>
            <ComposerLinkPreview url={url} t={t} onDismiss={() => setDismissed(url)} />
          </View>
        )}
        {!edit && pollOpen ? (
          <PollBuilder
            draft={pollDraft}
            editing={poll !== null}
            onChange={setPollDraft}
            onAdd={() => {
              setPoll(pollDraft);
              setPollDraft(emptyPoll());
              setPollOpen(false);
            }}
            onClose={() => setPollOpen(false)}
            onDiscard={() => {
              setPollDraft(poll ?? emptyPoll());
              setPollOpen(false);
            }}
            t={t}
          />
        ) : poll && (
          <PollCard
            poll={poll}
            t={t}
            onOpen={() => openPoll(poll)}
            onRemove={() => {
              setPoll(null);
              setPollDraft(emptyPoll());
            }}
          />
        )}
      </ComposerScroll>

      <StickyComposer bottomInset={insets.bottom}>
        <View style={[styles.bottom, { backgroundColor: t.bg, borderTopColor: t.border, paddingBottom: insets.bottom }]}>
          {!!problem && (
            <LiveText style={[styles.error, { color: t.danger }]} accessibilityRole="alert">
              {problem}
            </LiveText>
          )}
          <View style={{ paddingHorizontal: 12 }}>
            {field.suggestions}
          </View>
          {field.tools}
          {!tight && (
            <>
              <View style={styles.toolbar} accessibilityRole="toolbar">
                {tools.map((b) => (
                  <Pressable
                    key={b.label}
                    onPress={b.onPress}
                    disabled={b.disabled}
                    style={[styles.tool, b.selected && { backgroundColor: t.primaryMuted }, b.disabled && { opacity: 0.4 }]}
                    accessibilityRole="button"
                    accessibilityLabel={b.label}
                    accessibilityHint={b.hint}
                    accessibilityState={{ disabled: b.disabled, selected: b.selected }}
                  >
                    <Ionicons name={b.icon} size={24} color={b.selected ? t.primary : (b.color ?? t.muted)} />
                  </Pressable>
                ))}
              </View>
              <Button label={label ?? (edit ? tm.saving : tm.creating)} onPress={submit} disabled={!canSubmit && !sending} busy={sending} style={styles.submit} />
            </>
          )}
        </View>
      </StickyComposer>

      {/* With a pick or without, the keyboard comes back to the text as the drawer goes (ui/Sheet.tsx). */}
      <EmojiPickerSheet open={emoji} t={t} groups={eventId !== null ? [] : [group]} keepsCaret refocus={field.focus} onPick={insertEmoji} onClose={() => setEmoji(false)} />
    </View>
  );
}

/** Less than this over the keyboard (dp), and the bar over it is only the formatting row. */
const TIGHT = 360;

/** The added poll under the text, as the web draws it, with its ✕. */
function PollCard({ poll, t, onOpen, onRemove }: { poll: PollDraft; t: Theme; onOpen: () => void; onRemove: () => void }) {
  const tm = useT(m);
  const tags = [poll.multiple && tm.multipleChoice, poll.anonymous && tm.anonymous].filter(Boolean).join(" · ");
  return (
    <View style={[styles.poll, { borderColor: t.border, backgroundColor: t.primaryMuted }]}>
      <View style={styles.pollHead}>
        {/* The question opens it again; the ✕ beside it stays its own element for VoiceOver. */}
        <Pressable onPress={onOpen} style={{ flex: 1, minHeight: 36, justifyContent: "center" }} accessibilityRole="button" accessibilityHint={tm.tapToChangePoll}>
          <Text style={{ color: t.text, fontWeight: "600" }}>{poll.question.trim()}</Text>
        </Pressable>
        <Pressable onPress={onRemove} hitSlop={10} style={styles.pollRemove} accessibilityRole="button" accessibilityLabel={tm.removePoll}>
          <Ionicons name="close" size={20} color={t.muted} />
        </Pressable>
      </View>
      {filledOptions(poll).map((o, i) => (
        <View key={i} style={[styles.pollOption, { borderColor: t.border, backgroundColor: t.bg }]}>
          <View style={[styles.bullet, { borderColor: t.subtle, borderRadius: poll.multiple ? 3 : 8 }]} />
          <Text style={{ color: t.text, flex: 1 }}>{o}</Text>
        </View>
      ))}
      {!!tags && <Text style={{ color: t.muted, fontSize: 12, marginTop: 6 }}>{tags}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 32 },
  retry: { minHeight: 44, paddingHorizontal: 20, borderRadius: 12, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  content: { padding: 16, paddingBottom: 32 },
  author: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 12 },
  authorName: { fontSize: 16, fontWeight: "600" },
  anonAvatar: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  anonPill: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 12, borderRadius: 18, borderWidth: 1 },
  title: { fontSize: 20, fontWeight: "600", paddingVertical: 6, marginBottom: 4 },
  body: { paddingTop: 0 },
  poll: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, padding: 12, marginTop: 12, gap: 6 },
  pollHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  pollRemove: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  pollOption: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, minHeight: 40 },
  bullet: { width: 16, height: 16, borderWidth: 2 },
  bottom: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  error: { fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  toolbar: { flexDirection: "row", justifyContent: "space-around", height: TOOLBAR_H, alignItems: "center", paddingHorizontal: 4 },
  formatBar: { height: FORMAT_H, paddingHorizontal: 4 },
  tool: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  submit: { marginHorizontal: 12, marginTop: 4, marginBottom: 8 },
});

/** Back when there is something beneath; opened cold (a link), the group (or a groupless event, by its path) on its own tab instead. */
function leaveComposer(slugOrPath: string) {
  if (router.canGoBack()) router.back();
  else router.replace(hrefFor(slugOrPath.startsWith("/") ? slugOrPath : `/grupper/${encodeURIComponent(slugOrPath)}`) as never);
}
