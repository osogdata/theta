import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { searchCursorMismatch } from "../../../next-app/lib/searchTypes";
import { useLocalSearchParams, useNavigation } from "expo-router";
import type { NativeStackNavigationOptions } from "expo-router/native-stack";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { SearchBarCommands } from "react-native-screens";

import { memberCountLabel } from "../../../next-app/lib/counts";
import { formatShortDateTime, THETA_TIME_ZONE } from "../../../next-app/lib/dates";
import { snippetRuns } from "../../../next-app/lib/searchSnippet";
import { matchPeople, PEOPLE_SEARCH_MAX, peopleSearched } from "../../../next-app/lib/peopleMatch";
import { scopeGroupId } from "../../../next-app/lib/searchScope";
import { readStored, RECENT_SEARCHES, writeStored } from "../cache";
import { FIXTURES } from "../config";
import { Avatar } from "../ui/Avatar";
import { timeAgo } from "../dm/format";
import { isSignedOut, useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { serverMessage } from "../comments/hooks";
import { useContactBook } from "../contacts/book";
import type { UserSummary } from "../dm/types";
import { useTheme } from "../ui/theme";
import { useGroup } from "../group/hooks";
import { PageFooter, useDebounced } from "../group/ui";
import { Segmented } from "../ui/Segmented";
import { SearchField } from "../ui/SearchField";
import { GroupTile } from "../groups/GroupTile";
import { monthBadge } from "../events/format";
import { useLocale, useT } from "../i18n";
import common from "../i18n/messages/common";
import m from "../i18n/messages/search";
// The people's words (OSO-1427) are the web's search row's, shared.
import rowMessages from "../../../next-app/lib/i18n/messages/cSearch";
import { useShell } from "../shell/Shell";
import { ListScreen, NavRow, Section, SectionHeading } from "../ui/List";
import { Text } from "../ui/Text";
import { Arrive, Loader, useLoadGate } from "../ui/Loading";
import type { SearchHit, SearchType } from "./api";
import { Ionicons } from "../ui/icons";
import { EDGE } from "../ui/layout";
import { LoadFailed } from "../ui/LoadFailed";
import { NameBadge } from "../profile/MitidBadge";
import verifiedName from "../i18n/messages/verifiedName";

/** The server's own floor (`GET /search`): below it the answer is an empty page. */
const MIN_TERM = 1;
/** …and its floor for people (`PEOPLE_SEARCH_MIN_LENGTH`): one letter under Personer finds nobody. */
const MIN_PEOPLE_TERM = 2;

const NO_HITS: SearchHit[] = [];

/** A contact as the search's own person row (`SearchUserHit`, backend modules/discovery/serialize.ts). */
function contactHit(user: UserSummary): SearchHit {
  return { resultType: "user", id: user.id, title: user.name ?? "", user, sharedGroups: null, permalink: `/profil/${user.id}` };
}
const RECENT_MAX = 8;
const FILTERS = ["all", "groups", "posts", "events", "users"] as const;
type Filter = (typeof FILTERS)[number];

/**
 * SØG — the web's `/soeg`, native (OSO-973, spec 2026-10-09 §1.2), pushed from
 * the magnifier at the right of the feed's "Theta" row (OSO-990).
 *
 * Before typing: your last few searches, kept on this phone and removable one
 * by one, and "Udforsk grupper". While typing: `GET /search`,
 * debounced as the web's 300 ms, in the server's one ranked list, with the
 * web's chips — Alle · Grupper · Opslag · Begivenheder · Personer — over
 * `?types=`. A hit opens the app's own screen for it through
 * `openPath(permalink)`, the same route table every link goes through. On
 * Alle, people are ranked in among the rest, with the groups you share
 * (OSO-1427), as on the web.
 *
 * A term is remembered when it is searched for (the keyboard's Søg) or a hit
 * of it is opened — not on every keystroke, which would fill the list with
 * half-typed prefixes.
 *
 * The field is the header's own search bar on iOS, `placement: "stacked"`
 * (OSO-790: iOS 26 otherwise hides it behind the dock), and the shared
 * SearchField on Android, as on every other search screen.
 */
/**
 * A refusal the server explains and that asking again AT ONCE does not help: the search took too long and was
 * stopped (OSO-1117), or a 429, too many requests or the day's allowance of people.
 */
const explained = (e: unknown) =>
  e instanceof ApiError &&
  ["searchTimedOut", "rateLimited"].includes((e.body as { error?: { code?: string } } | null)?.error?.code ?? "");

export function SearchScreen() {
  const t = useTheme();
  const tm = useT(m);
  const tc = useT(common);
  const api = useApi();
  const { openPath, dockSpace, me } = useShell();
  const navigation = useNavigation<{
    setOptions: (o: Partial<NativeStackNavigationOptions>) => void;
    addListener: (e: "transitionEnd", f: (e: { data?: { closing?: boolean } }) => void) => () => void;
  }>();
  // A link's `/soeg?q=…&type=…` (the web's shareable search) opens on that
  // term and chip. Every open is a fresh screen (no `getId`), so the params
  // are read once.
  const params = useLocalSearchParams<{ q?: string; type?: string; gruppe?: string }>();
  const [query, setQuery] = useState(params.q ?? "");
  /**
   * "SØG I {GRUPPE}" (OSO-1282): `?gruppe=` — the group card's magnifier, or
   * the web's `/soeg?gruppe=` — searches one group's posts and events, with
   * the web's pill to remove. A group that does not answer is no scope at
   * all, rather than a pill-less search that finds nothing. Groups and
   * people are not searched inside a group, so neither are their chips
   * offered, and a link's `type=groups` or `type=users` starts on Alle:
   * removing the pill must not bring back a chip the reader never saw chosen.
   */
  const [scopeId, setScopeId] = useState(() => scopeGroupId(params.gruppe));
  const scopeQuery = useGroup(scopeId ? String(scopeId) : undefined);
  const scoped = scopeId != null && !scopeQuery.isError;
  const scopeName = scoped ? scopeQuery.data?.name : undefined;
  const filters = scoped ? FILTERS.filter((f) => f !== "groups" && f !== "users") : FILTERS;
  const [filter, setFilter] = useState<Filter>(() => {
    const seeded = FILTERS.find((f) => f === params.type) ?? "all";
    return (seeded === "groups" || seeded === "users") && scopeId != null ? "all" : seeded;
  });
  const removeScope = () => {
    setScopeId(null);
    // The pill and its × are gone, so VoiceOver/TalkBack is told what the field searches now.
    AccessibilityInfo.announceForAccessibility(tm.pill);
  };
  const term = useDebounced(query.trim(), 300);
  const active = term.length >= MIN_TERM;
  const recent = useRecentSearches(me?.id);
  const bar = useRef<SearchBarCommands>(null);
  const focusedOnce = useRef(false);

  const client = useQueryClient();
  const queryKey = ["search", term, filter, scoped ? scopeId : null];
  const q = useInfiniteQuery({
    queryKey,
    initialPageParam: "",
    // `signal`: the request for "a" is dropped once the term is "ab" (the web's useSiteSearch).
    queryFn: async ({ pageParam, signal }) => {
      const res = await api.search(
        {
          q: term,
          types: filter === "all" ? undefined : (filter as SearchType),
          cursor: pageParam || undefined,
          inGroup: scoped ? scopeId : undefined,
          people: filter === "all",
        },
        signal,
      );
      return { rows: res.data, next: res.page?.hasMore ? (res.page.nextCursor ?? null) : null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
    enabled: active,
    // A quick back from a hit finds the list as it was.
    staleTime: 60_000,
    // A search that hit its ceiling is not tried again by itself: it would take as long again.
    retry: (n, e) => !searchCursorMismatch(e) && !isSignedOut(e) && !explained(e) && n < 2,
  });
  // Nothing for a second, then the loader; the results fade in (`ui/Loading`) — a new search's too.
  const loadMore = async () => {
    const next = await q.fetchNextPage();
    if (next.isFetchNextPageError && searchCursorMismatch(next.error)) {
      await client.resetQueries({ queryKey, exact: true });
    }
  };
  const gate = useLoadGate(!q.isLoading);
  const found = active ? (q.data?.pages.flatMap((p) => p.rows) ?? []) : NO_HITS;
  /**
   * YOUR CONTACTS FIRST AMONG THE PEOPLE, AT ONCE (OSO-2363, Kontakter R15):
   * matched on the phone at each keystroke, before the pause the search waits
   * for, and drawn as person rows at the top; the server's hits follow, a
   * contact it found too in the contact's place (its row knows the groups you
   * share), nobody twice. The server ranks contacts above everything as well,
   * so the rows do not move when it answers. Only where people are searched:
   * Alle and Personer, not inside a group, signed in.
   */
  const typedNow = query.trim();
  // People are searched here: Alle and Personer, not inside a group, signed in (the web's `withPeople`).
  const withPeople = !scoped && !!me && (filter === "all" || filter === "users");
  // Read once people are typed for, then kept.
  const book = useContactBook(withPeople && typedNow.length > 0);
  // Gated here too, not only through the book: on Opslag, inside a group, no contact row at all.
  const matched = useMemo(
    () => (withPeople && typedNow ? matchPeople(book, typedNow).map(contactHit) : NO_HITS),
    [withPeople, book, typedNow],
  );
  /**
   * An answer to what is typed now that searched people (a word of two
   * letters as folded, `peopleSearched`) and listed fewer than its 20 of
   * them, or a stranger among them, names every contact the server would
   * show: it ranks them above everything. A contact missing from it is not
   * one (deactivated, suspended), and goes. Any other answer cannot tell
   * ("j" searches no people; 20 contacts may stop short of yours), and keeps
   * them.
   */
  const contactHits = useMemo(() => {
    if (term !== typedNow || !q.data || !peopleSearched(typedNow)) return matched;
    const users = found.filter((h) => h.resultType === "user");
    const contacts = new Set<number>(book.map((u) => u.id));
    if (users.length >= PEOPLE_SEARCH_MAX && users.every((h) => contacts.has(h.id))) return matched;
    const shown = new Set<number>(users.map((h) => h.id));
    return matched.filter((h) => shown.has(h.id));
  }, [matched, term, typedNow, q.data, found, book]);
  const hits = useMemo(() => {
    if (contactHits.length === 0) return found;
    const theirs = new Map<number, SearchHit>(found.flatMap((h) => (h.resultType === "user" ? [[h.id, h] as const] : [])));
    const mine = new Set<number>(contactHits.map((h) => h.id));
    return [...contactHits.map((h) => theirs.get(h.id) ?? h), ...found.filter((h) => !(h.resultType === "user" && mine.has(h.id)))];
  }, [found, contactHits]);
  const showing = active || contactHits.length > 0;
  const tr = useT(rowMessages);

  // The answer is not a new screen, so VoiceOver/TalkBack is told it (the web's role="status").
  const firstPage = active ? q.data?.pages[0] : undefined;
  useEffect(() => {
    if (!firstPage) return;
    // Your contacts drawn above it count too: never "Ingen resultater" over a list of them.
    const mine = new Set<number>(firstPage.rows.flatMap((h) => (h.resultType === "user" ? [h.id] : [])));
    const shown = firstPage.rows.length + contactHits.filter((h) => !mine.has(h.id)).length;
    AccessibilityInfo.announceForAccessibility(
      shown
        ? tm.results(shown)
        : filter === "users" && term.length < MIN_PEOPLE_TERM
          ? tr.peopleMinLength
          : tm.noResults(term),
    );
  }, [firstPage]); // eslint-disable-line react-hooks/exhaustive-deps

  // Through a ref, so `remember` — and the header options that hold it — do not change per keystroke.
  const latest = useRef(query);
  latest.current = query;
  const { add } = recent;
  const remember = useCallback(() => add(latest.current.trim()), [add]);
  const open = (hit: SearchHit) => {
    remember();
    openPath(hit.permalink);
  };
  const searchFor = (text: string) => {
    setQuery(text);
    bar.current?.setText(text);
  };

  useLayoutEffect(() => {
    navigation.setOptions({
      title: tm.title,
      headerSearchBarOptions:
        Platform.OS === "ios"
          ? {
              ref: bar,
              placeholder: scopeName ? tm.scopedTo(scopeName) : tm.pill,
              onChangeText: (e) => setQuery(e.nativeEvent.text),
              onSearchButtonPress: remember,
              onCancelButtonPress: () => setQuery(""),
              placement: "stacked",
              hideWhenScrolling: false,
              // The back chevron stays while typing: this screen IS the search.
              hideNavigationBar: false,
              autoCapitalize: "none",
            }
          : undefined,
    });
  }, [navigation, tm, remember, scopeName]);

  // iOS, once the screen has slid in: an empty field takes the keyboard
  // (Android's autoFocus, also first mount only); a term — a link's `?q=`, or the search you come back
  // to from a hit — is put in the bar, which holds no value of its own.
  useEffect(
    () =>
      navigation.addListener("transitionEnd", (e) => {
        if (e.data?.closing) return;
        if (latest.current) bar.current?.setText(latest.current);
        // The keyboard only on the way in — not back from "Udforsk grupper".
        else if (!focusedOnce.current) bar.current?.focus();
        focusedOnce.current = true;
      }),
    [navigation],
  );

  return (
    <ListScreen dockSpace={dockSpace} keyboardDismissMode="on-drag">
      {Platform.OS !== "ios" && (
        <SearchField value={query} onChangeText={setQuery} placeholder={scopeName ? tm.scopedTo(scopeName) : tm.pill} autoFocus={!query} onSubmitEditing={remember} style={styles.field} />
      )}
      {/* Under the field rather than in it: on iOS the field is the header's own search bar. */}
      {scopeName && (
        <View style={styles.scopeRow}>
          <View style={[styles.scope, { backgroundColor: t.primaryMuted }]}>
            <Text numberOfLines={1} style={{ color: t.primary, fontSize: 14, fontWeight: "500", flexShrink: 1 }}>
              {tm.scopedTo(scopeName)}
            </Text>
            <Pressable
              onPress={removeScope}
              accessibilityRole="button"
              accessibilityLabel={tm.removeScope(scopeName)}
              hitSlop={6}
              style={styles.scopeRemove}
            >
              <Ionicons name="close" size={18} color={t.primary} />
            </Pressable>
          </View>
        </View>
      )}
      {showing ? (
        <>
          {/* As wide as its words, and scrolled sideways when large text makes it wider than the phone. */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            <Segmented
              options={filters.map((key) => ({ key, label: { all: tm.filterAll, groups: tm.filterGroups, posts: tm.filterPosts, events: tm.filterEvents, users: tr.people }[key] }))}
              value={filter}
              onChange={setFilter}
              accessibilityLabel={tm.showResults}
              style={{ marginHorizontal: 0, marginTop: 0 }}
            />
          </ScrollView>
          {!gate.show && contactHits.length === 0 ? (
            <Loader label={tm.searching} />
          ) : q.isLoadingError ? (
            // What happened, never "no results": the ceiling in the server's words, with no "Prøv igen"
            // (it would take as long again); anything else as unknown, which may work a second time.
            <LoadFailed
              style={styles.state}
              error={q.error}
              onRetry={() => q.refetch()}
              failed={{ title: tm.failed }}
              answers={q.error instanceof ApiError && explained(q.error) ? {
                [q.error.status]: {
                  title: serverMessage(q.error, tm.failed),
                  icon: "time-outline",
                  // Too many requests is over in a minute (and has the day's allowance's status).
                  action: q.error.status === 429 ? { label: tc.tryAgain, onPress: () => void q.refetch() } : undefined,
                },
              } : {}}
            />
          ) : hits.length === 0 ? (
            <Text style={[styles.empty, { color: t.subtle }]}>
              {filter === "users" && term.length < MIN_PEOPLE_TERM ? tr.peopleMinLength : tm.noResults(term)}
            </Text>
          ) : (
            <Arrive fade={gate.fade}>
              {/* The results' own heading (WCAG 1.3.1), with what was searched for. */}
              <SectionHeading title={tm.resultsFor(typedNow)} asTyped />
              <Section>
                {hits.map((hit) => (
                  <HitRow key={`${hit.resultType}-${hit.id}`} hit={hit} onPress={() => open(hit)} />
                ))}
              </Section>
              {filter === "users" && found.length >= 20 && !q.hasNextPage && (
                <Text style={[styles.empty, { color: t.subtle }]}>{tr.peopleTypeMore}</Text>
              )}
              <PageFooter loading={q.isFetchingNextPage} failed={q.isFetchNextPageError} onRetry={loadMore}>
                {q.hasNextPage ? (
                  <Pressable onPress={loadMore} accessibilityRole="button" style={styles.more}>
                    <Text style={{ color: t.primary, fontSize: 15, fontWeight: "500" }}>{tm.showMore}</Text>
                  </Pressable>
                ) : null}
              </PageFooter>
            </Arrive>
          )}
        </>
      ) : (
        <>
          <Section title={tm.recent}>
            {recent.terms.map((s) => (
              <View key={s} style={styles.recentRow}>
                <Pressable onPress={() => searchFor(s)} accessibilityRole="button" style={styles.recentTerm}>
                  <Ionicons name="time-outline" size={20} color={t.subtle} />
                  <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, flexShrink: 1 }}>
                    {s}
                  </Text>
                </Pressable>
                <Pressable onPress={() => recent.remove(s)} accessibilityRole="button" accessibilityLabel={tm.removeRecent(s)} style={styles.remove}>
                  <Ionicons name="close" size={20} color={t.subtle} />
                </Pressable>
              </View>
            ))}
          </Section>
          <Section>
            {/* The directory's web path; the route table opens it natively (`/udforsk`). */}
            <NavRow label={tm.explore} icon="compass-outline" onPress={() => openPath("/grupper")} />
          </Section>
        </>
      )}
    </ListScreen>
  );
}

/**
 * Your last searches, newest first, on this phone and per member (the next
 * one to sign in starts empty) — kept as the feed's dismissed banners are
 * (src/cache.ts `readStored`), and removed at sign-out (`forgetEverything`).
 * Nothing is read or written until the member is known: a cold-start link can
 * open this screen before `me` is in, and a file named for nobody would be
 * read as somebody's. Fixture mode stores nothing, so it starts on two.
 */
function useRecentSearches(userId: number | undefined) {
  const key = userId == null ? null : `${RECENT_SEARCHES}${userId}`;
  const read = (k: string | null) => (k == null ? [] : (readStored<string[]>(k) ?? (FIXTURES ? ["haven", "lastcykel"] : [])));
  const [state, setState] = useState(() => ({ key, terms: read(key) }));
  // The member arrived (or changed): their own list, read afresh.
  if (state.key !== key) setState({ key, terms: read(key) });
  const save = useCallback(
    (next: (prev: string[]) => string[]) =>
      setState((prev) => {
        if (prev.key == null) return prev;
        const terms = next(prev.terms);
        writeStored(prev.key, terms);
        return { ...prev, terms };
      }),
    [],
  );
  return {
    terms: state.terms,
    // The same term in another case is the same search: the newest spelling wins.
    add: useCallback(
      (term: string) => {
        if (term.length >= MIN_TERM) save((prev) => [term, ...prev.filter((s) => s.toLocaleLowerCase("da") !== term.toLocaleLowerCase("da"))].slice(0, RECENT_MAX));
      },
      [save],
    ),
    remove: useCallback((term: string) => save((prev) => prev.filter((s) => s !== term)), [save]),
  };
}

/**
 * ONE HIT — the web's SearchResultRow: what leads (the author's round face,
 * the group's square picture, the event's calendar leaf), a bold first line, a
 * line of context, and for a post or a comment the passage that matched with
 * the matched words in bold. The snippet is text plus ranges, never markup (`snippetRuns`).
 *
 * The context line opens with the kind — "Opslag i …", "Gruppe · 12
 * medlemmer", "Begivenhed · …" — so a row says what it is in words as well as
 * by shape, and the words are in its accessibility label.
 */
function HitRow({ hit, onPress }: { hit: SearchHit; onPress: () => void }) {
  const t = useTheme();
  const tm = useT(m);
  const tr = useT(rowMessages);
  const tn = useT(verifiedName);
  const locale = useLocale();
  let leading: React.ReactNode;
  let name: string;
  let meta: (string | false | null | undefined)[];
  let snippet: React.ReactNode = null;
  let snippetText: string | null = null;
  let heading: string | null = null;
  // "Navn bekræftet" by a person's name: a person, or a post's or comment's author when not anonymous.
  let confirmed = false;
  if (hit.resultType === "post" && hit.author === undefined) {
    // A server older than OSO-499 (the app can be updated before it): no
    // author field at all — which is not anonymous — so the row as it was.
    leading = (
      <View style={[styles.icon, { borderRadius: 20, backgroundColor: t.surface2 }]}>
        <Ionicons name="chatbubble-outline" size={20} color={t.muted} />
      </View>
    );
    name = hit.title;
    meta = [tm.postInGroup(hit.group.name), timeAgo(hit.createdAt, locale)];
  } else if (hit.resultType === "post" || hit.resultType === "comment") {
    leading = <Avatar user={hit.author} size={40} />;
    name = hit.author?.name ?? tm.anonymous;
    confirmed = !!hit.author?.nameVerified;
    // A comment whose text matched (OSO-1583) is a post's row that says so.
    const comment = hit.resultType === "comment";
    meta = [comment ? tr.commentInGroup(hit.group.name) : tm.postInGroup(hit.group.name), timeAgo(hit.createdAt, locale)];
    // The author's own title heads the passage, or which post a comment is
    // on; without either the label would only repeat the start of the body,
    // so the passage stands alone.
    heading = (comment ? hit.post.excerpt && tr.commentOn(hit.post.excerpt) : hit.postTitle) || null;
    snippetText = hit.snippet?.text ?? (heading ? null : hit.title);
    snippet = hit.snippet
      ? snippetRuns(hit.snippet).map((run, i) =>
          run.hit ? (
            <Text key={i} style={{ color: t.text, fontWeight: "600" }}>
              {run.text}
            </Text>
          ) : (
            run.text
          ),
        )
      : heading
        ? null
        : hit.title;
  } else if (hit.resultType === "user") {
    // A person (OSO-1427): their face, and the groups you share, "2 fælles grupper · Dagens Fugl, Hestebønner".
    leading = <Avatar user={hit.user} size={40} />;
    name = hit.title;
    confirmed = !!hit.user.nameVerified;
    meta = hit.sharedGroups
      ? [tr.sharedGroups(hit.sharedGroups.total), hit.sharedGroups.groups.map((g) => g.name).join(", ")]
      : [tr.person];
  } else if (hit.resultType === "group") {
    leading = <GroupTile id={hit.id} name={hit.title} cover={hit.coverImageUrl} size={40} />;
    name = hit.title;
    // `memberCount`: absent from a server older than it (the app can be updated first).
    meta = [tm.group, typeof hit.memberCount === "number" && memberCountLabel(hit.memberCount, locale), hit.privacyLevel !== "public_group" && tm.private];
  } else {
    // The event card's calendar leaf, row-sized; the context line says the date in words.
    const { month, day } = monthBadge(hit.startsAt, locale);
    leading = (
      <View style={[styles.icon, styles.leaf, { borderColor: t.border }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text maxFontSizeMultiplier={1.2} style={[styles.leafMonth, { color: t.danger }]}>
          {month}
        </Text>
        <Text maxFontSizeMultiplier={1.2} style={[styles.leafDay, { color: t.text }]}>
          {day}
        </Text>
      </View>
    );
    name = hit.title;
    meta = [tm.event, formatShortDateTime(hit.startsAt, locale, THETA_TIME_ZONE), hit.group && tm.inGroup(hit.group.name), hit.isPrivate && tm.private];
  }
  const context = meta.filter(Boolean).join(" · ");
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[name, confirmed && tn.badge, context, heading, snippetText].filter(Boolean).join(", ")}
      style={({ pressed }) => [styles.hit, pressed && { backgroundColor: t.surface2 }]}
    >
      {leading}
      <View style={styles.hitBody}>
        <View style={styles.nameLine}>
          <Text numberOfLines={1} style={{ color: t.text, fontSize: 15, fontWeight: "600", flexShrink: 1 }}>
            {name}
          </Text>
          {confirmed && <NameBadge size={15} />}
        </View>
        <View style={styles.meta}>
          {(hit.resultType === "post" || hit.resultType === "comment") && <GroupTile id={hit.group.id} name={hit.group.name} cover={hit.groupCoverImageUrl} size={16} />}
          <Text numberOfLines={1} style={{ color: t.muted, fontSize: 13, flexShrink: 1 }}>
            {context}
          </Text>
        </View>
        {heading && (
          <Text numberOfLines={1} style={{ color: t.text, fontSize: 14, fontWeight: "600", marginTop: 2 }}>
            {heading}
          </Text>
        )}
        {snippet !== null && (
          <Text numberOfLines={2} style={{ color: t.muted, fontSize: 14, lineHeight: 19, marginTop: 2 }}>
            {snippet}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  nameLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  field: { marginHorizontal: EDGE, marginTop: 0, marginBottom: 12 },
  scopeRow: { flexDirection: "row", paddingHorizontal: EDGE, paddingBottom: 12 },
  // The pill and its × together are the 44pt the × needs.
  scope: { flexDirection: "row", alignItems: "center", minHeight: 44, maxWidth: "100%", borderRadius: 22, paddingLeft: 14 },
  scopeRemove: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  chips: { paddingHorizontal: EDGE, paddingBottom: 12 },
  state: { alignItems: "center", gap: 12, paddingTop: 48 },
  empty: { fontSize: 14, textAlign: "center", paddingTop: 48, paddingHorizontal: 32 },
  more: { minHeight: 44, alignItems: "center", justifyContent: "center", marginTop: -12, marginBottom: 12 },
  recentRow: { flexDirection: "row", alignItems: "center", minHeight: 48 },
  // The page's EDGE, as the field and chips above: one left edge down the page.
  recentTerm: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingLeft: EDGE },
  remove: { width: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
  hit: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: EDGE, paddingVertical: 12, minHeight: 64 },
  hitBody: { flex: 1, minWidth: 0, gap: 2 },
  meta: { flexDirection: "row", alignItems: "center", gap: 6 },
  icon: { width: 40, height: 40, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  leaf: { borderWidth: 1 },
  leafMonth: { fontSize: 10, fontWeight: "700", lineHeight: 12 },
  leafDay: { fontSize: 15, fontWeight: "700", lineHeight: 18 },
});
