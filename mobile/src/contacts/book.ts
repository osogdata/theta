import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { AppState } from "react-native";

import { matchPeople } from "../../../next-app/lib/peopleMatch";
import { keepContactBook, readContactBook } from "../cache";
import { useApi } from "../dm/hooks";
import type { UserSearchResult, UserSummary } from "../dm/types";

/**
 * THE CONTACT BOOK (OSO-2363, Kontakter spec R15): your contacts, loaded once
 * and kept, so every people list in the app can match them at each keystroke
 * and show them at once, before the server answers, as the web does.
 *
 * The list is `GET /me/contacts`, under Kontakter's own key: one read for
 * both, and every contact write already reads it again
 * (`useContactsChanged`). Kept five minutes, read again when the app comes
 * back to the front while a list is open, and kept on the phone
 * (src/cache.ts `keepContactBook`), so a cold start has it before any answer.
 *
 * ONE ARRAY PER ANSWER. `matchPeople` (next-app/lib/peopleMatch.ts) folds a
 * list's names once per array, so the book is memoised on the answer: a few
 * thousand contacts are folded once, not at every keystroke.
 */
/** `GET /me/contacts`: the Kontakter screen's lists, and the book. Here, so a hook anywhere can read the book without importing Kontakter's screens' hooks. */
export const contactsKey = ["contacts", "list"] as const;

const STALE_MS = 5 * 60_000;
/** The answer last written to the phone. */
let lastKept: unknown = null;

export function useContactBook(enabled = true): UserSummary[] {
  const api = useApi();
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: contactsKey,
    queryFn: async () => (await api.myContacts()).data,
    enabled,
    staleTime: STALE_MS,
  });
  const fresh = data?.contacts;
  const book = useMemo(() => (fresh ? fresh.map((c) => c.user) : (readContactBook<UserSummary>() ?? NONE)), [fresh]);
  // Written once per answer, not once per list that has it open.
  useEffect(() => {
    if (fresh && fresh !== lastKept) {
      lastKept = fresh;
      keepContactBook(book);
    }
  }, [fresh, book]);
  // React Query has no idea of the app's foreground here (no focusManager): back in front, a stale book is read again.
  useEffect(() => {
    if (!enabled) return;
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") void qc.refetchQueries({ queryKey: contactsKey, stale: true, type: "active" });
    });
    return () => sub.remove();
  }, [enabled, qc]);
  return enabled ? book : NONE;
}

const NONE: UserSummary[] = [];

/** The book as rows of the people search (`GET /users`): a contact found on the phone looks like one the server found. */
export function useContactRows(enabled = true): UserSearchResult[] {
  const book = useContactBook(enabled);
  return useMemo(() => book.map((u) => ({ ...u, sharedGroups: null, isContact: true })), [book]);
}

/**
 * Of an answer to an earlier term, the rows that match `typed` too, in the
 * server's order: the server and the phone match alike, so these are right
 * for what is typed now while its own answer is on the way.
 */
export function narrowTo<T extends { id: number; name?: string | null }>(items: readonly T[], typed: string): T[] {
  const keep = new Set(matchPeople(items, typed).map((u) => u.id));
  return items.filter((u) => keep.has(u.id));
}

/** `people` with your contacts moved to the front, each part in its own order. */
export function contactsAhead<T extends { id: number }>(people: readonly T[], contactIds: ReadonlySet<number>): T[] {
  return [...people.filter((u) => contactIds.has(u.id)), ...people.filter((u) => !contactIds.has(u.id))];
}
