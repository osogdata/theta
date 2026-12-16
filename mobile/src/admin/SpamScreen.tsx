import * as Haptics from "../ui/haptics";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { Avatar } from "../ui/Avatar";
import { timeAgo } from "../dm/format";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { Button } from "../ui/Button";
import { useRefresh } from "../group/ui";
import { Segmented } from "../ui/Segmented";
import { useShell } from "../shell/Shell";
import { ButtonRow, ListScreen, Section } from "../ui/List";
import { Text } from "../ui/Text";
import { useLocale, useT } from "../i18n";
import admin from "../i18n/messages/admin";
import m from "../i18n/messages/adminModeration";
import dm from "../i18n/messages/dm";
import webModeration from "../../../next-app/lib/i18n/messages/cModeration";
import type { DmReport } from "./api";
import { adminKey, useAdminGroup, useAfterAction, usePaged } from "./hooks";
import { SPAM_TABS } from "./logic";
import { QueueState, failText, useOpenVerdict, type Verdict } from "./ui";
import { Chip } from "../ui/Chip";
import { Waiting } from "./settings/parts";

const person = (u: DmReport["reportedBy"], unknown: string) => u?.name?.trim() || unknown;

/**
 * SPAM-ANMELDELSER — reported direct messages from members of this group
 * (next-app/app/grupper/[slug]/admin/spam/page.tsx, components/DmReportQueue.tsx).
 * Only the reported person's own messages are shown, frozen at report time.
 * The web's `window.prompt` for the note is the verdict's page here (§3 #55).
 */
export function SpamScreen({ slug: route }: { slug: string }) {
  const api = useApi();
  const { dockSpace, me } = useShell();
  const tm = useT(m);
  const ta = useT(admin);
  // The site's admins work every group's reports (OSO-517), as on the web.
  const { group, ref: slug, wait } = useAdminGroup(route, (g) => g.can.moderate || !!me?.can.administerSite, ta.adminPage("spam"));
  const [status, setStatus] = useState<DmReport["status"] | "all">("pending");
  const list = usePaged([...adminKey(slug), "spam", status], (cursor) => api.dmReports(slug, { status, cursor }), !!group);
  const openVerdict = useOpenVerdict(slug);
  const refreshControl = useRefresh(list.query.refetch);
  if (!group) return <Waiting title={ta.adminPage("spam")} {...wait} />;
  const pending = group.pendingCounts?.spamReports ?? 0;
  const tabs = SPAM_TABS.map((key) => ({ key, label: key === "pending" && pending > 0 ? tm.withCount(tm.spamStatus(key), pending) : tm.spamStatus(key) }));
  return (
    <ListScreen dockSpace={dockSpace} refreshControl={refreshControl}>
      <Segmented options={tabs} value={status} onChange={setStatus} accessibilityLabel={tm.showReports} fill />
      {list.rows.length === 0 ? (
        <QueueState
          loading={list.waiting}
          failed={list.query.isError}
          failedText={tm.reportsLoadFailed}
          empty={tm.noReportsYet}
          onRetry={() => void list.query.refetch()}
        />
      ) : (
        list.rows.map((r) => (
          <Section key={r.id}>
            <ReportCard slug={slug} report={r} onVerdict={openVerdict} />
          </Section>
        ))
      )}
      {list.more && (
        <Section>
          <ButtonRow label={tm.loadMore} onPress={list.more} busy={list.query.isFetchingNextPage} />
        </Section>
      )}
    </ListScreen>
  );
}

function ReportCard({ slug, report: r, onVerdict }: { slug: string; report: DmReport; onVerdict: (v: Verdict) => void }) {
  const t = useTheme();
  const api = useApi();
  const { openPath } = useShell();
  const tm = useT(m);
  const tw = useT(webModeration);
  const locale = useLocale();
  const after = useAfterAction(slug);
  // A report outlives the accounts it names (OSO-1614): null is a deleted one.
  const deleted = useT(dm).deletedPerson;
  const reported = r.reportedUser ? person(r.reportedUser, tm.unknown) : deleted;

  const resolve = (next: "handled" | "dismissed") =>
    onVerdict({
      title: next === "handled" ? tm.markHandledTitle : tm.dismissTitle,
      confirm: next === "handled" ? tm.markConfirm : tm.dismissConfirm,
      placeholder: next === "handled" ? tm.noteHandled : tm.noteDismissed,
      noteHint: tm.noteInternal,
      errorText: (e) => failText(e, tm.updateFailed),
      run: async (note) => {
        await api.resolveDmReport(slug, r.id, next, note);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        await after();
      },
    });

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Avatar user={r.reportedUser} size={40} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: t.text, fontSize: 15, fontWeight: "600" }}>
            {tm.reported(r.reportedBy ? person(r.reportedBy, tm.unknown) : deleted, reported)}
          </Text>
          <Text style={[styles.small, { color: t.muted }]}>{tm.reportedAgo(timeAgo(r.createdAt, locale))}</Text>
        </View>
        {r.status !== "pending" && <Chip label={tm.spamStatus(r.status)} />}
      </View>
      {r.reason ? <Text style={{ color: t.muted, fontSize: 15, fontStyle: "italic" }}>{r.reason}</Text> : null}
      {r.messages.length > 0 && (
        <View style={[styles.messages, { backgroundColor: t.surface }]}>
          {r.messages.map((msg, i) => (
            <View key={i}>
              <Text selectable style={{ color: t.text, fontSize: 15 }}>
                {msg.text}
              </Text>
              {/* What each picture was said to show (OSO-1339), frozen with the words. */}
              {/* `?? []`: a server from before the field — the app can be newer than it. */}
              {(msg.pictureDescriptions ?? []).map((words, k) => (
                <Text key={k} selectable style={[styles.small, { color: t.muted, marginTop: 2 }]}>
                  <Text style={[styles.small, { color: t.text, fontWeight: "600" }]}>{tw.pictureDescription(k + 1)}</Text> {words}
                </Text>
              ))}
              <Text style={[styles.small, { color: t.subtle, marginTop: 2 }]}>{timeAgo(msg.createdAt, locale)}</Text>
            </View>
          ))}
        </View>
      )}
      <Text style={[styles.small, { color: t.muted }]}>{tm.onlyTheirMessages(reported)}</Text>
      {r.handledBy && (
        <Text style={[styles.small, { color: t.muted }]}>
          {tm.handledBy(person(r.handledBy, tm.unknown))}
          {r.handledAt ? ` ${timeAgo(r.handledAt, locale)}` : ""}
          {r.note ? ` — ${r.note}` : ""}
        </Text>
      )}
      <View style={styles.buttons}>
        {/* Closed reports are `can.resolve: false`: a second verdict would overwrite the first. */}
        {r.can.resolve && <Button label={tm.markHandled} accessibilityLabel={tm.markHandledOf(reported)} onPress={() => resolve("handled")} />}
        {r.can.resolve && <Button variant="secondary" label={tm.dismissReport} accessibilityLabel={tm.dismissReportOf(reported)} onPress={() => resolve("dismissed")} />}
        {r.reportedUser && (
          <Button variant="secondary"
            label={tm.seeMember}
            accessibilityLabel={tm.seeMemberA11y(reported)}
            onPress={() => openPath(`/grupper/${encodeURIComponent(slug)}/admin/medlemmer?search=${encodeURIComponent(reported)}`)}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 10 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  small: { fontSize: 13 },
  messages: { borderRadius: 10, padding: 12, gap: 10 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
