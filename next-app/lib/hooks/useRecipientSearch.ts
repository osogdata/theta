"use client";

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ThetaError, type Page } from "@theta/api-client";
import { searchRecipients, type UserSearchResult } from "../api/messages";
import { errorText } from "../errors";
import { useDebounced } from "./useDebounced";
import { retrySearch, retryUnlessRefused } from "./queryRetry";
import { useContactBook } from "./useContacts";
import { contactsFirst, matchPeople } from "../peopleMatch";

const EMPTY: UserSearchResult[] = [];

/**
 * Recipient lookup for the DM picker.
 *
 * `GET /users?messageableBy=me` is the people you may write to (§1.4 makes
 * the scope mandatory), so the picker never offers someone the send would
 * refuse — which is exactly why the legacy code had to avoid the anonymous,
 * unscoped `/theta/users/search`. Since OSO-1576 that is the DM policy itself:
 * people you share a group with, and — for a typed name only, never as a
 * list to browse — anybody else who takes messages from strangers, ranked
 * below them. `sharedGroupsOnly` keeps a group invitation's picker to shared
 * groups. The hand-rolled debounce-and-cancel is a cached, debounced query
 * now; react-query drops the answer to a term the user has already typed past.
 *
 * `truncated` IS READ, and that is the whole difference from a bare
 * `data.items`. This does not page — a dropdown under a search box is a "type
 * more" affordance — so `hasMore` is the route telling the caller that the
 * answer it just gave is incomplete. `lib/api/messages.ts` asks for the
 * route's maximum precisely so that flag means "narrow the term", not "we
 * asked for twenty"; the picker then has something honest to say instead of
 * showing a full-looking list the person they want is simply absent from.
 */
export function useRecipientSearch(
  term: string,
  /** A group's slug narrows the search to its members (OSO-890). */
  inGroup?: string,
  /** The viewer too, ranked like anyone else — "Ny besked" only. */
  includeSelf = false,
  /** Shared groups only (OSO-1576) — a group invitation by name. */
  sharedGroupsOnly = false,
  /**
   * Asked with nothing typed too (Kontakter, OSO-2340): the server then lists
   * your contacts first, so a picker shows them as it opens.
   */
  browse = false,
  /** A group's id: leave its members out (OSO-2343), for its invitation picker. */
  notInGroup?: string,
  /** An event's id: only whom its "Inviter personer" would add (OSO-2342). */
  invitableToEvent?: number,
  /**
   * A picker that browses (`browse` will be asked once it is wanted): with
   * rules of its own, its list for an empty field is read in the background
   * at once (OSO-2363), so the contacts it offers are confirmed before
   * anybody types, and show at the first keystroke.
   */
  browses = false,
): {
  results: UserSearchResult[];
  truncated: boolean;
  /** The server has answered the term in the field — only then may "nobody" be said. */
  answered: boolean;
  /** Why the search for the term in the field failed — never "nobody" either. */
  failed: SearchFailure | SearchRefusal | null;
} {
  const typed = term.trim();
  const trimmed = useDebounced(typed, 200);
  const qc = useQueryClient();
  const scope = [inGroup ?? "", includeSelf, sharedGroupsOnly, notInGroup ?? "", invitableToEvent ?? 0] as const;
  /**
   * PREFETCHED, NOT SHOWN: a group's or an event's invitation reads the list
   * its empty field would show as it mounts, into the cache only, so the
   * contacts it confirms (`confirmed` below) show at the first letter typed,
   * even when the field took the focus by itself (`autoFocus`) and was never
   * clicked. The list stays shut until it is asked for. Never for a list
   * inside a group (`inGroup`): that one counts against the day's people,
   * where the list a picker opens on does not.
   */
  const prefetch = browses && !inGroup && (sharedGroupsOnly || !!notInGroup || invitableToEvent !== undefined);
  const book = useContactBook(typed.length > 0 || browse || prefetch);
  // A query, not a prefetch: when it lands, the list renders again with the contacts it confirmed.
  useQuery({
    queryKey: ["v1", "recipients", "", ...scope],
    queryFn: () => searchRecipients("", inGroup, includeSelf, sharedGroupsOnly, notInGroup, invitableToEvent),
    enabled: prefetch,
    staleTime: 60 * 1000,
    retry: retrySearch,
  });
  const { data, error, isError, isFetching, isPaused } = useQuery({
    // The group and the event go in the key: one invite list is not another's, nor Ny besked's.
    queryKey: ["v1", "recipients", trimmed, ...scope],
    queryFn: () => searchRecipients(trimmed, inGroup, includeSelf, sharedGroupsOnly, notInGroup, invitableToEvent),
    enabled: trimmed.length > 0 || browse,
    staleTime: 60 * 1000,
    retry: retrySearch,
  });
  const current = typed === trimmed && (trimmed.length > 0 || browse);
  const answered = current && data !== undefined;
  // Asked again (the term typed anew), it is searching, not failed, until the
  // answer; offline, the question cannot go out at all.
  const failed =
    current && !answered && ((isError && !isFetching) || isPaused)
      ? isPaused
        ? "offline"
        : failureOf(error, inGroup)
      : null;
  /**
   * YOUR CONTACTS AT ONCE, THE SERVER'S ANSWER BELOW (OSO-2363, Kontakter
   * R15). The contacts the term matches, by the server's own matcher
   * (`lib/peopleMatch.ts`), show at the keystroke; with nothing typed in a
   * picker that browses, all of them. The answer fills in under them, once
   * each (`contactsFirst`).
   *
   * A list with rules of its own (a group's members, a group's invitation,
   * an event's) shows only the contacts an answer for THIS list has already
   * offered (`confirmed`): the browse answer as the picker opens lists every
   * contact it would take, so after it they show at once as the name is
   * typed. Never one it has not offered: Enter takes the first row, and an
   * event's invitation drops somebody it would refuse without a word.
   *
   * Any list drops a contact that a certain answer to the term in the field
   * left out (deactivated, suspended, not reachable): `contactsFirst` says
   * when an answer is certain.
   *
   * An answer to a shorter term, shown while the debounce runs, keeps only
   * the people the term in the field still matches, in its order: otherwise
   * a row the reader has typed past sits under their contacts for 200 ms.
   * It drops nobody: only the answer to the term in the field may.
   */
  const restricted = !!inGroup || sharedGroupsOnly || !!notInGroup || invitableToEvent !== undefined;
  const local = useMemo(
    () => (typed ? matchPeople(book, typed) : browse ? book : EMPTY),
    [book, typed, browse],
  );
  const remote = useMemo(() => {
    if (!data) return undefined;
    if (current) return data.items;
    const still = new Set(matchPeople(data.items, typed).map((u) => u.id));
    return data.items.filter((u) => still.has(u.id));
  }, [data, current, typed]);
  // Read from the cache at each render: whom this list's answers, of any term, have offered.
  const confirmed = restricted
    ? new Set(
        qc
          .getQueriesData<Page<UserSearchResult>>({ queryKey: ["v1", "recipients"] })
          .filter(([key]) => key.length === 3 + scope.length && scope.every((part, i) => key[3 + i] === part))
          .flatMap(([, page]) => page?.items.map((u) => u.id) ?? []),
      )
    : undefined;
  const results = contactsFirst(local, remote, {
    current,
    hasMore: data?.hasMore,
    confirmed,
    isContact: (u) => u.isContact,
  });
  return { results: results.length ? results : EMPTY, truncated: current && !!data?.hasMore, answered, failed };
}

