"use client";

import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { components, Page } from "@theta/api-client";
import { thetaApi, pageOf } from "@/lib/api/theta";
import { useDebounced } from "./useDebounced";
import { retrySearch } from "./queryRetry";
import { useContactBook } from "./useContacts";
import { matchPeople, PEOPLE_SEARCH_MAX, peopleSearched } from "../peopleMatch";
import { searchCursorMismatch, searchTypesParam, searchWithoutCommentsIfRefused, type SearchType } from "@/lib/searchTypes";

export type { SearchType };

/**
 * SITE SEARCH — `GET /search`
 *
 * `lib/api/search.ts` existed to flatten `{groups: [...], topics: [...]}` into
 * one list the UI could render, because the header dropdown and the search
 * page had each written that flattening out by hand and could drift apart.
 * There is nothing to flatten now: the route answers ONE RANKED LIST,
 * discriminated by `resultType`, cursor-paged, and the rank formula is
 * server-owned (§1.4) rather than "groups first, then topics, in the order the
 * two arrays happened to arrive".
 *
 * EVENTS ARE IN IT. `types=posts,groups,events` is the default and the old
 * response had no arm for events at all, so the search page gained a result
 * kind by moving.
 *
 * `permalink` COMES WITH EVERY HIT, so neither surface builds
 * `/grupper/{slug}/opslag/{id}` from parts any more — which is what made a
 * result's URL a thing two files could disagree about.
 *
 * A blank term is an EMPTY PAGE, not an error, so the caller does not have to
 * guard the request; it is still not sent, because a request whose answer is
 * known is a request not worth making. One letter is a search.
 *
 * IT IS CURSOR-PAGED, AND PAGE TWO IS REACHABLE. This asked for `limit: 20`
 * through a plain `useQuery` and threw `page.hasMore` and `nextCursor` away,
 * so a common term matching sixty posts rendered twenty links with nothing
 * saying there were more and no way to get at them. Every other listing in
 * this batch gained cursor controls; this one was the listing that did not.
 * The header dropdown reads `results` and ignores the rest — a dropdown is a
 * preview and stops at the first page by simply never asking for another.
 *
 * THE DROPDOWN ASKS FOR A FEW OF EACH (`perType`, 2026-10-19). One ranked top
 * twenty filled with groups — a name match outranks any post — so the header
 * never showed a post at all. With `perType` the server cuts each type to N in
 * the one query and the dropdown shows groups, posts and events together.
 *
 * AN ANSWER NOBODY WILL READ IS CANCELLED. React Query hands `queryFn` a
 * `signal` that aborts when the query's key stops being watched — the term
 * moved on from "a" to "ab" — and passing it to `fetch` drops the old request
 * instead of letting it finish and be thrown away.
 */

type SearchHit = components["schemas"]["SearchResult"];
const MIN_TERM = 1;
/**
 * How long a search may take before the reader is shown that it is still
 * going — Nielsen's response-time limit: under a second keeps the flow and
 * needs no indicator, so a fast answer never blinks a loader on its way in.
 */
export const SLOW_SEARCH_MS = 1000;
/** Well under `MAX_PAGE_LIMIT`: a search page is read, not scrolled past. */
const PAGE_SIZE = 20;

