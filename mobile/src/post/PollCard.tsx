import * as Haptics from "../ui/haptics";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Avatar } from "../ui/Avatar";
import { messageText } from "../dm/format";
import type { Theme } from "../ui/theme";
import { Button } from "../ui/Button";
import { Text } from "../ui/Text";
import { usePoll } from "./hooks";
import { CHROME_SCALE } from "./Media";
import type { Poll } from "./types";
import { useIntlTag, useT } from "../i18n";
import m from "../i18n/messages/post";
import { Ionicons } from "../ui/icons";

const closeTime = (iso: string, tag: string) => new Date(iso).toLocaleString(tag, { timeZone: "Europe/Copenhagen", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

function withheldLine(results: string, closeAt: string | null, tm: (typeof m)["da"], tag: string): string {
  switch (results) {
    case "on_close":
      return closeAt ? tm.resultOnCloseAt(closeTime(closeAt, tag)) : tm.resultOnClose;
    case "staff_only":
      return tm.resultStaffOnly;
    case "on_vote":
      return tm.resultOnVote;
    default:
      return tm.resultHidden;
  }
}

/** A chosen row's light tint (the web's `bg-primary-muted/40`), under the results bar. */
const chosenTint = (t: Theme) => `${t.primaryMuted}66`;

/**
 * A poll, with the web's rules (components/PollDisplay.tsx): single choice
 * votes on tap; multiple choice collects a draft and sends it with "Stem";
 * results show once you have voted or it closed — unless the server withholds
 * them (`voterCount` null), which the footer then explains.
 */
export function PollCard({ poll: server, postId, t }: { poll: Poll; postId: number; t: Theme }) {
  const tm = useT(m);
  const tag = useIntlTag();
  const { poll, pending, vote, unvote } = usePoll(postId, server);
  const [draft, setDraft] = useState<string[] | null>(null);
  const multiple = poll.type === "multiple";
  const hasVoted = poll.myVotes.length > 0;
  const closed = poll.status === "closed";
  const canVote = poll.can.vote;
  const withheld = poll.voterCount == null;
  const answered = closed || (hasVoted && draft === null);
  const showResults = answered && !withheld;
  const selection = draft ?? poll.myVotes;
  const selected = new Set(showResults ? poll.myVotes : selection);
  const disabled = closed || pending || !canVote || (answered && withheld);

  const send = async (digests: string[]) => {
    Haptics.selectionAsync().catch(() => {});
    await vote(digests);
    setDraft(null);
  };
  const press = (digest: string) => {
    if (disabled) return;
    if (!multiple) return send([digest]);
    const next = selection.includes(digest) ? selection.filter((d) => d !== digest) : [...selection, digest];
    if (poll.max != null && next.length > poll.max) return;
    setDraft(next);
  };

  const footer: string[] = [
    withheld ? withheldLine(poll.results, poll.closeAt, tm, tag) : tm.votes(poll.voterCount ?? 0),
    ...(multiple ? [tm.chooseSeveral] : []),
    ...(poll.votersVisible ? [tm.votersVisible] : []),
    ...(pending ? [tm.updating] : []),
    ...(closed ? [tm.pollClosed] : []),
    ...(!closed && poll.closeAt && !(poll.results === "on_close" && withheld) ? [tm.closes(closeTime(poll.closeAt, tag))] : []),
  ];

  return (
    <View style={[styles.box, { borderColor: t.border, backgroundColor: t.surface }]}>
      <Text style={[styles.name, { color: t.text }]}>{poll.name}</Text>
      {poll.options.map((o) => {
        const text = messageText({ bodyHtml: o.html, bodyMarkdown: null });
        const isSel = selected.has(o.digest);
        const votes = o.voteCount ?? 0;
        const pct = poll.voterCount ? Math.round((votes / poll.voterCount) * 100) : 0;
        return (
          <Pressable
            key={o.digest}
            onPress={() => press(o.digest)}
            disabled={showResults || disabled}
            style={[styles.option, isSel ? { borderColor: t.primary, backgroundColor: chosenTint(t) } : { borderColor: t.border, backgroundColor: t.bg }]}
            accessibilityRole={multiple ? "checkbox" : "radio"}
            accessibilityState={{ checked: isSel, disabled: showResults || disabled }}
            accessibilityLabel={showResults ? tm.optionPercent(text, pct) : text}
          >
            {showResults && <View style={[styles.bar, { width: `${pct}%`, backgroundColor: isSel ? t.primaryMuted : t.surface2 }]} />}
            <View style={styles.optionRow}>
              {/* One round marker for single and multiple choice, as on the
                  web: an empty ring, or a filled circle with a tick. It stays
                  in the results, so your own vote is a shape, not only a tint;
                  "Vælg flere" in the footer says several may be picked. The empty
                  ring is the subtle grey, 3:1 or more on the row (WCAG 1.4.11). */}
              <Ionicons name={isSel ? "checkmark-circle" : "ellipse-outline"} size={22} color={isSel ? t.primary : t.subtle} />

              <Text style={[styles.optionText, { color: t.text, fontWeight: isSel ? "500" : undefined }]}>{text}</Text>
              {showResults && <Text style={[styles.pct, { color: t.muted }]}>{pct}%</Text>}
            </View>
            {showResults && poll.votersVisible && (o.voters ?? []).length > 0 && (
              <View style={styles.faces}>
                {(o.voters ?? []).slice(0, 6).map((u, i) => (
                  <View key={u.id} style={{ marginLeft: i ? -6 : 0 }}>
                    <Avatar user={u} size={20} />
                  </View>
                ))}
              </View>
            )}
          </Pressable>
        );
      })}
      {multiple && !answered && (
        <Button label={tm.vote} onPress={() => send(selection)} disabled={selection.length < (poll.min ?? 1) || pending || !canVote} />
      )}
      <View style={styles.footer}>
        <Text style={[styles.meta, { color: t.muted }]} maxFontSizeMultiplier={CHROME_SCALE}>
          {footer.join(" · ")}
        </Text>
        {multiple && hasVoted && !closed && !pending && draft === null && canVote && (
          <Pressable onPress={() => setDraft(poll.myVotes)} hitSlop={10} accessibilityRole="button">
            <Text style={[styles.meta, { color: t.primary }]} maxFontSizeMultiplier={CHROME_SCALE}>
              {tm.changeAnswer}
            </Text>
          </Pressable>
        )}
        {hasVoted && !closed && !pending && canVote && (
          <Pressable onPress={() => unvote()} hitSlop={10} accessibilityRole="button">
            <Text style={[styles.meta, { color: t.primary }]} maxFontSizeMultiplier={CHROME_SCALE}>
              {tm.removeVote}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 14, gap: 8 },
  name: { fontSize: 15, fontWeight: "600" },
  option: { borderWidth: 1, borderRadius: 10, overflow: "hidden", minHeight: 44, justifyContent: "center" },
  bar: { position: "absolute", top: 0, bottom: 0, left: 0 },
  optionRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
  optionText: { flex: 1, fontSize: 15 },
  pct: { fontSize: 13, fontWeight: "500" },
  faces: { flexDirection: "row", paddingHorizontal: 12, paddingBottom: 8 },
  footer: { flexDirection: "row", flexWrap: "wrap", gap: 12, alignItems: "center" },
  meta: { fontSize: 12 },
});
