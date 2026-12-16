import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "../ui/haptics";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Avatar } from "../ui/Avatar";
import { messageText, timeAgo } from "../dm/format";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { Button } from "../ui/Button";
import { ApiError } from "../dm/transport";
import { BlockBody } from "../post/blocks";
import { Image } from "expo-image";
import { FileChip, PlayBadge, readyMedia, splitMedia } from "../post/Media";
import { Lightbox } from "../post/Lightbox";
import { mediaUrl } from "../ui/Avatar";
import post from "../i18n/messages/post";
import { patchPostEverywhere, useGroupRules } from "../post/hooks";
import type { Attachment, Group, GroupRule, UserSummary } from "../post/types";
import { useRefresh } from "../group/ui";
import { Segmented } from "../ui/Segmented";
import { KeepColours } from "../ui/KeepColours";
import { useShell } from "../shell/Shell";
import { useConfirm } from "../ui/confirm";
import { ButtonRow, ChoiceRow, ListScreen, NavRow, Section, SectionHeading, SwitchRow } from "../ui/List";
import { Text } from "../ui/Text";
import { useToast } from "../ui/Toast";
import { useLocale, useT } from "../i18n";
import admin from "../i18n/messages/admin";
import common from "../i18n/messages/common";
import m from "../i18n/messages/adminModeration";
import type { Flag, FlagStatus, HiddenPost } from "./api";
import { adminKey, refused, useAdminGroup, useAfterAction, usePaged, useAdminPush } from "./hooks";
import { FLAG_TABS, flagBody, groupFlags, hiddenBody, hiddenLine, reporterLabel, type FlagBody } from "./logic";
import { QueueState, failText, useOpenVerdict, type Verdict } from "./ui";
import { Chip } from "../ui/Chip";
import { IconButton } from "../ui/IconButton";
import { Ionicons } from "../ui/icons";
import { useUpdateGroup } from "./settings/hooks";
import { Waiting } from "./settings/parts";

/**
 * INDHOLD TIL GENNEMGANG — the web's Indhold & moderering
 * (next-app/app/grupper/[slug]/admin/moderering/page.tsx, components/
 * ModerationQueue.tsx): the group's moderation settings as rows above the
 * queue, the word list a pushed screen of its own.
 */
export function ModerationScreen({ slug: route }: { slug: string }) {
  const api = useApi();
  const { dockSpace } = useShell();
  const tm = useT(m);
  const ta = useT(admin);
  const tc = useT(common);
  const { group, ref: slug, wait } = useAdminGroup(route, (g) => g.can.moderate, ta.adminPage("moderering"));
  const push = useAdminPush(slug);
  const [status, setStatus] = useState<FlagStatus | "all">("pending");
  // Skjult lists the hidden posts themselves, not the flags a hide closed: a
  // post hidden from its own ⋮ menu has no flag behind it.
  const hiddenTab = status === "post_hidden";
  const flags = usePaged([...adminKey(slug), "flags", status], (cursor) => api.flags(slug, { status, cursor }), !!group && !hiddenTab);
  const hidden = usePaged([...adminKey(slug), "hidden-posts"], (cursor) => api.hiddenPosts(slug, { cursor }), !!group && hiddenTab);
  const list = hiddenTab ? hidden : flags;
  const rules = useGroupRules(group?.id ?? 0, !!group).data ?? [];
  const openVerdict = useOpenVerdict(slug);
  const refreshControl = useRefresh(list.query.refetch);
  if (!group) return <Waiting title={ta.adminPage("moderering")} {...wait} />;
  return (
    <ListScreen dockSpace={dockSpace} refreshControl={refreshControl}>
      <ModerationMode group={group} />
      <NotifyOnFlags group={group} />
      <Section footer={ta.wordlistHelp}>
        <NavRow label={ta.wordlist} onPress={() => push("ordliste")} />
      </Section>

      {/* The queue's own heading (WCAG 1.3.1): the cards below are what is flagged. */}
      <SectionHeading title={tm.flaggedHeading} />
      <Segmented options={FLAG_TABS.map((key) => ({ key, label: tm.flagStatus(key) }))} value={status} onChange={setStatus} accessibilityLabel={tm.showFlagged} fill />
      {list.rows.length === 0 ? (
        <QueueState
          loading={list.waiting}
          failed={list.query.isError}
          failedText={hiddenTab ? tm.hiddenLoadFailed : tm.queueLoadFailed}
          empty={status === "pending" ? tm.nothingPending : hiddenTab ? tm.noHidden : tm.noResults}
          onRetry={() => void list.query.refetch()}
        />
      ) : hiddenTab ? (
        hidden.rows.map((row) => (
          <Section key={row.id}>
            <HiddenCard slug={slug} row={row} />
          </Section>
        ))
      ) : (
        groupFlags(flags.rows).map((reports) => (
          <Section key={reports[0]!.id}>
            <FlagCard slug={slug} reports={reports} rules={rules} onVerdict={openVerdict} />
          </Section>
        ))
      )}
      {list.more && (
        <Section>
          <ButtonRow label={tc.showMoreItems} onPress={list.more} busy={list.query.isFetchingNextPage} />
        </Section>
      )}
    </ListScreen>
  );
}

