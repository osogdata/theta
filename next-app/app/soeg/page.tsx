"use client";

import { Suspense, useState, useRef, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { SearchPageLoading } from "@/components/PageLoading";
import { useTitle } from "@/lib/hooks/useTitle";
import { Input } from "@/components/ui/Input";
import { Card } from "@/components/ui/Card";
import { PageHeader } from "@/components/ui/PageHeader";
import { useSiteSearch, type SearchType } from "@/lib/hooks/useSiteSearch";
import { Segmented } from "@/components/ui/Segmented";
import { useDebounced } from "@/lib/hooks/useDebounced";
import { SearchResultRow } from "@/components/SearchResultRow";
import { OverlayScrollArea, PANEL_INSET } from "@/components/ui/OverlayScrollArea";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/search";
import composeMessages from "@/lib/i18n/messages/dmsCompose";
import rowMessages from "@/lib/i18n/messages/cSearch";
import common from "@/lib/i18n/messages/common";
import { errorText } from "@/lib/errors";
import { isThetaError } from "@theta/api-client";
import { Button } from "@/components/ui/Button";
import { Loader } from "@/components/ui/Loading";
import { SearchScopePill } from "@/components/SearchScopePill";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { scopeGroupId } from "@/lib/searchScope";

/**
 * ONE RANKED LIST (§2.1). `GET /search` answers `SearchResult[]`, discriminated
 * by `resultType`, in the server's rank order — not `{groups, topics}` for the
 * client to concatenate, which is what `lib/api/search.ts` existed to undo.
 *
 * EVENTS ARE A RESULT KIND NOW: the legacy response had no arm for them.
 *
 * `permalink` comes on every hit, so this page no longer builds
 * `/grupper/{slug}/opslag/{id}` out of parts — the one thing the old shared
 * helper could not stop two surfaces disagreeing about.
 *
 * The hand-rolled debounce and its `isSearching` flag are `useSiteSearch`; the
 * request is cached and keyed by the term it answers.
 */
export default function SearchPage() {
  // `useSearchParams` suspends, which is what the boundary is for — the same
  // shape `app/grupper/page.tsx` uses.
  return (
    // Before the script reads the address: the page's own frame (`PageLoading`).
    <Suspense fallback={<SearchPageLoading />}>
      <SearchPageContent />
    </Suspense>
  );
}

/**
 * `?q=` IS THE SEARCH (OSO-506).
 *
 * The term used to live only in `useState`, which made a search something you
 * could perform and then never refer to again: `/soeg?q=nabo` opened an empty
 * page, the URL bar said `/soeg` no matter what you had typed, so a search
 * could not be sent to anyone or bookmarked — and following a result and
 * pressing Back returned you to a blank search box rather than to your results.
 *
 * `replace` RATHER THAN `push`, deliberately. Every keystroke is a search, and
 * pushing one history entry per keystroke would turn Back into a way to delete
 * your query one character at a time. Replacing keeps the URL honest about what
 * is on screen while leaving exactly one entry for this page — which is what
 * makes Back from a result land on the search you actually ran.
 *
 * It mirrors the DEBOUNCED term, not the raw one, so the URL names a search
 * whose results are on screen rather than a half-typed prefix.
 */
function SearchPageContent() {
  const t = useT(m);
  const tCompose = useT(composeMessages);
  const tRow = useT(rowMessages);
  const tc = useT(common);
  useTitle(t.title);
  const router = useRouter();
  const searchParams = useSearchParams();
  // Read ONCE, as a seed. After mount the input owns the term; re-deriving it
  // from the URL would fight the `replace` below, which changes the URL.
  const [query, setQuery] = useState(() => searchParams.get("q") ?? "");
  /**
   * `?gruppe=` IS "SØG I {GRUPPE}" (OSO-1282), carried here from the header's
   * pill: one group's posts and events, with the same pill to remove. Its
   * name is the group's document, which the group's page has usually read
   * already. A group that does not answer is no scope at all, rather than a
   * pill-less search that silently finds nothing.
   */
  const [scopeId, setScopeId] = useState(() => scopeGroupId(searchParams.get("gruppe")));
  const scopeQuery = useV1Group(scopeId ? String(scopeId) : "");
  const scoped = scopeId != null && !scopeQuery.isError;
  const scopeName = scoped ? scopeQuery.data?.name : undefined;
  // The chips (OSO-499): `?type=` beside `?q=`, so Back from a result lands on
  // the same filtered list. Anything unknown is "Alle" — and so are Grupper
  // and Personer (OSO-1427) inside a group, where neither is searched and
  // their chips are not offered: "Alle" from the start, so removing the pill
  // does not bring back a chip the reader never saw chosen.
  const [chosenType, setType] = useState<SearchType | "all">(() => {
    const seeded = searchParams.get("type");
    if ((seeded === "groups" || seeded === "users") && scopeId != null) return "all";
    return seeded === "posts" || seeded === "groups" || seeded === "events" || seeded === "users" ? seeded : "all";
  });
  // The server finds people only for someone signed in, so a signed-out
  // visitor is not offered Personer, and a link's `?type=users` is Alle.
  // Offered until `/me` has answered, so a member's chip does not pop in.
  const { data: me, isPending: mePending } = useCurrentUser();
  const signedOut = !mePending && me === null;
  const type = chosenType === "users" && signedOut ? "all" : chosenType;
  const { results, isSearching, isSlow, failure, tryAgain, hasMore, isLoadingMore, loadMore } = useSiteSearch(
    query,
    type === "all" ? undefined : type,
    // People ranked in among the rest on "Alle", as in the header and the app (OSO-1427).
    { inGroup: scoped ? scopeId : undefined, people: type === "all" },
  );
  function removeScope() {
    setScopeId(null);
    inputRef.current?.focus();
  }
  const inputRef = useRef<HTMLInputElement>(null);
  const settled = query.trim().length >= 1 && !isSearching;
  const timedOut = isThetaError(failure, "searchTimedOut");
  // The day's allowance of people is spent: the server says so, and asking again would not help.
  const spent = isThetaError(failure, "rateLimited");
  const failureText = timedOut || spent ? errorText(failure, t.failed) : t.failed;
  // A search that did not answer is not a search that found nothing (OSO-1117).
  const noResults = settled && results.length === 0 && !failure;
  // The server finds people from two characters (`PEOPLE_SEARCH_MIN_LENGTH`),
  // so one under Personer is "type more", not "nobody is called that".
  const tooShortForPeople = type === "users" && query.trim().length < 2;

  // Same 300ms `useSiteSearch` debounces the request with, so the URL and the
  // results change together.
  const debouncedQuery = useDebounced(query.trim(), 300);
  useEffect(() => {
    // Compare against the live URL rather than tracking what we last wrote:
    // this also makes arriving on `/soeg?q=nabo` a no-op instead of an
    // immediate redundant navigation.
    const live = new URLSearchParams(window.location.search);
    const wantedScope = scoped ? String(scopeId) : "";
    if (
      (live.get("q") ?? "") === debouncedQuery &&
      (live.get("type") ?? "all") === type &&
      (live.get("gruppe") ?? "") === wantedScope
    )
      return;
    const wanted = [
      debouncedQuery && `q=${encodeURIComponent(debouncedQuery)}`,
      type !== "all" && `type=${type}`,
      wantedScope && `gruppe=${wantedScope}`,
    ]
      .filter(Boolean)
      .join("&");
    router.replace(wanted ? `/soeg?${wanted}` : "/soeg", { scroll: false });
  }, [debouncedQuery, type, scoped, scopeId, router]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  /**
   * THE PAGE DOES NOT SCROLL — THE RESULTS DO. It is exactly the screen you
   * see under the header and the MitID banner (`h-below-header`), the field
   * stays at its top, and only the list scrolls, inside its card with the
   * site's own scrollbar.
   * Scrolling the whole page took the field away with it and, on a phone,
   * slid the header and the address bar away too.
   */
  return (
    <div className="h-below-header flex flex-col overflow-hidden bg-ground">
      <div className="w-full max-w-2xl mx-auto px-4 py-4 flex-1 min-h-0 flex flex-col gap-4">
        <PageHeader title={t.title} className="mb-0 shrink-0" />
        {/* The field is this row, so a "Søg i …" pill sits inside it, in
            front of what the reader types; the row shows the focus. */}
        <div className="shrink-0 flex items-center gap-1.5 pl-3 pr-1 bg-surface rounded-full border border-border has-[:focus-visible]:border-violet-300 dark:has-[:focus-visible]:border-violet-600 transition-colors">
          {scopeName && <SearchScopePill name={scopeName} onRemove={removeScope} />}
          <Input
            ref={inputRef}
            type="text"
            aria-label={scopeName ? t.scopedTo(scopeName) : t.fieldLabel}
            placeholder={scoped ? t.scopedPlaceholder : t.fieldLabel}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // Backspace in the empty field takes the pill, as in the header.
              if (e.key === "Backspace" && scoped && query === "") {
                e.preventDefault();
                removeScope();
              }
            }}
            className="flex-1 min-w-0 h-auto px-1 py-2.5 text-sm bg-transparent border-0 focus-visible:ring-0 focus:outline-none"
          />
        </div>

        <Segmented
          label={t.filterLabel}
          options={[
            { value: "all" as const, label: t.filterAll },
            ...(scoped ? [] : [{ value: "groups" as const, label: t.filterGroups }]),
            { value: "posts" as const, label: t.filterPosts },
            { value: "events" as const, label: t.filterEvents },
            ...(scoped || signedOut ? [] : [{ value: "users" as const, label: tRow.people }]),
          ]}
          value={type}
          onChange={setType}
          // Onto a second line rather than past the screen's edge: five Danish words, or a
          // reader's own letter and word spacing (WCAG 1.4.12), don't fit a phone's width.
          wrap
          className="shrink-0 self-start"
        />

        {failure != null && (
          /* What happened. The ceiling is a known cause and says so, with no
             "Prøv igen": the same search would take as long again. Anything
             else is unknown — said as unknown — and may well work a second
             time (a dropped connection, a server restarting). */
          <div className="text-center py-8 space-y-3">
            <p className="text-sm text-foreground">{failureText}</p>
            {!timedOut && !spent && (
              <Button variant="secondary" onClick={tryAgain}>
                {tc.tryAgain}
              </Button>
            )}
          </div>
        )}

        {/* The search times its own second (`useSiteSearch`); the loader
            says "Søger…" to a screen reader. */}
        {results.length === 0 && isSlow && !failure && <Loader late label={t.searching} />}

        {results.length > 0 && (
          <Card className="min-h-0 flex flex-col overflow-hidden">
            <OverlayScrollArea className="min-h-0 flex-1" inset={PANEL_INSET} thumbClassName="right-0.5">
            {results.map((result) => (
              <SearchResultRow
                key={`${result.resultType}-${result.id}`}
                result={result}
                className="px-4 py-3 border-b border-border last:border-b-0"
              />
            ))}

            {/* `GET /search` is cursor-paged. Twenty rows with nothing saying
                there are more is a list that lies about its own length. */}
            {hasMore && (
              <button
                type="button"
                onClick={loadMore}
                disabled={isLoadingMore}
                className="w-full px-4 py-3 text-sm font-medium text-primary hover:bg-surface-2 disabled:opacity-50 transition-colors"
              >
                {isLoadingMore ? t.loadingMore : t.showMoreResults}
              </button>
            )}
            {/* One term finds twenty people at most (backend `PEOPLE_SEARCH_MAX`). */}
            {type === "users" && results.length >= 20 && !hasMore && (
              <p className="px-4 py-3 text-sm text-muted-foreground">{tCompose.typeMore}</p>
            )}
            </OverlayScrollArea>
          </Card>
        )}

        {/* Always mounted, so a screen reader hears each answer as it lands —
            a live region that appears WITH its text is often not read. "No
            results" is shown; the count is for the screen reader alone. */}
        <p role="status" className={noResults ? "text-sm text-muted-foreground text-center py-8" : "sr-only"}>
          {failure
            ? failureText
            : noResults
            ? tooShortForPeople
              ? tRow.peopleMinLength
              : t.noResults(query)
            : settled && results.length > 0
              ? t.resultCount(results.length)
              : ""}
        </p>
      </div>
    </div>
  );
}
