"use client";

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Page, UserSummary } from "@theta/api-client";
import { thetaApi, dataOf, pageOf } from "@/lib/api/theta";
import { retryUnlessRefused } from "./queryRetry";
import { useDebounced } from "./useDebounced";
import { useContactBook } from "./useContacts";
import { contactsFirst, matchPeople } from "../peopleMatch";

/**
 * @-MENTION SUGGESTIONS — `GET /users?inGroup={ref}`
 *
 * THREE THINGS WENT AWAY HERE.
 *
 * 1. `username`. O-21/O-22 removed it from the wire, so a candidate is an ID
 *    and a DISPLAY NAME and nothing else. The ranking below no longer has a
 *    handle to fall back on and the mention that gets written is `@[id]`, not
 *    `@handle` — which is also the only form that cannot resolve to the wrong
 *    person (ten real accounts have a numeric username equal to a different
 *    user's id).
 * 2. The bespoke `complete` flag on `/theta/users/mention_candidates`, and its
 *    undocumented 300-row cutoff.
 * 3. The hand-rolled `setTimeout` + `AbortController` + "is this answer still
 *    for the term I am showing?" key. `useDebounced` and react-query's own
 *    keying do both, and the stale-answer race the old comment described is
 *    structurally gone: an answer is stored under the term it answered.
 *
 * SCOPE IS REQUIRED (§1.4). Without a group there is no unscoped people list
 * to search — that is `GET /users`'s `400 scopeRequired` — so a composer with
 * no group context offers no suggestions rather than asking a question the
 * server refuses.
 */

const MAX_SUGGESTIONS = 8;
/** More than are shown, so that a letter or two gives the whole answer in most groups (`complete` below). */
const ASK = 20;
const EMPTY: UserSummary[] = [];

/**
 * People already here (an event's, or a complete answer), matched as the
 * server matches (`lib/peopleMatch.ts`, OSO-2363), your contacts first among
 * them, the first `MAX_SUGGESTIONS`.
 */
function filterLocally(users: UserSummary[], term: string, contacts: ReadonlySet<number>): UserSummary[] {
  const found = matchPeople(users, term);
  return [...found.filter((u) => contacts.has(u.id)), ...found.filter((u) => !contacts.has(u.id))].slice(0, MAX_SUGGESTIONS);
}

function searchUsers(inGroup: string, q: string): Promise<Page<UserSummary>> {
  return thetaApi.http
    .GET("/users", { params: { query: { inGroup, q, limit: ASK } } })
    .then(pageOf<UserSummary>);
}

/**
 * @param active whether the composer this belongs to has been touched at all.
 *   An event's people are fetched once it is true, before the author types
 *   `@`; on a feed page every card mounts a composer, and fetching for all of
 *   them on mount cost one request each on a page nobody had clicked into.
 *   A group's members are asked for as the name is typed: every person served
 *   counts against the day's allowance (backend people-allowance.ts).
 * @param eventId a GROUPLESS event (OSO-1643): its discussion names its
 *   organizers and the people going or interested
 *   (`GET /events/{id}/mention-candidates`, the whole list in one read) in
 *   place of a group's members, and `groupRef` is not asked.
 */
export function useUserSearch(
  term: string,
  groupRef?: string | number,
  active = true,
  eventId?: number | null,
): UserSummary[] {
  return useUserSearchState(term, groupRef, active, eventId).users;
}

/**
 * `useUserSearch`, and whether the list is the answer to `term` (`settled`):
 * false while a group's answer to it is still to come. @-tagging needs it to
 * tell "nobody matched" from "not answered yet" when a space is typed
 * (`RichTextInput`, OSO-2363).
 */
export function useUserSearchState(
  term: string,
  groupRef?: string | number,
  active = true,
  eventId?: number | null,
): { users: UserSummary[]; settled: boolean } {
  const ref = groupRef === undefined || eventId != null ? "" : String(groupRef);

  const { data: eventPeople } = useQuery({
    queryKey: ["v1", "event-mention-candidates", eventId ?? 0],
    queryFn: () =>
      thetaApi.http
        .GET("/events/{id}/mention-candidates", { params: { path: { id: eventId! } } })
        .then(dataOf<UserSummary[]>),
    enabled: active && eventId != null,
    staleTime: 60 * 1000,
    retry: retryUnlessRefused,
  });

  /**
   * YOUR CONTACTS FIRST AMONG THE PEOPLE YOU COULD TAG ANYWAY (OSO-2363,
   * Kontakter R15), and NEVER A CONTACT WHO IS NOT ONE OF THEM: a tag is for
   * the group's members or the event's people, and a contact outside them
   * must not be offered, not even until the server has answered. So a
   * contact shows at the keystroke only once an earlier answer for THIS
   * group has listed them (`known`), or the event's people do; otherwise the
   * server's answer brings them, first, as it ranks contacts first.
   */
  // Read once an @-query is typed, not for every composer on the page.
  const book = useContactBook(active && term.length > 0);
  const contacts = useMemo(() => new Set(book.map((u) => u.id)), [book]);
  const localResults = useMemo(
    () => (eventPeople && term.length >= 1 ? filterLocally(eventPeople, term, contacts) : EMPTY),
    [eventPeople, term, contacts],
  );

  const debounced = useDebounced(term, 200);
  // Everybody a shorter term matches is known ("an" gave all of them), so
  // "ann" is among them: narrowed here at once, and not asked for or counted
  // again. An answer with more behind it is NOT narrowed: Enter would pick, and
  // notify, whoever of its people happened to match.
  const qc = useQueryClient();
  const key = (t: string) => ["v1", "user-search", ref, t];
  const complete = Array.from({ length: term.length }, (_, i) => qc.getQueryData<Page<UserSummary>>(key(term.slice(0, i + 1))))
    .find((page) => page && !page.hasMore);
  const { data: remote, isError: failed, isFetching } = useQuery({
    queryKey: key(debounced),
    queryFn: () => searchUsers(ref, debounced),
    enabled: active && ref.length > 0 && debounced.length >= 1 && !complete,
    staleTime: 60 * 1000,
    retry: retryUnlessRefused,
  });

  if (eventId != null) return { users: localResults, settled: eventPeople !== undefined };
  if (term.length < 1) return { users: EMPTY, settled: true };
  if (complete) return { users: filterLocally(complete.items, term, contacts), settled: true };
  const known = new Set(
    qc.getQueriesData<Page<UserSummary>>({ queryKey: ["v1", "user-search", ref] }).flatMap(([, page]) => page?.items.map((u) => u.id) ?? []),
  );
  const mine = matchPeople(book, term);
  const answer = debounced === term ? remote : undefined;
  const users = contactsFirst<UserSummary>(mine, answer?.items, {
    current: answer !== undefined,
    hasMore: answer?.hasMore,
    confirmed: known,
    isContact: (u) => contacts.has(u.id),
  }).slice(0, MAX_SUGGESTIONS);
  // No group, nothing to ask: settled on nobody (`GET /users` needs a scope).
  // A failed search is settled too, once it is not being asked again: nothing more is coming (a 429 lasts the day).
  return { users, settled: answer !== undefined || ref.length === 0 || (debounced === term && failed && !isFetching) };
}
