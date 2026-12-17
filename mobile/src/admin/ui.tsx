import { useNavigation } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { serverMessage } from "../comments/hooks";
import { useTheme } from "../ui/theme";
import { TextField } from "../ui/TextField";
import { Button } from "../ui/Button";
import { ApiError } from "../dm/transport";
import type { GroupRule } from "../post/types";
import { Text } from "../ui/Text";
import { LiveText } from "../ui/LiveText";
import { useT } from "../i18n";
import m from "../i18n/messages/admin";
import common from "../i18n/messages/common";
import { Ionicons } from "../ui/icons";
import { Loader } from "../ui/Loading";
import { ListScreen } from "../ui/List";
import { useAdminPush, useLeaveWhen } from "./hooks";

/*
 * The pieces the admin queues share: a queue's empty/failed states, and the
 * page a verdict asks its note on. A queue's buttons are ui/Button.
 */

/** A queue's body when it has no rows: loading, failed (with "Prøv igen"), or empty. */
export function QueueState({ loading, failed, failedText, empty, onRetry }: { loading: boolean; failed: boolean; failedText: string; empty: string; onRetry: () => void }) {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  if (loading) return <Loader />;
  return (
    <View style={styles.state}>
      <Text style={{ color: failed ? t.danger : t.muted, fontSize: 15, textAlign: "center" }}>{failed ? failedText : empty}</Text>
      {failed && (
        <Pressable onPress={onRetry} accessibilityRole="button" hitSlop={8} style={styles.retry}>
          <Text style={{ color: t.primary, fontWeight: "600", fontSize: 15 }}>{tc.tryAgain}</Text>
        </Pressable>
      )}
    </View>
  );
}

export type Verdict = {
  title: string;
  description?: string;
  confirm: string;
  destructive?: boolean;
  placeholder: string;
  /** Who will read the note. */
  noteHint: string;
  /** Offered for Skjul/Slet: the rule the content broke (OSO-648), seeded from the reporter's claim. */
  rules?: GroupRule[];
  initialRuleId?: number | null;
  /** The answer that is not "try again" (a 409's sentence). */
  errorText: (e: unknown) => string;
  run: (note: string | null, ruleId: number | null) => Promise<unknown>;
};

/**
 * Verdicts on their way to their page, by the number in its route: one
 * carries its own write (`run`) and error text, which no route param can,
 * and the card that made it knows the flag or report it is about. Held from
 * the press until the page goes; nothing outlives the app.
 */
const handed = new Map<string, Verdict>();
let handedCount = 0;

/** Opens a verdict's page (`admin/afgoerelse`) over the queue. */
export function useOpenVerdict(slug: string): (v: Verdict) => void {
  const push = useAdminPush(slug);
  return useCallback(
    (v: Verdict) => {
      const id = String(++handedCount);
      handed.set(id, v);
      push(`afgoerelse?id=${id}`);
    },
    [push],
  );
}

/**
 * A verdict's task page (spec §2.7, §3 #55; a page since OSO-1311): the
 * web's inline "+ Note" and rule select — and the spam queue's
 * `window.prompt` — asked on one page that the action itself opens. Both
 * optional; the button commits, then the page closes on the queue, which
 * `run` has re-read. A failure stays on the page with what was typed, so it
 * can be tried again.
 */
export function VerdictScreen({ id }: { id: string }) {
  const navigation = useNavigation();
  const [verdict] = useState(() => handed.get(id));
  useEffect(() => () => void handed.delete(id), [id]);
  // Opened with nothing handed (the app started again under it): back to the queue.
  useLeaveWhen(!verdict);
  useLayoutEffect(() => {
    if (verdict) navigation.setOptions({ title: verdict.title });
  }, [navigation, verdict]);
  return verdict ? <VerdictForm verdict={verdict} /> : null;
}

function VerdictForm({ verdict: v }: { verdict: Verdict }) {
  const t = useTheme();
  const tm = useT(m);
  const navigation = useNavigation();
  const rules = v.rules ?? [];
  const [note, setNote] = useState("");
  // Only a rule the list still shows is sent (the web's `citedRuleId`).
  const [ruleId, setRuleId] = useState<number | null>(rules.some((r) => r.id === v.initialRuleId) ? (v.initialRuleId ?? null) : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Left while the write was on its way: it still lands, but there is no page to close.
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await v.run(note.trim() || null, ruleId);
      if (alive.current) navigation.goBack();
    } catch (e) {
      if (!alive.current) return;
      setError(v.errorText(e));
      setBusy(false);
    }
  };
  return (
    <ListScreen contentContainerStyle={styles.page}>
      {v.description ? <Text style={{ color: t.muted, fontSize: 15 }}>{v.description}</Text> : null}
      {rules.length > 0 && (
        <View style={{ gap: 6 }} accessibilityRole="radiogroup" accessibilityLabel={tm.citeRuleOptional}>
          <Text style={[styles.label, { color: t.muted }]}>{tm.citeRuleOptional}</Text>
          {rules.map((r) => {
            const on = ruleId === r.id;
            return (
              <Pressable
                key={r.id}
                onPress={() => setRuleId(on ? null : r.id)}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                style={[styles.rule, { borderColor: on ? t.primary : t.border, backgroundColor: on ? t.primaryMuted : "transparent" }]}
              >
                <Text style={{ color: t.text, flex: 1, fontSize: 15 }}>
                  {r.position}. {r.title}
                </Text>
                <Ionicons name={on ? "radio-button-on" : "radio-button-off"} size={20} color={on ? t.primary : t.subtle} />
              </Pressable>
            );
          })}
        </View>
      )}
      {/* A visible name, not only the placeholder, which goes once typing starts (WCAG 2.4.6). */}
      <View style={{ gap: 6 }}>
        <Text style={[styles.label, { color: t.muted }]}>{tm.noteLabel}</Text>
        <TextField value={note} onChangeText={setNote} placeholder={v.placeholder} accessibilityLabel={tm.noteLabel} accessibilityHint={v.noteHint} multiline />
        <Text style={{ color: t.muted, fontSize: 13 }}>{v.noteHint}</Text>
      </View>
      {error && (
        <LiveText style={{ color: t.danger, fontSize: 14 }}>
          {error}
        </LiveText>
      )}
      <Button label={v.confirm} variant={v.destructive ? "destructive" : "primary"} onPress={submit} busy={busy} style={styles.commit} />
    </ListScreen>
  );
}

/** The server's Danish, else `fallback` — a 409 has its own sentence where the caller knows it. */
export function failText(e: unknown, fallback: string, conflict?: string): string {
  if (conflict && e instanceof ApiError && e.status === 409) return conflict;
  return serverMessage(e, fallback);
}

const styles = StyleSheet.create({
  state: { alignItems: "center", paddingHorizontal: 32, paddingVertical: 32, gap: 8 },
  retry: { minHeight: 44, justifyContent: "center" },
  page: { paddingHorizontal: 20, gap: 12 },
  label: { fontSize: 13, fontWeight: "600" },
  rule: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, minHeight: 44 },
  commit: { marginTop: 4 },
});
