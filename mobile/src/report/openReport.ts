import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useCallback } from "react";

import { useApi } from "../dm/hooks";
import { postKey } from "../comments/hooks";
import { groupRulesKey } from "../post/hooks";

/**
 * What is reported: a post or a comment (one table, one write: `flagPost`),
 * with its group for the rules a reporter may point at — or a person, from a
 * conversation, with the one the report came from preselected — or a group
 * itself, to Theta's own team (OSO-1527) — or a person from their profile,
 * to Theta's own team too.
 */
export type ReportSubject =
  | { kind: "post" | "comment"; id: number; groupId?: number }
  | { kind: "group"; id: number }
  | { kind: "profile"; id: number }
  | { kind: "user"; conversationId: number; userId?: number; block?: boolean };

/** A person's report: whether the reader also blocked them, or it declined their request. */
export type ReportOutcome = { blocked: boolean; declined: boolean };

let waiting: ((outcome?: ReportOutcome) => void) | null = null;
/** Which opening `waiting` belongs to: a page cancelled must not leave its opener listening. */
let opening = 0;

/**
 * THE ONE WAY TO REPORT SOMETHING: the Anmeld page (app/rapporter.tsx), a
 * modal over whatever is on screen, as the post composer's. `onSent` hears
 * that the report went through — the card that opened it says "Anmeldt ✓".
 * One page at a time, so one listener: the page's opener, and nobody else
 * showing the same post.
 */
function openReport(subject: ReportSubject, onSent?: (outcome?: ReportOutcome) => void) {
  waiting = onSent ?? null;
  opening += 1;
  const query =
    subject.kind === "user"
      ? `conversation=${subject.conversationId}${subject.userId ? `&user=${subject.userId}` : ""}${subject.block ? "&block=1" : ""}`
      : subject.kind === "group" || subject.kind === "profile"
        ? `id=${subject.id}`
        : `id=${subject.id}${subject.groupId ? `&group=${subject.groupId}` : ""}`;
  router.push(`/rapporter?kind=${subject.kind}&${query}` as never);
}

/**
 * `openReport`, with what the page waits for asked for at the tap: the post or
 * comment (may it be reported?) and its group's rules, or who a person may be
 * reported to. The answer is then usually in before the page is up, so its
 * button is drawn ready from the first frame instead of greyed for a moment.
 */
export function useOpenReport() {
  const api = useApi();
  const qc = useQueryClient();
  return useCallback(
    (subject: ReportSubject, onSent?: (outcome?: ReportOutcome) => void) => {
      if (subject.kind === "user") {
        const { conversationId, userId } = subject;
        if (userId) {
          void qc.prefetchQuery({
            queryKey: ["dm", "reportTargets", conversationId, userId],
            queryFn: async () => (await api.reportTargets(conversationId, userId)).data,
          });
        }
      } else if (subject.kind !== "group" && subject.kind !== "profile") {
        if (!qc.getQueryData(postKey(subject.id))) {
          void qc.prefetchQuery({ queryKey: postKey(subject.id), queryFn: async () => (await api.post(subject.id)).data });
        }
        const groupId = subject.groupId;
        if (groupId !== undefined) {
          void qc.prefetchQuery({ queryKey: groupRulesKey(groupId), queryFn: async () => (await api.groupRules(groupId)).data, staleTime: 5 * 60_000 });
        }
      }
      openReport(subject, onSent);
    },
    [api, qc],
  );
}

/**
 * The page's, as it mounts: its opening, handed back by `reportClosed` as it
 * goes — cancelled, its opener stops listening, so a later report reached
 * some other way is not taken for this one.
 */
export function reportOpened(): number {
  return opening;
}

export function reportClosed(of: number) {
  if (of === opening) waiting = null;
}

/** The page's half: the report went through. Said once, to whoever opened it. */
export function reportSent(outcome?: ReportOutcome) {
  const heard = waiting;
  waiting = null;
  heard?.(outcome);
}

export type ReportParams = { kind?: string; id?: string; group?: string; conversation?: string; user?: string; block?: string };

/** The route's params back into a subject; anything else is no subject (a stale or hand-made link). */
export function subjectOf(params: ReportParams): ReportSubject | null {
  const n = (raw?: string) => {
    const v = Number(raw);
    return Number.isInteger(v) && v > 0 ? v : undefined;
  };
  if (params.kind === "user") {
    const conversationId = n(params.conversation);
    return conversationId ? { kind: "user", conversationId, userId: n(params.user), block: params.block === "1" } : null;
  }
  const id = n(params.id);
  if (params.kind === "group" || params.kind === "profile") return id ? { kind: params.kind, id } : null;
  return (params.kind === "post" || params.kind === "comment") && id ? { kind: params.kind, id, groupId: n(params.group) } : null;
}
