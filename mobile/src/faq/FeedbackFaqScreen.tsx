import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation, useRouter } from "expo-router";
import { useContext, useLayoutEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { FEEDBACK_FAQ_PATH } from "../../../next-app/lib/feedbackFaq";
import m from "../../../next-app/lib/i18n/messages/feedbackFaq";
import { FormScroll } from "../dm/keyboard";
import { useApi } from "../dm/hooks";
import { AddLink, Fold, FormCard, Help, Label } from "../groups/formLook";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import { stackHref } from "../shell/routes";
import { useShell } from "../shell/Shell";
import { StackTabContext } from "../shell/WebScreen";
import { Button } from "../ui/Button";
import { useConfirm } from "../ui/confirm";
import { Ionicons } from "../ui/icons";
import { ListScreen } from "../ui/List";
import { LoadFailed } from "../ui/LoadFailed";
import { Arrive, LoadingScreen, useLoadGate } from "../ui/Loading";
import { DISPLAY, Text } from "../ui/Text";
import { TextField } from "../ui/TextField";
import { useTheme } from "../ui/theme";
import { useToast } from "../ui/Toast";
import type { FeedbackFaq, FeedbackFaqTopic } from "./api";
import { FaqText } from "./FaqText";

const KEY = ["feedbackFaq"];

/**
 * SPØRGSMÅL OG SVAR, NATIVE (next-app/app/om/greatest-feedback/FeedbackFaqPage.tsx): the
 * web's page at phone width. Each topic is a shaded band that folds its
 * questions out under itself, one topic at a time; each question folds its
 * answer out, one at a time. A site admin gets Redigér, which opens the
 * form on a page of its own (FeedbackFaqEditScreen).
 */
export function FeedbackFaqScreen() {
  const t = useTheme();
  const api = useApi();
  const navigation = useNavigation();
  const { dockSpace } = useShell();
  const tm = useT(m);
  const query = useQuery({ queryKey: KEY, queryFn: async () => (await api.feedbackFaq()).data, retry: 1 });
  const gate = useLoadGate(!query.isLoading);
  const router = useRouter();
  const tab = useContext(StackTabContext);

  useLayoutEffect(() => {
    navigation.setOptions({ title: tm.pageTitle });
  }, [navigation, tm]);

  if (!gate.show) return <LoadingScreen background={t.ground} />;
  const data = query.data;
  if (!data) {
    return <LoadFailed error={query.error} onRetry={() => query.refetch()} busy={query.isFetching} failed={{ title: tm.loadFailed }} background={t.ground} />;
  }
  return (
    <Arrive fade={gate.fade} style={{ flex: 1 }}>
      <ListScreen dockSpace={dockSpace}>
        <View style={styles.head}>
          <Text style={[styles.intro, { color: t.text }]}>{tm.intro}</Text>
          {data.can.edit ? <Button label={tm.edit} variant="secondary" size="small" icon="create-outline" onPress={() => router.push(stackHref(tab, `${FEEDBACK_FAQ_PATH}/rediger`) as never)} style={styles.edit} /> : null}
        </View>
        {data.topics.length === 0 ? <Text style={[styles.empty, { color: t.muted }]}>{tm.empty}</Text> : <Answers topics={data.topics} />}
      </ListScreen>
    </Arrive>
  );
}

/**
 * REDIGÉR, NATIVE: the form for Ofte stillede spørgsmål on a page of its own, pushed from
 * Redigér. Gem ændringer saves the whole list and the form stays, with "Gemt".
 */
export function FeedbackFaqEditScreen() {
  const t = useTheme();
  const api = useApi();
  const navigation = useNavigation();
  const { dockSpace } = useShell();
  const tm = useT(m);
  const toast = useToast();
  const query = useQuery({ queryKey: KEY, queryFn: async () => (await api.feedbackFaq()).data, retry: 1 });
  const gate = useLoadGate(!query.isLoading);

  useLayoutEffect(() => {
    navigation.setOptions({ title: `${tm.edit}: ${tm.title}` });
  }, [navigation, tm]);

  if (!gate.show) return <LoadingScreen background={t.ground} />;
  const data = query.data;
  if (!data) {
    return <LoadFailed error={query.error} onRetry={() => query.refetch()} busy={query.isFetching} failed={{ title: tm.loadFailed }} background={t.ground} />;
  }
  return (
    <Editor
      topics={data.topics}
      dockSpace={dockSpace}
      onDone={() => toast(tm.saved)}
    />
  );
}

function Answers({ topics }: { topics: FeedbackFaqTopic[] }) {
  const t = useTheme();
  const tm = useT(m);
  // One topic open at a time, and one answer in it; a topic opened anew starts with its answers shut.
  const [topic, setTopic] = useState(-1);
  const [question, setQuestion] = useState<number | null>(null);
  return (
    <View style={styles.topics}>
      {topics.map((tp, i) => {
        const open = i === topic;
        return (
          <View key={`${i}-${tp.name}`}>
            <Pressable
              onPress={() => {
                setTopic(open ? -1 : i);
                setQuestion(null);
              }}
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              style={[styles.band, { backgroundColor: t.fill, borderColor: t.border }]}
            >
              <Text accessibilityRole="header" style={[styles.bandName, { color: t.text }]}>
                {tp.name}
              </Text>
              <Text style={[styles.count, { color: t.subtle }]}>{tm.questionCount(tp.questions.length)}</Text>
              <Ionicons name={open ? "chevron-up" : "chevron-down"} size={18} color={t.text} />
            </Pressable>
            <Fold open={open}>
              <View style={styles.questions}>
                {tp.questions.map((q, j) => {
                  const shown = open && question === j;
                  return (
                    <View key={`${j}-${q.question}`} style={j > 0 ? [styles.divided, { borderTopColor: t.border }] : undefined}>
                      <Pressable
                        onPress={() => setQuestion(shown ? null : j)}
                        accessibilityRole="button"
                        accessibilityState={{ expanded: shown }}
                        style={styles.question}
                      >
                        <Text style={[styles.questionText, { color: t.accent }]}>{q.question}</Text>
                        <Ring open={shown} />
                      </Pressable>
                      <Fold open={shown}>
                        <FaqText text={q.answer} />
                      </Fold>
                    </View>
                  );
                })}
              </View>
            </Fold>
          </View>
        );
      })}
    </View>
  );
}

/** The web's ring: filled with the accent and turned over while its answer is open, so the two differ in shape too. */
function Ring({ open }: { open: boolean }) {
  const t = useTheme();
  return (
    <View
      style={[
        styles.ring,
        open ? { backgroundColor: t.accent, borderColor: t.accent, transform: [{ rotate: "180deg" }] } : { borderColor: t.subtle },
      ]}
    >
      <Ionicons name="chevron-down" size={13} color={open ? t.card : t.subtle} />
    </View>
  );
}

/** A row in the form, with a key of its own so a deleted row takes its fields with it. */
type DraftQuestion = { key: number; question: string; answer: string };
type DraftTopic = { key: number; name: string; questions: DraftQuestion[] };

let nextKey = 0;
const draftOf = (topics: FeedbackFaqTopic[]): DraftTopic[] =>
  topics.map((tp) => ({
    key: nextKey++,
    name: tp.name,
    questions: tp.questions.map((q) => ({ key: nextKey++, ...q })),
  }));
const blankQuestion = (): DraftQuestion => ({ key: nextKey++, question: "", answer: "" });
/** The list as text, keys left out: Gem ændringer wakes once the form's differs from the saved one's (the web's editor). */
const asText = (topics: { name: string; questions: { question: string; answer: string }[] }[]) =>
  JSON.stringify(topics.map((tp) => [tp.name, tp.questions.map((q) => [q.question, q.answer])]));

/** A topic's or a question's number, big, over its fields at the left, so a row is easy to find again and the fields keep the full width. Its field's label says it to a screen reader. */
function RowNumber({ n }: { n: string }) {
  const t = useTheme();
  return (
    <Text importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={[DISPLAY, styles.number, { color: t.primary }]}>
      {n}
    </Text>
  );
}

/**
 * The form once saved: each field still as it was sent takes its trimmed
 * value, as the server keeps it, so Gem ændringer sleeps; a field typed in
 * while the save was under way keeps what was typed.
 */
const settled = (all: DraftTopic[], sent: DraftTopic[]): DraftTopic[] => {
  const was = new Map<string, string>();
  for (const tp of sent) {
    was.set(`${tp.key}`, tp.name);
    for (const q of tp.questions) {
      was.set(`${q.key}q`, q.question);
      was.set(`${q.key}a`, q.answer);
    }
  }
  const trim = (key: string, now: string) => (was.get(key) === now ? now.trim() : now);
  return all.map((tp) => ({
    ...tp,
    name: trim(`${tp.key}`, tp.name),
    questions: tp.questions.map((q) => ({ ...q, question: trim(`${q.key}q`, q.question), answer: trim(`${q.key}a`, q.answer) })),
  }));
};

function Editor({ topics, dockSpace, onDone }: { topics: FeedbackFaqTopic[]; dockSpace: number; onDone: () => void }) {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const { confirm } = useConfirm();
  const api = useApi();
  const qc = useQueryClient();
  const [draft, setDraft] = useState(() => draftOf(topics));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = asText(draft) !== asText(topics);

  const setTopic = (key: number, change: (tp: DraftTopic) => DraftTopic) => setDraft((all) => all.map((tp) => (tp.key === key ? change(tp) : tp)));
  const setQuestion = (topicKey: number, key: number, change: Partial<DraftQuestion>) =>
    setTopic(topicKey, (tp) => ({ ...tp, questions: tp.questions.map((q) => (q.key === key ? { ...q, ...change } : q)) }));

  const save = async () => {
    const body = draft.map((tp) => ({
      name: tp.name.trim(),
      questions: tp.questions.map((q) => ({ question: q.question.trim(), answer: q.answer.trim() })),
    }));
    if (body.some((tp) => !tp.name || tp.questions.some((q) => !q.question || !q.answer))) {
      setError(tm.fillAll);
      return;
    }
    const sent = draft;
    setSaving(true);
    setError(null);
    try {
      const saved = (await api.saveFeedbackFaq(body)).data;
      qc.setQueryData<FeedbackFaq>(KEY, saved);
      // Stay on the form, as saved: Gem ændringer sleeps until the next change.
      setDraft((all) => settled(all, sent));
      setSaving(false);
      onDone();
    } catch {
      setError(tm.saveFailed);
      setSaving(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.ground }}>
      <FormScroll
        bottomOffset={24}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingVertical: 12, paddingBottom: 24 }}
      >
        {draft.map((tp, i) => (
          <FormCard key={tp.key}>
            <View style={styles.numbered}>
              <RowNumber n={`${i + 1}`} />
              <View style={styles.numberedBody}>
                <View style={styles.field}>
                  <Label text={tm.topicName} />
                  <TextField value={tp.name} maxLength={120} accessibilityLabel={`${tm.topicName} ${i + 1}`} onChangeText={(name) => setTopic(tp.key, (x) => ({ ...x, name }))} />
                </View>
                <View style={styles.row}>
                  <Button
                    label={tm.deleteTopic}
                    variant="destructive"
                    size="small"
                    accessibilityLabel={tp.name ? `${tm.deleteTopic}: ${tp.name}` : undefined}
                    onPress={() => confirm(tm.sureTopic, tp.name, tc.delete, () => setDraft((all) => all.filter((x) => x.key !== tp.key)))}
                  />
                  <Button
                    label={tm.addQuestion}
                    variant="secondary"
                    size="small"
                    onPress={() => setTopic(tp.key, (x) => ({ ...x, questions: [blankQuestion(), ...x.questions] }))}
                  />
                </View>
              </View>
            </View>
            {tp.questions.map((q, j) => {
              const n = `${i + 1}.${j + 1}`;
              return (
                <View key={q.key} style={[styles.numbered, styles.editQuestion, { borderTopColor: t.border }]}>
                  <RowNumber n={n} />
                  <View style={styles.numberedBody}>
                    <View style={styles.field}>
                      <Label text={tm.question} />
                      <TextField value={q.question} maxLength={300} accessibilityLabel={`${tm.question} ${n}`} onChangeText={(question) => setQuestion(tp.key, q.key, { question })} />
                    </View>
                    <View style={styles.field}>
                      <Label text={tm.answer} />
                      <TextField
                        multiline
                        value={q.answer}
                        maxLength={8000}
                        accessibilityLabel={`${tm.answer} ${n}`}
                        accessibilityHint={tm.answerHint}
                        onChangeText={(answer) => setQuestion(tp.key, q.key, { answer })}
                        style={styles.answerField}
                      />
                      <Help>{tm.answerHint}</Help>
                    </View>
                    <Button
                      label={tm.deleteQuestion}
                      variant="destructive"
                      size="small"
                      accessibilityLabel={q.question ? `${tm.deleteQuestion}: ${q.question}` : undefined}
                      onPress={() =>
                        confirm(tm.sureQuestion, q.question, tc.delete, () =>
                          setTopic(tp.key, (x) => ({ ...x, questions: x.questions.filter((y) => y.key !== q.key) })),
                        )
                      }
                      style={styles.start}
                    />
                  </View>
                </View>
              );
            })}
          </FormCard>
        ))}
        <View style={styles.after}>
          <AddLink label={tm.addTopic} onPress={() => setDraft((all) => [...all, { key: nextKey++, name: "", questions: [blankQuestion()] }])} />
        </View>
      </FormScroll>
      {/* One Gem ændringer for every change, fixed at the bottom above the dock while the form scrolls. */}
      <View style={[styles.footer, { borderTopColor: t.border, backgroundColor: t.ground, paddingBottom: 12 + dockSpace }]}>
        {error ? (
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.error, { color: t.danger }]}>
            {error}
          </Text>
        ) : null}
        <Button label={tm.saveChanges} busy={saving} disabled={saving || !changed} onPress={() => void save()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { marginHorizontal: 16, marginBottom: 12, gap: 12 },
  intro: { fontSize: 15, lineHeight: 22 },
  edit: { alignSelf: "flex-start" },
  empty: { marginHorizontal: 16, fontSize: 14 },
  topics: { marginHorizontal: 16, gap: 8 },
  band: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 52, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10 },
  bandName: { flex: 1, fontSize: 18, fontWeight: "500", lineHeight: 23 },
  count: { fontSize: 13 },
  questions: { paddingLeft: 14 },
  divided: { borderTopWidth: StyleSheet.hairlineWidth },
  question: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingVertical: 8 },
  questionText: { flex: 1, fontSize: 15, fontWeight: "600", lineHeight: 21 },
  ring: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  field: { gap: 4 },
  editQuestion: { gap: 12, paddingTop: 16, borderTopWidth: StyleSheet.hairlineWidth },
  answerField: { minHeight: 120 },
  after: { marginHorizontal: 16, gap: 16 },
  error: { fontSize: 14 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  start: { alignSelf: "flex-start" },
  footer: { paddingHorizontal: 16, paddingTop: 12, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  numbered: { gap: 8 },
  numberedBody: { gap: 12 },
  number: { fontSize: 24, lineHeight: 28, fontVariant: ["tabular-nums"] },
});
