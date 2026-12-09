import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { firstName, otherUsers } from "../dm/format";
import { useApi, useConversation } from "../dm/hooks";
import type { UserSummary } from "../dm/types";
import { useGroupRules } from "../post/hooks";
import { serverMessage, usePost } from "../comments/hooks";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import * as Haptics from "../ui/haptics";
import { HeaderBack } from "../ui/HeaderBack";
import { useSaveHeader } from "../ui/useSaveHeader";
import { Ionicons } from "../ui/icons";
import { EDGE } from "../ui/layout";
import { ChoiceRow, FieldRow, Section, SwitchRow, ValueRow } from "../ui/List";
import { LiveText } from "../ui/LiveText";
import { LoadFailed } from "../ui/LoadFailed";
import { Loader } from "../ui/Loading";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { FormScroll } from "../dm/keyboard";
import { useLocale, useT } from "../i18n";
import common from "../i18n/messages/common";
import dmMessages from "../i18n/messages/dm";
import postMessages from "../i18n/messages/post";
import { reportClosed, reportOpened, reportSent, type ReportOutcome, type ReportSubject } from "./openReport";
import { ApiError } from "../dm/transport";
import groupReportMessages, { GROUP_REPORT_REASONS } from "../i18n/messages/groupReport";
import userReportMessages, { USER_REPORT_REASONS } from "../i18n/messages/userReport";
import { noRetryOn404 } from "../group/hooks";
import illegalMessages, { ILLEGAL_CONTENT_CATEGORIES, type IllegalContentCategory } from "../i18n/messages/illegalReport";
import { markFiled, openRoutes, wasFiled, type ReportRoute, type ReportRoutes } from "./routes";

/** Whether an illegal-content report may be sent: a category, and words with "Andet ulovligt". */
const illegalReady = (category: IllegalContentCategory | null, text: string) =>
  category != null && (category !== "other" || text.trim() !== "");

/**
 * ANMELD — one page for every report in the app (`openReport`): a post or a
 * comment (the web's flag form), or a person from a conversation (the web's
 * DM report). It was a drawer each; a page has room for the reason being typed.
 *
 * A post or a comment is sent and the page goes; the card that opened it says
 * so. A person's report says thank you here first, with who will read it.
 *
 * A post, a comment and a person each start with one choice (OSO-1594):
 * "Bryder gruppens regler", to the group's admins as before, or "Ulovligt
 * indhold", to Theta with one of six categories. Nothing is chosen for the
 * reader. A person the reader shares no group with has only Theta.
 */
export function ReportScreen({ subject }: { subject: ReportSubject | null }) {
  const navigation = useNavigation();
  const tc = useT(common);
  /**
   * THE PAGE STAYS WHILE IT SENDS, as a form does while Gem saves
   * (`useSaveHeader`): ‹, Back and the swipe wait for the answer, and
   * then go. So the answer always finds the page that asked — the card hears
   * "Anmeldt", a blocked conversation is left — and the first close wins.
   */
  const [saving, setSaving] = useState(false);
  const { close } = useSaveHeader({ dirty: false, saving, onSave: null });
  // Thanked, the thank-you's own button closes it.
  const [thanked, setThanked] = useState(false);
  useEffect(() => {
    const mine = reportOpened();
    return () => reportClosed(mine);
  }, []);
  useLayoutEffect(() => {
    navigation.setOptions({ title: tc.reportTitle(subject?.kind ?? ""), headerLeft: thanked ? () => null : () => <HeaderBack /> });
  }, [navigation, tc, thanked, subject?.kind]);
  if (!subject) return null;
  if (subject.kind === "group" || subject.kind === "profile") {
    return <ReasonReport kind={subject.kind} id={subject.id} onSaving={setSaving} onThanked={() => setThanked(true)} />;
  }
  return subject.kind === "user" ? (
    <PersonReport conversationId={subject.conversationId} userId={subject.userId} blockFirst={!!subject.block} onSaving={setSaving} onThanked={() => setThanked(true)} />
  ) : (
    <ContentReport id={subject.id} groupId={subject.groupId} onSaving={setSaving} onThanked={() => setThanked(true)} close={close} />
  );
}

