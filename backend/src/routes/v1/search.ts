import type { FastifyInstance } from "fastify";
import { z } from "zod";
import * as siteSettings from "../../data/site-settings.ts";
import { shadowSearch } from "../../modules/discovery/shadow.ts";
import { discoveryRepo, eventsRepo, usersRepo } from "../../data/index.ts";
import {
  cursorFingerprint,
  decodeCursor,
  limitOf,
  pageInfo,
  paginationFields,
  unpackKey,
} from "../../http/cursor.ts";
import { defineRoute, VIEWER_SCOPED } from "../../http/define-route.ts";
import { okPage } from "../../http/envelope.ts";
import { Problem } from "../../http/problems.ts";
import {
  serializeSearchHit,
  snippetFromHeadline,
  snippetSource,
} from "../../modules/discovery/serialize.ts";
import { mayShowPeople, peopleSpent } from "../../modules/users/people-allowance.ts";
import { publicTierSet } from "../../modules/media/tier.ts";
import { foldedSnippet, toPrefixTsQuery } from "../../modules/discovery/tsquery.ts";
import { SearchResultSchema } from "../../schemas/search.ts";
import { SHARED_GROUPS_NAMED } from "../../schemas/user.ts";
import { t } from "../../lib/i18n.ts";
import userMessages from "../../messages/users.ts";

/**
 * `GET /search` — spec §2.13 #120/#121
 *
 * ONE ranked, cursor-paged list across posts, groups and events, discriminated
 * by `resultType`. It replaces `{topics, groups}` plus
 * `lib/api/search.ts#searchAll`'s client-side flatten, which could not be
 * paged at all: two independently-limited buckets concatenated in the browser
 * have no server-side order to resume from.
 *
 * `viewerScoped`, NOT `public` — and the difference is the whole point
 * §2.13 marks this row `anon`, and anonymous callers ARE served. But the
 * ANSWER depends on who is asking: a member sees their private group's posts
 * and a stranger does not, from the same query string. `public` in this
 * vocabulary means "the response does not depend on the viewer" (`GET /meta`),
 * and labelling a viewer-dependent read `public` is how a caching layer
 * eventually serves one member's results to another.
 *
 * Searching is also exactly where the old design leaked: PR #107's
 * `visible_ids = all_categories - hidden_ids` was a set subtraction recomputed
 * in Ruby per call site. Here each arm carries its own predicate INSIDE the
 * query — `groupVisible` for posts, `groupExists` for groups (a private group
 * is findable so it can be applied to, a secret one is not — Q5),
 * `eventVisible` for events — with RLS underneath.
 *
 * PEOPLE ARE IN IT WHEN ASKED FOR (OSO-1427, decided 2026-11-10). This route
 * used to refuse `types=users` on the grounds that an unscoped people
 * directory is `GET /users`' question, and that one requires a scope. Niels
 * decided people should be findable from the search box after all, so
 * `users` is a type now, with its own rules, and NOT in the default set: an
 * installed app that predates it never asks, so it never meets an arm it
 * cannot draw. When asked for:
 *
 *   - they are one more arm of the ranked list, ranked on the names' scale
 *     and paged by the same cursor (2026-11-11: first they were at most three
 *     on top of the first page, and Niels found a block of their own odd),
 *     and `types=users` alone is a paged list of people;
 *   - who and in what order is the people arm of `discoveryRepo.searchRanked`:
 *     everybody who can be reached, except that a restricted "Hvem kan
 *     skrive til dig" (OSO-1341, either level since Kontakter R13) also means
 *     only your contacts and people you share a group with find you;
 *     name match first, then Σ 1/member_count over the groups you share;
 *   - never for an anonymous viewer, and never inside `inGroup` (a group's
 *     search is its posts and events).
 *
 * AND NOT AS A DIRECTORY (2026-12-22): a member showed that two letters and
 * the cursor read out everybody. One term finds at most `PEOPLE_SEARCH_MAX`
 * people across all its pages, and they count against the day's allowance
 * (`src/modules/users/people-allowance.ts`). Past it a mixed search is run
 * without people; one for people alone is a 429 that says why, because an
 * empty page would read as "nobody has that name".
 *
 * `GET /users` keeps its scope: the mention picker and the recipient picker
 * still ask it, and its rows are not this route's.
 *
 * COMMENTS ARE IN IT WHEN ASKED FOR TOO (OSO-1583): `types=…,comments`. Not
 * in the default set for the same reason as people: the installed app draws a
 * `resultType` it does not know as an event without a date. A comment is
 * found only under a post the viewer can find; see the arm in
 * `discoveryRepo.searchRanked`.
 *
 * ONE LETTER IS A SEARCH (2026-10-16). The floor was two characters, which
 * left a reader who typed "å" or "k" looking at nothing; one letter now runs
 * like any other term — names starting with it rank first, posts match words
 * starting with it. A blank term is an empty page, not a 400: a 400 would turn
 * every cleared search-as-you-type box into an error the client has to
 * suppress. `q` itself IS required: `/search` with no term is not a screen.
 *
 * A SHORT TERM IS THE START OF A WORD (2026-10-19). Below
 * `FULL_SEARCH_MIN_LENGTH` (three characters) names that START with the term
 * come first and those that merely contain it only fill a page the starts
 * left short, and posts match words starting with it, newest first, without
 * `ts_rank` — see `src/data/discovery.ts`.
 *
 * `?perType=N` IS THE HEADER'S PREVIEW: the top N of each type in one request
 * and one query, so a dropdown shows groups, posts and events side by side
 * instead of whichever kind ranks highest twenty times. It pages once.
 *
 * `?inGroup=` IS "SØG I {GRUPPE}" (OSO-1282): a member looking for the recipe
 * they saw in one group, not in the thousand others. It is a numeric id and
 * not `GET /users`' `{ref}`, because it is resolved by no lookup at all: it
 * is one more predicate on arms that keep all of theirs, so it can only take
 * rows away. That is also why a group the viewer may not read is an empty
 * page and not `GET /users`' 404 — nothing was looked up to refuse.
 */

