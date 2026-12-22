"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Page, UserSummary } from "@theta/api-client";
import { thetaApi, dataOf, pageOf } from "@/lib/api/theta";
import { retryUnlessRefused } from "./queryRetry";
import { useDebounced } from "./useDebounced";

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
const EMPTY: UserSummary[] = [];

/** Rank an event's people, or the last answer while the next is on its way, the way a person expects their own typing to rank. */
function filterLocally(users: UserSummary[], term: string): UserSummary[] {
  const q = term.toLowerCase();
  const scored: { user: UserSummary; rank: number }[] = [];
  for (const user of users) {
    const name = (user.name ?? "").toLowerCase();
    if (!name) continue;
    let rank: number;
    if (name.startsWith(q)) rank = 0;
    else if (name.split(/\s+/).some((word) => word.startsWith(q))) rank = 1;
    else if (name.includes(q)) rank = 2;
    else continue;
    scored.push({ user, rank });
  }
  scored.sort((a, b) => a.rank - b.rank);
  return scored.slice(0, MAX_SUGGESTIONS).map((s) => s.user);
}

function searchUsers(inGroup: string, q: string): Promise<Page<UserSummary>> {
  return thetaApi.http
    .GET("/users", { params: { query: { inGroup, q, limit: MAX_SUGGESTIONS } } })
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

  const localResults = useMemo(
    () => (eventPeople && term.length >= 1 ? filterLocally(eventPeople, term) : EMPTY),
    [eventPeople, term],
  );

  // The first letter at once: its answer is what the next letters narrow.
  const settled = useDebounced(term, 200);
  const debounced = term.length === 1 ? term : settled;
  const { data: remote, isPlaceholderData } = useQuery({
    queryKey: ["v1", "user-search", ref, debounced],
    queryFn: () => searchUsers(ref, debounced),
    enabled: active && ref.length > 0 && debounced.length >= 1,
    staleTime: 60 * 1000,
    retry: retryUnlessRefused,
    // The last answer in this group stays while the next is on its way, so the
    // list does not shut between letters and Enter still picks (not a new line).
    placeholderData: (last, query) => (query?.queryKey[2] === ref ? last : undefined),
  });

  const results = useMemo(() => {
    if (!remote || term.length < 1) return EMPTY;
    return debounced === term && !isPlaceholderData ? remote.items : filterLocally(remote.items, term);
  }, [remote, term, debounced, isPlaceholderData]);

  return eventId != null ? localResults : results;
}