/**
 * Sending, for both forms: held while on its way (`onSaving`, the page's
 * hold), a buzz when it lands, the form kept when it fails. Landed, the button
 * stays busy until the form makes way for the thank-you or the page goes.
 */
function useSend<T>(write: () => Promise<T>, done: (result: T) => void, onSaving: (saving: boolean) => void) {
  const [state, setState] = useState<"form" | "sending" | "error">("form");
  // What it failed with: the server's own words are shown where it sent any (the daily cap, "not your own").
  const [error, setError] = useState<unknown>(null);
  // One send at a time: a double tap before the busy button is drawn sends nothing twice.
  const busy = useRef(false);
  const send = async () => {
    if (busy.current) return;
    busy.current = true;
    setState("sending");
    onSaving(true);
    let result: T;
    try {
      result = await write();
    } catch (e) {
      busy.current = false;
      setError(e);
      setState("error");
      onSaving(false);
      return;
    }
    onSaving(false);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    done(result);
  };
  /** The line under the form when it did not go: the server's words, else `fallback`. */
  const failed = (fallback: string) => (state === "error" ? serverMessage(error, fallback) : null);
  return { state, send, failed, error };
}

/** The settings list's ground, scrolling the focused field above the keyboard (Android too, as the event form's). */
function Page({ children }: { children: ReactNode }) {
  const t = useTheme();
  return (
    <FormScroll
      bottomOffset={24}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      style={{ backgroundColor: t.ground }}
      contentContainerStyle={styles.page}
    >
      {children}
    </FormScroll>
  );
}

/** The form's foot: why it did not go, and the send button. */
function Foot({ error, children }: { error: string | null; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={styles.foot}>
      {error && <LiveText style={{ color: t.danger }}>{error}</LiveText>}
      {children}
    </View>
  );
}

/** The first choice: who the report goes to. `rulesHint` says whose admins the rules route reaches. */
function RouteChoice({ value, onChange, rulesHint }: { value: ReportRoute | null; onChange: (route: ReportRoute) => void; rulesHint: string }) {
  const ti = useT(illegalMessages);
  return (
    <Section title={ti.routeLegend}>
      <ChoiceRow label={ti.routeRules} hint={rulesHint} selected={value === "rules"} onPress={() => onChange("rules")} />
      <ChoiceRow label={ti.routeIllegal} hint={ti.routeIllegalHint} selected={value === "illegal"} onPress={() => onChange("illegal")} />
    </Section>
  );
}

/** The six categories. */
function CategoryChoice({
  value,
  onChange,
}: {
  value: IllegalContentCategory | null;
  onChange: (category: IllegalContentCategory) => void;
}) {
  const ti = useT(illegalMessages);
  return (
    <Section title={ti.categoryLegend}>
      {ILLEGAL_CONTENT_CATEGORIES.map((c) => (
        <ChoiceRow key={c} label={ti.category(c)} selected={value === c} onPress={() => onChange(c)} />
      ))}
    </Section>
  );
}

/**
 * A post or a comment. To the group's admins: the rule it breaks, if the
 * group has rules (OSO-648), and an optional reason. To Theta as illegal
 * content (OSO-1594): the category and the reader's words, and a thank-you
 * here that says who reads it.
 */