/** Markering / Godkendelse: admins change it (moderators read it), and a change asks first (§0.3). */
function ModerationMode({ group }: { group: Group }) {
  const toast = useToast();
  const tm = useT(m);
  const { confirm } = useConfirm();
  // The group's one save queue (optimistic, rolled back on failure), shared with Gruppeindstillinger.
  const update = useUpdateGroup(group.slug);
  const shown = group.moderationMode;
  const pick = (mode: Group["moderationMode"]) => {
    if (mode === shown) return;
    confirm(tm.switchToTitle(tm.modeLabel(mode)), tm.modeHelp(mode), tm.switchTo, () => update({ moderationMode: mode }).catch(() => toast(tm.modeFailed)));
  };
  return (
    // OSO-1419: each mode says what it does, so the two can be told apart before choosing.
    <Section title={tm.moderationMode}>
      {(["flag_mode", "approval_mode"] as const).map((mode) => (
        <ChoiceRow key={mode} label={tm.modeLabel(mode)} hint={tm.modeHelp(mode)} selected={shown === mode} disabled={!group.can.administer} onPress={() => pick(mode)} />
      ))}
    </Section>
  );
}

/**
 * The viewer's own `notifyOnFlags` — a field of their MEMBERSHIP, so a parent
 * group's admin moderating without one has nothing to switch (the web says so).
 */
function NotifyOnFlags({ group }: { group: Group }) {
  const api = useApi();
  const qc = useQueryClient();
  const tm = useT(m);
  const meId = useShell().me?.id ?? null;
  const mayHaveOwnRow = group.viewerMembership != null;
  const key = [...adminKey(group.slug), "membership", meId];
  const own = useQuery({
    queryKey: key,
    queryFn: async () => (await api.member(group.slug, meId!)).data,
    enabled: meId !== null && mayHaveOwnRow,
    retry: (n, e) => !refused(e) && n < 2,
  });
  // No session (fixture mode): no row to read.
  if (meId === null) return null;
  const hasOwnRow = mayHaveOwnRow && !refused(own.error);
  if (!hasOwnRow) {
    return (
      <Section title={tm.notifyOnFlags} footer={tm.notifyOnFlagsNoMembership}>
        {null}
      </Section>
    );
  }
  return (
    <Section footer={tm.notifyOnFlagsHelp}>
      <SwitchRow
        label={tm.notifyOnFlags}
        value={own.data?.notifyOnFlags ?? true}
        disabled={own.isLoading}
        failure={tm.settingFailed}
        onChange={async (notifyOnFlags) => {
          await api.updateMembership(group.slug, { notifyOnFlags });
          qc.setQueryData(key, own.data ? { ...own.data, notifyOnFlags } : own.data);
        }}
      />
    </Section>
  );
}

