import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useLayoutEffect } from "react";
import { StyleSheet, View } from "react-native";

import { timeAgo } from "../dm/format";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/decisions";
import illegal, { ILLEGAL_CONTENT_CATEGORIES, type IllegalContentCategory } from "../i18n/messages/illegalReport";
import { useShell } from "../shell/Shell";
import { ListScreen, NavRow, Section } from "../ui/List";
import { Arrive, LoadingScreen, useLoadGate } from "../ui/Loading";
import { Text } from "../ui/Text";
import { LoadFailed, NOT_FOUND } from "../ui/LoadFailed";

type Params = Record<string, unknown>;
const str = (p: Params, key: string) => (typeof p[key] === "string" && p[key] !== "" ? (p[key] as string) : null);
const num = (p: Params, key: string) => (typeof p[key] === "number" ? (p[key] as number) : null);

/**
 * WHY YOUR CONTENT WAS REMOVED, NATIVE (next-app/app/afgoerelser/[id]/DecisionClient.tsx):
 * where "Dit opslag er skjult …" leads. All of it comes off the notification —
 * its params are a snapshot of what the author was told — except the way into
 * the thread, offered only while the content is hidden: still the author's to
 * read. A deleted one is gone, and the excerpt is all that is left of it.
 */
/** `id`: null for an address that is not a number — not found, and nothing asked. */
export function DecisionScreen({ id }: { id: number | null }) {
  const t = useTheme();
  const api = useApi();
  const navigation = useNavigation();
  const { openPath, dockSpace } = useShell();
  const tm = useT(m);
  const ti = useT(illegal);
  const locale = useLocale();
  const query = useQuery({
    queryKey: ["notification", id],
    queryFn: async () => (await api.notification(id!)).data,
    enabled: id !== null,
    retry: false,
    // A decision never changes once made: back from the thread, it is not asked again.
    staleTime: 5 * 60_000,
  });
  const n = query.data;
  const gate = useLoadGate(!!n || !query.isLoading || id === null);

  const p: Params = n?.template.params ?? {};
  const isComment = p.isComment === true;
  const removal = str(p, "removal");
  // The notification's own sentence: a row that says "er skjult" must not open a page saying "blev fjernet".
  // OSO-1595: removed by Theta's team after a report of illegal content, not by the group.
  const byTheta = p.byTheta === true;
  const rawCategory = str(p, "category") as IllegalContentCategory | null;
  const category = ti.category(rawCategory && ILLEGAL_CONTENT_CATEGORIES.includes(rawCategory) ? rawCategory : "other");
  const heading = byTheta
    ? tm.thetaHeading(isComment, removal === "deleted")
    : tm.heading(isComment, removal === "hidden" || removal === "deleted" ? removal : null);
  const rulePosition = num(p, "rulePosition");
  const ruleTitle = str(p, "ruleTitle");
  const reviewNote = str(p, "reviewNote");
  const group = n?.group ?? null;
  const thread =
    removal === "hidden" && group && n?.postId
      ? `/grupper/${encodeURIComponent(group.slug)}/opslag/${n.postId}${n.commentId && n.commentId !== n.postId ? `#kommentar-${n.commentId}` : ""}`
      : null;

  useLayoutEffect(() => {
    navigation.setOptions({ title: tm.title });
  }, [navigation, tm]);

  if (!gate.show) return <LoadingScreen label={tm.loadingDecision} background={t.ground} />;
  if (!n) {
    return (
      <LoadFailed
        error={id === null ? NOT_FOUND : query.error}
        onRetry={() => query.refetch()}
        busy={query.isFetching}
        failed={{ title: tm.loadFailed }}
        answers={{ 404: { title: tm.notFound, text: tm.notFoundHint } }}
        background={t.ground}
      />
    );
  }

  return (
    <Arrive fade={gate.fade} style={{ flex: 1 }}>
      <ListScreen dockSpace={dockSpace}>
        <View style={styles.head}>
          <Text accessibilityRole="header" style={{ color: t.text, fontSize: 18, fontWeight: "600" }}>
            {heading}
          </Text>
          <Text style={{ color: t.muted, fontSize: 13, fontWeight: "400" }}>
            {[group && tm.inGroup(group.name), timeAgo(n.createdAt, locale)].filter(Boolean).join(" · ")}
          </Text>
        </View>
        {n.excerpt ? (
          <Section title={tm.removedContent}>
            <View style={styles.box}>
              <View style={[styles.quote, { borderLeftColor: t.subtle }]}>
                <Text selectable style={{ color: t.text, fontSize: 15, fontWeight: "400", lineHeight: 21 }}>
                  {n.excerpt}
                </Text>
              </View>
            </View>
          </Section>
        ) : null}
        {byTheta ? (
          <Section title={tm.reason} footer={tm.thetaWayForward}>
            <View style={[styles.box, { gap: 4 }]}>
              <Text style={{ color: t.text, fontSize: 15, fontWeight: "500" }}>{tm.thetaReason(category)}</Text>
              {reviewNote ? <Text style={{ color: t.muted, fontSize: 14, fontWeight: "400" }}>{tm.thetaNote(reviewNote)}</Text> : null}
            </View>
          </Section>
        ) : (
          <Section title={tm.reason} footer={tm.rephrase(isComment)}>
            <View style={[styles.box, { gap: 4 }]}>
              <Text style={{ color: t.text, fontSize: 15, fontWeight: rulePosition != null && ruleTitle ? "500" : "400" }}>
                {rulePosition != null && ruleTitle ? tm.rule(rulePosition, ruleTitle) : tm.noRule}
              </Text>
              {reviewNote ? <Text style={{ color: t.muted, fontSize: 14, fontWeight: "400" }}>{tm.moderatorNote(reviewNote)}</Text> : null}
            </View>
          </Section>
        )}
        <Section footer={thread ? undefined : tm.gone(isComment, removal === "deleted")}>
          {thread && <NavRow icon="chatbubble-outline" label={tm.seeInThread(isComment)} onPress={() => openPath(thread)} />}
          {group && !byTheta && <NavRow icon="book-outline" label={tm.seeRules} onPress={() => openPath(`/grupper/${encodeURIComponent(group.slug)}/om`)} />}
        </Section>
      </ListScreen>
    </Arrive>
  );
}

const styles = StyleSheet.create({
  head: { gap: 2, marginHorizontal: 32, marginBottom: 20 },
  box: { paddingHorizontal: 16, paddingVertical: 12 },
  quote: { borderLeftWidth: 2, paddingLeft: 12 },
});