function ContentReport({
  id,
  groupId,
  onSaving,
  onThanked,
  close,
}: {
  id: number;
  groupId?: number;
  onSaving: (saving: boolean) => void;
  onThanked: () => void;
  close: () => void;
}) {
  const t = useTheme();
  const tc = useT(common);
  const api = useApi();
  const navigation = useNavigation();
  const tm = useT(postMessages);
  const ti = useT(illegalMessages);
  const td = useT(dmMessages);
  // The routes open to the reader, decided once as the post arrives (below): a report sent from here
  // closes its own route, and must not take the form or its thank-you away.
  const [offered, setOffered] = useState<ReportRoutes | null>(null);
  const [chosen, setRoute] = useState<ReportRoute | null>(null);
  const [category, setCategory] = useState<IllegalContentCategory | null>(null);
  const [text, setText] = useState("");
  const [thanks, setThanks] = useState<"sent" | "already" | null>(null);
  const illegal = useSend(
    async () => {
      try {
        await api.reportIllegalContent(id, { category: category!, text: text.trim() || null });
        return "sent" as const;
      } catch (e) {
        // One report per person: the second is the server's 409, said as such.
        if (e instanceof ApiError && e.status === 409) return "already" as const;
        throw e;
      }
    },
    (result) => {
      markFiled("illegal", id);
      setThanks(result);
      onThanked();
      reportSent();
    },
    onSaving,
  );
  const rules = useGroupRules(groupId ?? 0, groupId !== undefined);
  const [ruleId, setRuleId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const { state, send, failed: flagFailed } = useSend(
    () => api.flagPost(id, reason.trim() || null, ruleId),
    () => {
      markFiled("rules", id);
      reportSent();
      close();
    },
    onSaving,
  );
  const copy = tm.moderation("flag");
  const list = rules.data ?? [];
  // Reached by a link (the web's phone page): the post or comment says whether it may be reported —
  // read once, not polled, so a form being written is never taken away.
  const subject = usePost(id, false);
  if (subject.isError && !subject.data) {
    return <LoadFailed error={subject.error} onRetry={() => subject.refetch()} failed={{ title: tc.pageFailed }} />;
  }
  if (thanks) {
    return (
      <Page>
        <View style={styles.done}>
          <Ionicons name="checkmark-circle" size={48} color={t.primary} />
          {thanks === "sent" && (
            <Text accessibilityRole="header" style={[styles.thanks, { color: t.text }]}>
              {ti.thanks}
            </Text>
          )}
          <Text style={{ color: t.muted, textAlign: "center" }}>{thanks === "sent" ? ti.receipt : ti.already}</Text>
          <Button label={td.done} onPress={() => navigation.goBack()} style={styles.doneButton} />
        </View>
      </Page>
    );
  }
  if (!offered && subject.data) setOffered(openRoutes(id, subject.data.can));
  if (offered && !offered.rules && !offered.illegal) {
    return (
      <Page>
        {/* Every route they had is used from here: said as reported, not as something they may not report. */}
        <Text style={{ color: t.muted, fontSize: 15 }}>{wasFiled(id) ? tm.reported : tm.cannotReport}</Text>
      </Page>
    );
  }
  // One route open (a moderator, a non-member, a rule report already filed): it is the form, with no choice.
  const both = offered ? offered.rules && offered.illegal : true;
  const route = both ? chosen : offered!.rules ? "rules" : "illegal";
  return (
    <Page>
      {both ? (
        <RouteChoice value={route} onChange={setRoute} rulesHint={ti.routeRulesHint} />
      ) : (
        route === "illegal" && <Section footer={ti.onlyIllegal} />
      )}
      {route === "rules" && (
        <>
          {groupId !== undefined && rules.isLoading && <Loader fill={false} />}
          {list.length > 0 && (
            <Section title={tm.breaksRule}>
              {list.map((r) => {
                const on = ruleId === r.id;
                return <ChoiceRow key={r.id} label={`${r.position}. ${r.title}`} selected={on} onPress={() => setRuleId(on ? null : r.id)} />;
              })}
            </Section>
          )}
          <Section>
            <FieldRow label={copy.description} value={reason} onChangeText={setReason} placeholder={tm.optionalReason} multiline />
          </Section>
          <Foot error={flagFailed(copy.error)}>
            {/* Not before the rules are known: a quick send would go before there was a rule to cite (the web's rule too). */}
            <Button label={state === "sending" ? copy.pending : copy.confirm} onPress={() => void send()} disabled={!subject.data || (groupId !== undefined && rules.isLoading)} busy={state === "sending"} />
          </Foot>
        </>
      )}
      {route === "illegal" && (
        <>
          <CategoryChoice value={category} onChange={setCategory} />
          <Section>
            <FieldRow label={category === "other" ? ti.moreRequired : ti.more} value={text} onChangeText={setText} multiline maxLength={1000} />
          </Section>
          <Foot error={illegal.failed(ti.failed)}>
            <Button label={illegal.state === "sending" ? copy.pending : copy.confirm} onPress={() => void illegal.send()} disabled={!subject.data || !illegalReady(category, text)} busy={illegal.state === "sending"} />
          </Foot>
        </>
      )}
      {route === null && (
        // The button's place, waiting for the choice above.
        <Foot error={null}>
          <Button label={copy.confirm} onPress={() => {}} disabled />
        </Foot>
      )}
    </Page>
  );
}

/**
 * A person, to the administrators of a group you share — the whole flow
 * natively (GET report-targets → POST reports). A DM is private, so a report
 * goes to one shared group's admins, chosen here. With no shared group it goes
 * to Theta's staff instead (`toStaff`, OSO-1341), with one of the six
 * categories picked (OSO-1615), as on the web.
 */
/** `blockFirst`: "Bloker også" starts on — a message request's report (the web's accept gate) declines and blocks. */
function PersonReport({
  conversationId,
  userId,
  blockFirst,
  onSaving,
  onThanked,
}: {
  conversationId: number;
  userId?: number;
  blockFirst: boolean;
  onSaving: (saving: boolean) => void;
  onThanked: () => void;
}) {
  const t = useTheme();
  const api = useApi();
  const navigation = useNavigation();
  const locale = useLocale();
  const tm = useT(dmMessages);
  const tc = useT(common);
  const { data: conversation } = useConversation(conversationId);
  const others = conversation ? otherUsers(conversation) : [];
  // The one the report came from (a message's author), else the only other person.
  const [user, setUser] = useState<UserSummary | null>(null);
  const [picked, setPicked] = useState(false);
  if (!picked && conversation) {
    setPicked(true);
    setUser(others.find((u) => u.id === userId) ?? (others.length === 1 ? others[0] : null));
  }
  const ti = useT(illegalMessages);
  const [route, setRoute] = useState<ReportRoute | null>(null);
  const [pickedCategory, setCategory] = useState<IllegalContentCategory | null>(null);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [block, setBlock] = useState(blockFirst);
  const [outcome, setOutcome] = useState<ReportOutcome | null>(null);

  const { data: targets, isLoading } = useQuery({
    queryKey: ["dm", "reportTargets", conversationId, user?.id],
    queryFn: async () => (await api.reportTargets(conversationId, user!.id)).data,
    enabled: !!user,
  });
  useEffect(() => {
    if (targets?.groups.length === 1) setGroupId(targets.groups[0].id);
  }, [targets]);

  const toStaff = targets?.toStaff === true;
  // THE TWO ARE TWO REPORTS, one each (OSO-1594): one already filed is said, and the other is the form.
  // `=== true`: a server from before the fields (a rolling deploy) offers the report as it was.
  const reportedPlain = targets?.alreadyReported === true;
  const reportedIllegal = targets?.alreadyReportedIllegal === true;
  const canPlain = targets?.can.report === true;
  const canIllegal = targets?.can.reportIllegal === true;
  // Both are filed, or the only one this form has with no shared group.
  const alreadyReported = reportedIllegal && (reportedPlain || toStaff);
  // One route: it is the form. With no shared group that is the one with a category
  // (OSO-1615); without one only against a server from before the categories.
  const only: ReportRoute | null = !toStaff && canPlain && canIllegal ? null : canIllegal ? "illegal" : "rules";
  const chosen = only ?? route;
  // Theta reads it: there is no shared group, or it is reported as illegal.
  const toTheta = toStaff || chosen === "illegal";
  // A category picked before going back to "Bryder gruppens regler" is not sent.
  const category = chosen === "illegal" ? pickedCategory : null;
  const ready = chosen !== null && (toTheta || !!groupId) && (chosen === "rules" || illegalReady(category, reason));
  const { state: personState, send, failed } = useSend(
    async () =>
      (
        await api.report(conversationId, {
          userId: user!.id,
          groupId: toTheta ? null : groupId,
          reason: reason.trim() || null,
          block,
          ...(category ? { category } : {}),
        })
      ).data,
    (result) => {
      setOutcome(result);
      onThanked();
      // The conversation hears it now, and leaves itself once this page is gone if it was blocked or declined.
      reportSent(result);
    },
    onSaving,
  );

  if (!conversation) return <Loader />;
  const name = firstName(user, locale);

  if (outcome) {
    const groupName = targets?.groups.find((g) => g.id === groupId)?.name;
    return (
      <Page>
        <View style={styles.done}>
          <Ionicons name="checkmark-circle" size={48} color={t.primary} />
          <Text accessibilityRole="header" style={[styles.thanks, { color: t.text }]}>
            {tm.reportThanks}
          </Text>
          <Text style={{ color: t.muted, textAlign: "center" }}>
            {toTheta ? tm.reportSeenByStaff : tm.reportSeenBy(groupName ?? null)}
            {outcome.blocked ? tm.alsoBlocked(name) : ""}
          </Text>
          <Button label={tm.done} onPress={() => navigation.goBack()} style={styles.doneButton} />
        </View>
      </Page>
    );
  }

  return (
    <Page>
      {/* Where a group is shared, who reads it is said under the choice below. */}
      {toStaff && <Section footer={tm.reportIntroStaff} />}
      {others.length > 1 && (
        <Section title={tm.whoToReport}>
          {others.map((u) => (
            <ChoiceRow
              key={u.id}
              label={u.name ?? tc.unknown}
              leading={<Avatar user={u} size={32} />}
              selected={user?.id === u.id}
              onPress={() => {
                setUser(u);
                setGroupId(null);
              }}
            />
          ))}
        </Section>
      )}
      {user && isLoading && <Loader fill={false} />}
      {/* What is filed already, and with whom; the other report is what is left. */}
      {user && targets && alreadyReported && <Section footer={tm.alreadyReported(name)} />}
      {user && targets && reportedPlain && !reportedIllegal && <Section footer={toStaff ? ti.dmReportedStaff : ti.dmReportedAdmins} />}
      {user && targets && reportedIllegal && !alreadyReported && <Section footer={ti.dmReportedIllegal} />}
      {user && targets && !reportedPlain && !reportedIllegal && !canPlain && !canIllegal && <Section footer={tm.cannotReport(name)} />}
      {user && targets && !alreadyReported && (canPlain || canIllegal) && (
        <>
          {!toStaff && only === null && <RouteChoice value={route} onChange={setRoute} rulesHint={ti.routeRulesHintDm} />}
          {!toStaff && chosen !== null && <Section footer={chosen === "illegal" ? ti.introDm : tm.reportIntro} />}
          {toStaff && (
            // Information, not a choice.
            <Section title={tm.reportGoesTo}>
              <ValueRow label="Theta" icon="shield-checkmark-outline" />
            </Section>
          )}
          {chosen === "illegal" && <CategoryChoice value={pickedCategory} onChange={setCategory} />}
          {!toStaff && chosen === "rules" && (
            <Section title={tm.whichAdmins}>
              {targets.groups.map((g) => (
                <ChoiceRow key={g.id} label={g.name} icon="people-outline" selected={groupId === g.id} onPress={() => setGroupId(g.id)} />
              ))}
            </Section>
          )}
          <Section>
            <FieldRow
              label={category === "other" ? ti.moreRequired : tm.whatHappened}
              value={reason}
              onChangeText={setReason}
              placeholder={toTheta ? tm.whatHappenedPlaceholderStaff : tm.whatHappenedPlaceholder}
              multiline
            />
            {/* On every route. */}
            <SwitchRow label={tm.alsoBlock(name)} value={block} onChange={setBlock} />
          </Section>
          <Foot error={failed(tm.reportNotSent)}>
            <Button label={tm.sendReport} variant="destructive" onPress={() => void send()} disabled={!ready} busy={personState === "sending"} />
          </Foot>
        </>
      )}
    </Page>
  );
}

/**
 * A GROUP, TO THETA'S OWN TEAM (OSO-1527): one fixed reason and an optional
 * text, never seen by the group's admins. Sent, it says thank you here with
 * where the answer comes; an open report already there is the server's 409.
 */
/**
 * A group itself (OSO-1527), or a person from their profile: to Theta's own
 * team, with one fixed reason and an optional text. The same form, in the
 * group's or the profile's words.
 */
function ReasonReport({
  kind,
  id,
  onSaving,
  onThanked,
}: {
  kind: "group" | "profile";
  id: number;
  onSaving: (saving: boolean) => void;
  onThanked: () => void;
}) {
  const t = useTheme();
  const api = useApi();
  const navigation = useNavigation();
  const tg = useT(groupReportMessages);
  const tu = useT(userReportMessages);
  const tr = kind === "group" ? tg : tu;
  const reasons = kind === "group" ? GROUP_REPORT_REASONS : USER_REPORT_REASONS;
  const tm = useT(dmMessages);
  const [reason, setReason] = useState<(typeof GROUP_REPORT_REASONS)[number] | null>(null);
  const [text, setText] = useState("");
  const [done, setDone] = useState<"sent" | "already" | null>(null);
  const tp = useT(postMessages);
  const tc = useT(common);
  // Reached by a link (the web's phone page): one the reader cannot open is
  // one they cannot report (the server's 404), as on the web. Your own
  // profile, which the server refuses, is said the same way.
  // Under a key of its own, not ["group", …] or ["user", …]: those are the
  // offline snapshot's (cachePolicy), and a report is no visit.
  const subject = useQuery({
    queryKey: ["report", kind, id],
    queryFn: async () => ({
      own: kind === "group" ? (await api.group(String(id)), false) : (await api.profile(id)).data.can.edit,
    }),
    retry: noRetryOn404,
  });
  const { state, send, error } = useSend(
    async () => {
      try {
        const body = { reason: reason!, text: text.trim() || null };
        if (kind === "group") await api.reportGroup(String(id), body);
        else await api.reportUser(id, body);
        return "sent" as const;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) return "already" as const;
        throw e;
      }
    },
    (result) => {
      setDone(result);
      onThanked();
      reportSent();
    },
    onSaving,
  );

  if (done) {
    return (
      <Page>
        <View style={styles.done}>
          <Ionicons name="checkmark-circle" size={48} color={t.primary} />
          {done === "sent" && (
            <Text accessibilityRole="header" style={[styles.thanks, { color: t.text }]}>
              {tr.thanks}
            </Text>
          )}
          <Text style={{ color: t.muted, textAlign: "center" }}>{done === "sent" ? tr.receipt : tr.already}</Text>
          <Button label={tm.done} onPress={() => navigation.goBack()} style={styles.doneButton} />
        </View>
      </Page>
    );
  }

  if ((subject.error instanceof ApiError && subject.error.status === 404) || subject.data?.own) {
    return (
      <Page>
        <Text accessibilityRole="alert" style={{ color: t.muted, fontSize: 15 }}>
          {tp.cannotReport}
        </Text>
      </Page>
    );
  }
  if (subject.isError && !subject.data) {
    return <LoadFailed error={subject.error} onRetry={() => subject.refetch()} failed={{ title: tc.pageFailed }} />;
  }
  // Not before it is known: a form for a group that turns out to be closed would be taken away.
  if (subject.isPending && !subject.data) return <Loader />;
  return (
    <Page>
      <Section footer={tr.intro} />
      <Section title={tr.why}>
        {reasons.map((r) => (
          <ChoiceRow key={r} label={tr.reason(r)} selected={reason === r} onPress={() => setReason(r)} />
        ))}
      </Section>
      <Section>
        <FieldRow label={tr.more} value={text} onChangeText={setText} multiline maxLength={1000} />
      </Section>
      {/* At the daily cap (429) the server says how many: "Prøv igen" would only fail again. */}
      <Foot error={state === "error" ? (error instanceof ApiError && error.status === 429 ? serverMessage(error, tr.failed) : tr.failed) : null}>
        <Button label={state === "sending" ? tr.sending : tr.send} variant="destructive" onPress={() => void send()} disabled={!reason} busy={state === "sending"} />
      </Foot>
    </Page>
  );
}

const styles = StyleSheet.create({
  page: { paddingVertical: 12, paddingBottom: 24 },
  foot: { marginHorizontal: EDGE, gap: 8 },
  done: { alignItems: "center", gap: 10, paddingHorizontal: 24, paddingVertical: 32 },
  thanks: { fontSize: 20, fontWeight: "700", textAlign: "center" },
  doneButton: { marginTop: 8, alignSelf: "stretch" },
});