/** Why a people search failed, as the person can act on it (OSO-1172). */
export type SearchFailure = "offline" | "signedOut" | "noAccess" | "theta";
/** Or the server's own sentence, for a 429: the day's allowance of people, or too many requests. */
export type SearchRefusal = { said: string };

/**
 * No answer at all is the connection (`fetch` rejects with a TypeError when
 * the request never reached the server; offline, it is never sent); the
 * server's 401 is a signed-out viewer, and its 403/404 for a group
 * (`resolveScopeGroup`) is a group they are no longer in. Anything else — a
 * 5xx, a request we built wrong, our own code throwing — is Theta's.
 */
function failureOf(error: unknown, inGroup: string | undefined): SearchFailure | SearchRefusal {
  if (!(error instanceof ThetaError)) return noAnswer(error) ? "offline" : "theta";
  const said = error.status === 429 && errorText(error, "");
  if (said) return { said };
  if (error.status === 401) return "signedOut";
  if (inGroup && (error.status === 403 || error.status === 404)) return "noAccess";
  return "theta";
}

/** `fetch`'s own failure — Chrome, Firefox and Safari word it differently. */
function noAnswer(error: unknown): boolean {
  return error instanceof TypeError && /failed to fetch|networkerror|load failed/i.test(error.message);
}

/**
 * Every member of a group the viewer may write to (`hasMore` once it passes
 * the route's 100) — what "Vælg alle" picks from (OSO-890, OSO-910). Leaves
 * out the viewer and every deleted, deactivated or staged account. Kept ten minutes, and not read again when
 * the window is: up to 100 people a time count against the day's allowance.
 */
export function useGroupRecipientsQuery(groupSlug: string | undefined, enabled = true) {
  return useQuery({
    ...groupRecipients(groupSlug ?? ""),
    enabled: enabled && !!groupSlug,
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: retryUnlessRefused,
  });
}

/** The same, read when it is asked for (a press), and at most a minute old. Rejects as the query does. */
export function useReadGroupRecipients() {
  const qc = useQueryClient();
  return (groupSlug: string) => qc.fetchQuery({ ...groupRecipients(groupSlug), staleTime: 60 * 1000 });
}

const groupRecipients = (groupSlug: string) => ({
  queryKey: ["v1", "recipients", "", groupSlug],
  queryFn: () => searchRecipients("", groupSlug),
});