export function useSiteSearch(
  term: string,
  type?: SearchType,
  {
    perType,
    inGroup,
    people,
  }: {
    /** The top N of each type, in one page — the header dropdown's preview. */
    perType?: number;
    /** One group's posts and events only: "Søg i {gruppe}" (OSO-1282). */
    inGroup?: number;
    /**
     * People ranked in among the rest (OSO-1427), which `GET /search` sends
     * only when asked: `types=…,users` (`searchTypesParam`).
     */
    people?: boolean;
  } = {},
) {
  const trimmed = useDebounced(term.trim(), 300);
  const enabled = trimmed.length >= MIN_TERM;

  const client = useQueryClient();
  const queryKey = ["v1", "search", trimmed, type ?? "all", perType ?? "ranked", inGroup ?? "everywhere", !!people];
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      searchWithoutCommentsIfRefused(searchTypesParam(type, !!people), (types) =>
        thetaApi.http
          .GET("/search", {
            params: {
              query: {
                q: trimmed,
                ...(perType ? { perType } : { limit: PAGE_SIZE }),
                types,
                ...(inGroup ? { inGroup } : {}),
                ...(pageParam ? { cursor: pageParam } : {}),
              },
            },
            signal,
          })
          .then(pageOf<SearchHit>),
      ),
    getNextPageParam: (last: Page<SearchHit>) => (last.hasMore ? last.nextCursor : undefined),
    enabled,
    staleTime: 60 * 1000,
    retry: retrySearch,
  });

  /**
   * YOUR CONTACTS FIRST AMONG THE PEOPLE (OSO-2363, Kontakter R15). Where
   * people are searched (Alle, Personer; never inside a group), the contacts
   * the term matches show at the keystroke, at the top, by the server's own
   * matcher (`lib/peopleMatch.ts`); the server's hits follow, a contact it
   * also found in that contact's place, as it wrote them (with the groups
   * the two share). The server ranks contacts above every other hit too, so
   * nothing moves when it answers. The header's preview keeps its few people.
   */
  const typed = term.trim();
  const withPeople = (people || type === "users") && !inGroup;
  // Read once people are searched for, and kept: not for every page with a header.
  const book = useContactBook(withPeople && typed.length > 0);
  const matched = useMemo(
    () => (withPeople && typed ? matchPeople(book, typed).slice(0, perType ?? PAGE_SIZE) : []),
    [book, typed, withPeople, perType],
  );
  const served = query.data?.pages.flatMap((page) => page.items);
  /**
   * An answer that searched people (a word of two letters, `peopleSearched`)
   * and listed fewer than its cap of them (20, or the header's few), or a
   * stranger among them, names every contact the server would show: it ranks
   * them above everything, so they come before any other hit. A contact
   * missing from it is not one (deactivated, suspended), and goes. Any other
   * answer cannot tell, and keeps them.
   */
  const mine = useMemo(() => {
    if (!served || trimmed !== typed || !peopleSearched(typed)) return matched;
    const users = served.filter((hit) => hit.resultType === "user");
    const contacts = new Set(book.map((u) => u.id));
    const certain = users.length < (perType ?? PEOPLE_SEARCH_MAX) || users.some((hit) => !contacts.has(hit.id));
    if (!certain) return matched;
    const found = new Set(users.map((hit) => hit.id));
    return matched.filter((u) => found.has(u.id));
  }, [matched, served, trimmed, typed, book, perType]);
  const loaded = useMemo(() => {
    const answer = served ?? [];
    if (mine.length === 0) return answer;
    const theirs = new Map(answer.flatMap((hit) => (hit.resultType === "user" ? [[hit.id, hit] as const] : [])));
    const top: SearchHit[] = mine.map(
      (u) =>
        theirs.get(u.id) ?? {
          resultType: "user",
          id: u.id,
          title: u.name ?? "",
          user: u,
          sharedGroups: null,
          permalink: `/profil/${u.id}`,
        },
    );
    const rest = answer.filter((hit) => !(hit.resultType === "user" && mine.some((u) => u.id === hit.id)));
    // The header's few people a kind: the contacts take their places first.
    let room = perType == null ? Infinity : perType - top.length;
    return [...top, ...rest.filter((hit) => hit.resultType !== "user" || room-- > 0)];
  }, [served, mine, perType]);
  /** "Prøv igen" pressed: the failed search runs again, still in its error state. */
  const retrying = query.isError && query.isFetching;
  /**
   * Typed, and not yet asked — the first letter included: until the pause
   * the term the query runs on is still the empty one, and "no results" must
   * not be said for a search that has not started.
   */
  const typedPast = term.trim().length >= MIN_TERM && trimmed !== term.trim();
  const isSearching = (enabled && (query.isPending || retrying)) || typedPast;
  /** The server is on it — not the reader still typing. */
  const waiting = isSearching && !typedPast;

  /** Still searching a second after the reader stopped typing. */
  const [slowFor, setSlowFor] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSlowFor(trimmed), SLOW_SEARCH_MS);
    return () => {
      clearTimeout(timer);
      // The next search, of this term too, gets its own second.
      setSlowFor(null);
    };
  }, [waiting, trimmed]);

  return {
    results: enabled || mine.length > 0 ? loaded : [],
    /** True while the user has typed past the answer we are showing. */
    isSearching,
    /**
     * The search did not answer — it hit its ceiling, or the server failed —
     * so whether anything matches is unknown, and must not read as "no
     * results". The error; `errorText` gives the server's own sentence.
     */
    failure: enabled && query.isError && !retrying && loaded.length === 0 && !typedPast ? query.error : null,
    tryAgain: () => void query.refetch(),
    /** True once the search has run past `SLOW_SEARCH_MS`: show "Søger…". */
    isSlow: waiting && slowFor === trimmed,
    /** The server's own answer to "is there more of this". */
    hasMore: enabled && query.hasNextPage,
    isLoadingMore: query.isFetchingNextPage,
    loadMore: () => void query.fetchNextPage().then((next) => {
      // Reset, not refetch: refetch would replay all previously loaded pages.
      if (next.isFetchNextPageError && searchCursorMismatch(next.error)) {
        return client.resetQueries({ queryKey, exact: true });
      }
    }),
  };
}