/** The shortest term that runs. Below it the answer is an empty page. */
const MIN_SEARCH_LENGTH = 1;

const SearchQuery = z.strictObject({
  q: z.string().max(200),
  /**
   * A COMMA-SEPARATED SET, defaulting to all three. Declared as a string here
   * and validated in the handler so the refusal can NAME the offending value
   * — including `users`, whose refusal is a rule and not a typo, and deserves
   * a sentence rather than "expected one of …".
   */
  types: z
    .string()
    .max(100)
    .optional()
    .meta({
      description:
        "Comma-separated subset of `posts,groups,events,users,comments`. " +
        "Defaults to `posts,groups,events`: people come only when asked for, " +
        "ranked into the same list (OSO-1427), and so do comments whose text " +
        "matched (OSO-1583).",
    }),
  perType: z.coerce
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .meta({
      description:
        "Return the top N of EACH requested type instead of one ranked top " +
        "`limit`. Rows keep the rank order; `limit` is ignored, the page has " +
        "no `nextCursor`, `hasMore` says whether any type had more, and " +
        "`cursor` may not be combined with it.",
    }),
  inGroup: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .meta({
      description:
        "A group id: search only that group's posts and events (OSO-1282). " +
        "Groups are not searched. A group the viewer may not read answers an " +
        "empty page, as any search with no hits does.",
    }),
  ...paginationFields,
});

function parseTypes(raw: string | undefined): discoveryRepo.SearchType[] {
  if (raw === undefined) return [...discoveryRepo.SEARCH_TYPES];

  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

  if (parts.length === 0) {
    throw new Problem("validationFailed", {
      fields: [
        {
          path: "types",
          code: "validationFailed",
          message: t(userMessages).searchTypesEmpty,
        },
      ],
    });
  }

  const known = new Set<string>(discoveryRepo.REQUESTABLE_SEARCH_TYPES);
  for (const part of parts) {
    if (known.has(part)) continue;
    throw new Problem("validationFailed", {
      fields: [
        {
          path: "types",
          code: "validationFailed",
          message: t(userMessages).searchUnknownType(part),
        },
      ],
    });
  }

  return [...new Set(parts)] as discoveryRepo.SearchType[];
}