/**
 * WHAT WAS REPORTED, PICTURES INCLUDED (OSO-1204): a row of small thumbnails,
 * a video's under ▶, that open the lightbox, and the files as chips. A post
 * that is only a photo drew an empty grey box before.
 */
function FlagMedia({ attachments }: { attachments: Attachment[] }) {
  const t = useTheme();
  const tp = useT(post);
  const [open, setOpen] = useState<number | null>(null);
  const media = readyMedia(attachments);
  const { files } = splitMedia(attachments);
  if (!media.length && !files.length) return null;
  return (
    <>
      {media.length > 0 && (
        <View style={styles.thumbs}>
          {media.map((a, i) => {
            const video = a.kind === "video";
            const uri = video ? a.posterUrl : (a.renditions?.grid ?? a.url);
            return (
              <Pressable
                key={a.id}
                onPress={() => setOpen(i)}
                style={[styles.thumb, { backgroundColor: t.surface, borderColor: t.border }]}
                accessibilityRole={video ? "button" : "imagebutton"}
                accessibilityLabel={video ? tp.playVideoN(i + 1, media.length) : tp.showImage(i + 1, media.length)}
              >
                <KeepColours style={[StyleSheet.absoluteFill, video && styles.videoCard]}>
                  {uri && <Image source={{ uri: mediaUrl(uri)! }} style={StyleSheet.absoluteFill} contentFit="cover" />}
                  {video && <PlayBadge style={styles.thumbPlay} />}
                </KeepColours>
              </Pressable>
            );
          })}
        </View>
      )}
      {files.map((a) => (
        <FileChip key={a.id} a={a} t={t} />
      ))}
      {open !== null && <Lightbox images={media} index={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/**
 * What a card shows of its post or comment: author, text, pictures, "Vis i
 * kontekst". The flag card's and the Skjult tab's, from `flagBody`/`hiddenBody`.
 * `hiddenChip` off where every row is hidden anyway.
 */
function ContentView({ slug, body, hiddenChip = true }: { slug: string; body: FlagBody; hiddenChip?: boolean }) {
  const t = useTheme();
  const { openPath } = useShell();
  const tm = useT(m);
  return (
    <View style={{ gap: 8 }}>
      {body.showAuthor ? (
        <View style={styles.author}>
          <Avatar user={body.author} size={28} />
          <Text style={{ color: t.text, fontSize: 15, fontWeight: "600" }}>{body.author?.name ?? tm.anonymous}</Text>
          <Text style={[styles.small, { color: t.muted }]}>{body.label}</Text>
          {hiddenChip && body.isHidden && !body.removed && <Chip label={tm.hidden} tone="warn" />}
          {body.author && <AuthorActions slug={slug} author={body.author} />}
        </View>
      ) : (
        <Text style={[styles.small, { color: t.muted }]}>{body.label}</Text>
      )}
      {body.copyNote && (
        <Text style={[styles.small, styles.note, { color: t.muted, borderColor: t.border }]}>{body.copyNote}</Text>
      )}
      {body.title ? <Text style={{ color: t.text, fontSize: 16, fontWeight: "600" }}>{body.title}</Text> : null}
      {body.hasBody ? (
        <View style={[styles.body, { backgroundColor: t.surface }]}>
          <BlockBody
            blocks={body.blocks}
            fallback={messageText({ bodyHtml: body.html, bodyMarkdown: null })}
            t={t}
            links={{ onOpenPath: openPath, onOpenProfile: (id) => openPath(`/profil/${id}`) }}
          />
        </View>
      ) : (
        body.removed && !body.copyNote && <Text style={[styles.small, { color: t.muted }]}>{tm.removedGone}</Text>
      )}
      <FlagMedia attachments={body.attachments} />
      {body.context && (
        <Pressable onPress={() => openPath(body.context!)} accessibilityRole="link" hitSlop={8} style={styles.context}>
          <Text style={{ color: t.primary, fontSize: 14, fontWeight: "600" }}>{tm.showInContext}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** Every report on one post or comment, newest first; the first leads (its buttons, its ruling). */
function FlagCard({ slug, reports, rules, onVerdict }: { slug: string; reports: Flag[]; rules: GroupRule[]; onVerdict: (v: Verdict) => void }) {
  const flag = reports[0]!;
  const t = useTheme();
  const api = useApi();
  const tm = useT(m);
  const tc = useT(common);
  const locale = useLocale();
  const after = useAfterAction(slug);
  const body = flagBody(flag, tm);

  const verdict = (v: Pick<Verdict, "title" | "description" | "confirm" | "destructive" | "rules" | "noteHint">, write: (note: string | null, ruleId: number | null) => Promise<unknown>) =>
    onVerdict({
      ...v,
      placeholder: tm.noteOptional,
      initialRuleId: reports.find((r) => r.reportedRule)?.reportedRule?.id ?? null,
      errorText: (e) => failText(e, tm.actionFailed, tm.alreadyHandled),
      run: async (note, ruleId) => {
        try {
          await write(note, ruleId);
        } catch (e) {
          // Somebody else got there first: the queue shows how it ended.
          if (e instanceof ApiError && e.status === 409) void after();
          throw e;
        }
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        await after();
      },
    });

  // Each button says what it acts on (WCAG 2.4.6): every card's would otherwise be named the same.
  const kind = flag.content?.state === "post" || flag.content?.state === "comment" ? flag.content.state : null;
  const on = (action: string) => tm.actOn(action, kind, body?.showAuthor ? (body.author?.name ?? tm.anonymous) : null);
  const tone = flag.status === "pending" ? "warn" : flag.status === "dismissed" ? "green" : flag.status === "post_deleted" ? "danger" : "plain";
  return (
    <View style={styles.card}>
      {/* Every report on it, one line each: one case, one verdict. */}
      <View style={{ gap: 4 }}>
        {reports.map((r, i) => (
          <View key={r.id} style={styles.meta}>
            {i === 0 && <Chip label={tm.flagStatus(flag.status)} tone={tone} />}
            <Text style={[styles.small, { color: t.muted, flex: 1 }]}>
              {reporterLabel(r, tm)}
              {r.reportedRule ? tm.ruleRef(r.reportedRule.position, r.reportedRule.title) : ""}
              {r.reason ? ` · ${r.reason}` : ""}
            </Text>
            <Text style={[styles.small, { color: t.subtle }]}>{timeAgo(r.createdAt, locale)}</Text>
          </View>
        ))}
      </View>

      {body && <ContentView slug={slug} body={body} />}

      {flag.reviewedBy && flag.reviewedAt && (
        <Text style={[styles.small, { color: t.muted }]}>
          {tm.reviewedBy(tm.flagStatus(flag.status), flag.reviewedBy.name ?? tm.aModerator)}
          {flag.rule ? tm.ruleRef(flag.rule.position, flag.rule.title) : ""}
          {flag.reviewNote ? ` — ${flag.reviewNote}` : ""}
        </Text>
      )}

      {(flag.can.dismiss || flag.can.hidePost || flag.can.deletePost) && (
        <View style={styles.buttons}>
          {flag.can.dismiss && (
            <Button
              label={tm.keep}
              accessibilityLabel={on(tm.keep)}
              onPress={() => verdict({ title: tm.keepTitle, confirm: tm.keepConfirm, noteHint: tm.noteModeratorsOnly }, (note) => api.dismissFlag(flag.id, note))}
            />
          )}
          {flag.can.hidePost && (
            <Button variant="secondary"
              label={tm.hide}
              accessibilityLabel={on(tm.hide)}
              onPress={() =>
                verdict(
                  { title: tm.hideTitle, description: tm.hideBody, confirm: tm.hideConfirm, rules, noteHint: tm.noteToAuthor },
                  (note, ruleId) => api.hideFlagged(flag.id, note, ruleId),
                )
              }
            />
          )}
          {flag.can.deletePost && (
            <Button
              label={tc.delete}
              accessibilityLabel={on(tc.delete)}
              variant="destructive"
              onPress={() =>
                verdict(
                  { title: tm.deleteTitle, description: tm.deleteBody, confirm: tm.deleteConfirm, destructive: true, rules, noteHint: tm.noteToAuthor },
                  (note, ruleId) => api.deleteFlagged(flag.id, note, ruleId),
                )
              }
            />
          )}
        </View>
      )}
    </View>
  );
}

/**
 * A row of the Skjult tab: what was hidden, who hid it and when, why, and
 * "Vis igen" where `can.unhide` says it will work. The unhide is the post
 * ⋮ menu's (PostCard), so every cached copy of the post agrees; the row then
 * leaves the list with the queue's re-read.
 */
function HiddenCard({ slug, row }: { slug: string; row: HiddenPost }) {
  const t = useTheme();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const tm = useT(m);
  const locale = useLocale();
  const after = useAfterAction(slug);
  const [busy, setBusy] = useState(false);
  const body = hiddenBody(row, tm);
  const unhide = async () => {
    setBusy(true);
    try {
      const { data } = await api.unhidePost(row.id);
      patchPostEverywhere(qc, row.id, { isHidden: data.isHidden, can: data.can });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      await after();
    } catch (e) {
      toast(tm.actionFailed);
      // Somebody else showed it again, or deleted it: the list says how it ended.
      if (e instanceof ApiError) void after();
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.card}>
      <View style={styles.meta}>
        <Text style={[styles.small, { color: t.muted, flex: 1 }]}>{hiddenLine(row, tm)}</Text>
        <Text style={[styles.small, { color: t.subtle }]}>{timeAgo(row.hiddenAt, locale)}</Text>
      </View>
      {row.reason ? <Text style={[styles.small, { color: t.muted }]}>{row.reason}</Text> : null}

      {body && <ContentView slug={slug} body={body} hiddenChip={false} />}

      {row.can.unhide && (
        <View style={styles.buttons}>
          <Button
            variant="secondary"
            label={tm.showAgain}
            // Says what it shows again (WCAG 2.4.6), as the flag card's buttons do.
            accessibilityLabel={body?.showAuthor ? tm.showAgainOn(row.content?.state === "comment", body.author?.name ?? tm.anonymous) : tm.showAgain}
            busy={busy}
            onPress={() => void unhide()}
          />
        </View>
      )}
    </View>
  );
}

/**
 * THE AUTHOR'S MEMBER SCREEN, FROM THE FLAGGED ITEM: the web's ⋮ beside the
 * author. The member screen offers the group's sanctions, so the button is
 * drawn only when the author's membership allows one. Same key as `useMember`,
 * but a 404 (they left the group) draws nothing instead of leaving the queue.
 */
function AuthorActions({ slug, author }: { slug: string; author: UserSummary }) {
  const t = useTheme();
  const api = useApi();
  const tm = useT(m);
  const tc = useT(common);
  const push = useAdminPush(slug);
  const read = useQuery({
    queryKey: [...adminKey(slug), "member", author.id],
    queryFn: async () => (await api.member(slug, author.id)).data,
    retry: (n, e) => !refused(e) && n < 2,
  });
  // A re-read that finds them gone keeps the old row in `data`: a refusal hides the button.
  const can = refused(read.error) ? undefined : read.data?.can;
  if (!can || !(can.ban || can.expel || can.suspend || can.liftSuspension)) return null;
  return (
    <View style={styles.authorActions}>
      <IconButton label={tm.authorActions(author.name ?? tc.unknown)} onPress={() => push(`medlem/${author.id}`)}>
        <Ionicons name="ellipsis-horizontal" size={18} color={t.text} />
      </IconButton>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 12 },
  meta: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  small: { fontSize: 13 },
  author: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  authorActions: { marginLeft: "auto" },
  note: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4 },
  body: { borderRadius: 10, padding: 12 },
  context: { minHeight: 32, justifyContent: "center", alignSelf: "flex-start" },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  thumbs: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  thumb: { width: 64, height: 64, borderRadius: 8, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  videoCard: { backgroundColor: "#1f2937" },
  thumbPlay: { width: 36, height: 36, borderRadius: 18, marginTop: -18 },
});