export async function searchRoutes(app: FastifyInstance): Promise<void> {
  defineRoute(app, {
    method: "GET",
    url: "/search",
    visibility: VIEWER_SCOPED,
    summary: "Søg på tværs af opslag, grupper og begivenheder.",
    description:
      "ONE ranked list, discriminated by `resultType`, cursor-paged (§1.3). " +
      "Anonymous is a viewer (§1.6) and gets the public groups and events; " +
      "posts come only from the viewer's own groups, so anonymous gets none. " +
      "The rank formula is " +
      "server-owned (§1.4) and published in `GET /meta` as " +
      "`policy.searchRankFormula`. A blank term is an empty page, not an " +
      "error. A term of one or two characters lists names and titles that " +
      "start with it, then — only to fill the page — those that contain it, " +
      "and posts with a word starting with it, newest first. `inGroup` narrows the posts and events to " +
      "one group and leaves groups out. `types=…,users` ranks people into " +
      "the same list, for a signed-in viewer outside `inGroup`, and only for " +
      "a term of two characters or more (OSO-1427): at most 20 people per term " +
      "across all pages, two characters matching the start of a name only, " +
      "counted in the 5,000 people a day an account is shown, after which they are left out (`429` " +
      "when `types=users` alone). `types=…,comments` adds " +
      "the comments whose text matched, under the posts the viewer can find, " +
      "ranked as posts are (OSO-1583).",
    schema: { querystring: SearchQuery },
    response: { collection: SearchResultSchema },
    handler: async (request, reply) => {
      const query = request.query;
      const term = query.q.trim();
      const types = parseTypes(query.types);
      const limit = limitOf(query);
      const perType = query.perType;
      if (perType != null && query.cursor) {
        throw new Problem("validationFailed", {
          fields: [
            {
              path: "cursor",
              code: "validationFailed",
              message: t(userMessages).searchPerTypeNoCursor,
            },
          ],
        });
      }

      /**
       * §1.3: everything that decides WHICH rows come back and IN WHAT ORDER
       * is in the fingerprint. The types are sorted so `?types=posts,groups`
       * and `?types=groups,posts` share a cursor — they are the same query —
       * while `?types=posts` does not.
       */
      const inGroup = query.inGroup;
      const { searchProvider: provider } = await request.data(siteSettings.read);
      const corpus = provider === "corpus";
      const fingerprint = cursorFingerprint(
        "search",
        term,
        [...types].sort().join(","),
        ...(corpus ? ["corpus:1"] : []),
        // Only when scoped, so a cursor minted before `inGroup` still pages.
        ...(inGroup != null ? [`group:${inGroup}`] : []),
      );
      const cursor = query.cursor
        ? decodeCursor(query.cursor, fingerprint)
        : null;

      const empty = () =>
        okPage(
          [],
          pageInfo({ limit, hasMore: false, fingerprint, last: null }),
        );

      if (term.length < MIN_SEARCH_LENGTH) return empty();

      let after: { rank: string; resultType: string; sortAt: string; id: number } | null = null;
      if (cursor) {
        // The caller owns the cast (src/http/cursor.ts): `(rank, resultType,
        // sortAt)` packed into the one text slot, `id` in the id slot. A
        // cursor minted before `sortAt` existed resumes as a group's would.
        const [rank, resultType, sortAt] = unpackKey(cursor.key, 3);
        after = {
          rank: rank ?? "0",
          resultType: resultType ?? "",
          sortAt: sortAt || discoveryRepo.NO_SORT_AT,
          id: cursor.id,
        };
      }

      const tsQuery = toPrefixTsQuery(corpus ? term.normalize("NFC") : term);

      /**
       * THE READER TYPED PAST IT (OSO-1117): the browser hangs up, and the
       * search is cancelled in Postgres instead of running on to the end. The
       * response closing before it finished is the hang-up.
       */
      const abandoned = new AbortController();
      const onClose = () => {
        if (!reply.raw.writableFinished) abandoned.abort();
      };
      reply.raw.once("close", onClose);

      /**
       * NOBODY IS WAITING FOR AN ABANDONED ONE: whatever stopped it — the
       * cancel, or an abort before it reached Postgres — it is not a fault, so
       * it is logged as a hang-up rather than as a 5xx, and answered into a
       * closed connection.
       */
      const options = { term, tsQuery, limit, after,
        ...(perType != null && { perType }), ...(inGroup != null && { inGroup }) };
      const start = performance.now();
      const search = (types: discoveryRepo.SearchType[]) => request.data(async (ctx) => {
        const page = await discoveryRepo
          .searchRanked(ctx, { ...options, types, mode: corpus ? "corpus" : "legacy", signal: abandoned.signal })
          .catch((error: unknown) => {
            // Cut off by the 30-second ceiling, or cancelled above. Either way
            // the answer is unknown, not empty — and a caller who left reads
            // none of this.
            if (error instanceof discoveryRepo.SearchCancelledError) throw new Problem("searchTimedOut");
            throw error;
          });

        const elapsed = Math.round(performance.now() - start);
        /**
         * WHAT A ROW SHOWS BEYOND ITS LABEL (OSO-499), batched for the page
         * and computed for its rows only — `ts_headline` in particular, which
         * would cost a re-parse of every candidate if it ran inside the union.
         */
        const posts = page.rows
          .filter((row) => row.resultType === "post")
          .map((row) => ({ id: row.id, text: snippetSource(row.bodyHtml ?? "") }))
          .filter((doc) => doc.text !== "");
        const eventIds = page.rows
          .filter((row) => row.resultType === "event")
          .map((row) => row.id);
        const personIds = page.rows
          .filter((row) => row.resultType === "user")
          .map((row) => row.id);
        const [headlines, eventGroups, publicUploads, sharedGroups] = await Promise.all([
          tsQuery ? discoveryRepo.searchHeadlines(ctx, tsQuery, posts) : new Map<number, string>(),
          eventsRepo.groupsForEvents(ctx, eventIds),
          publicTierSet(ctx, page.rows.map((row) => row.coverImageId)),
          usersRepo.sharedGroupsPreview(ctx, personIds, SHARED_GROUPS_NAMED),
        ]);

        const snippets = new Map(
          posts.map((doc) => {
            const headline = headlines.get(doc.id);
            const snippet = headline == null ? null : snippetFromHeadline(headline, doc.text);
            return [doc.id, corpus && !snippet?.highlights.length ? foldedSnippet(doc.text, term) ?? snippet : snippet];
          }),
        );
        // `groupsForEvents` answers in link order; the first is the event's
        // own page's `groups[0]`.
        const firstGroup = new Map<number, { id: number; name: string }>();
        for (const g of eventGroups) if (!firstGroup.has(g.eventId)) firstGroup.set(g.eventId, g);

        return { page, elapsed, extras: { snippets, eventGroups: firstGroup, publicUploads, sharedGroups } };
      }).catch((error: unknown) => {
        if (!abandoned.signal.aborted) throw error;
        return null;
      });

      let result = await search(types);
      const people = result?.page.rows.filter((row) => row.resultType === "user").length ?? 0;
      if (!(await mayShowPeople(request, people))) {
        const others = types.filter((type) => type !== "users");
        if (others.length === 0) throw peopleSpent();
        // Again without them, rather than taking them off this page: they rank
        // first, so what matched besides them may all be on the next one.
        result = await search(others);
      }
      if (result == null) {
        request.log.info("search abandoned by the caller");
        return reply.code(499).send();
      }
      const { page, elapsed, extras } = result;
      if (provider === "shadow" && !cursor && Math.random() < 0.05) {
        void shadowSearch(
          () => request.data((ctx) => discoveryRepo.searchRanked(ctx, {
            ...options, types, tsQuery: toPrefixTsQuery(term.normalize("NFC")), mode: "shadow",
          })), page,
          (fields) => request.log.info({ ...fields, legacyMs: elapsed, types,
            scope: inGroup == null ? "global" : "group" }, "search comparison"),
          (error) => error instanceof discoveryRepo.SearchCancelledError,
        );
      }

      return okPage(
        page.rows.map((row) => serializeSearchHit(row, extras)),
        pageInfo({
          limit,
          hasMore: page.hasMore,
          fingerprint,
          last: page.last,
        }),
      );
    },
  });
}
