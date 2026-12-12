"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { ThetaError, type components, type Page } from "@theta/api-client";
import { thetaApi, dataOf, pageOf } from "@/lib/api/theta";
import { invalidateGroupDocuments } from "@/lib/hooks/useGroupPage";
import { retryUnlessRefused } from "./queryRetry";
import { MY_GROUPS_KEY } from "./myGroupsKey";
import { isJoinHeld, myVerificationKey } from "./useVerification";

/**
 * MEMBERSHIPS, ON /api/v1 — spec §2.4
 *
 * `lib/api/memberships.ts` is gone. What changed on the way, beyond the URLs:
 *
 *  - THE MEMBER ROW CARRIES `can`. `approve`, `reject`, `ban`, `expel`,
 *    `changeRole` and `readApplicationAnswers` come from the predicates the
 *    routes enforce (D11), so the queue draws the buttons the server will
 *    honour instead of re-deriving them from a role the card no longer ships.
 *  - JOIN IS A PUT ON A SINGLETON (D10b), so a double-tap is one membership
 *    and needs no idempotency key. LEAVE is the same address with DELETE, and
 *    `can.leave` is the server's own verdict on whether there is one to offer
 *    — the last admin of a group cannot leave it (`409 lastAdmin`), which the
 *    legacy route let happen and stranded the group.
 *  - `PUT …/role` became `PATCH …/members/{userId}`; ban and temp-ban merged
 *    into one call whose `untilDays` is optional.
 *  - `reject` no longer DELETES the row. It becomes `expelled` with a reason,
 *    which is a real membership to return and an audit trail — the legacy
 *    handler deleted it and answered `{success: true}`.
 *  - THE REASON IS REQUIRED on expel (§2.4). An expulsion with no stated
 *    reason is the support ticket nobody can answer.
 *  - `meta.total` is gone (D4). The member grid counts nothing; the group
 *    document's `memberCount` is the number, from the server.
 */

type Schemas = components["schemas"];

export type Membership = Schemas["Membership"];
type MemberStatus = NonNullable<Schemas["Membership"]>["status"] | "all";
type MemberRole = Schemas["Membership"]["role"];

/** Every filter, `limit` included — see the note on `groupsKey`. */
function membersKey(ref: string, filters: MemberFilters = {}): (string | number | boolean)[] {
  return [
    "v1",
    "members",
    ref,
    filters.status ?? "",
    filters.role ?? "",
    filters.q ?? "",
    filters.includeInherited ?? false,
    filters.limit ?? 0,
    filters.sort ?? "",
    filters.bots ?? "",
  ];
}

interface MemberFilters {
  /** Anything but `active` is MODERATOR-gated and 404s below that (D7). */
  status?: MemberStatus | undefined;
  role?: MemberRole | undefined;
  q?: string | undefined;
  /** Prepends the parent group's admins, on the FIRST page only. */
  includeInherited?: boolean | undefined;
  limit?: number | undefined;
  /** People with a profile picture first — the header's facepile (OSO-765). */
  sort?: "avatarFirst" | undefined;
  /**
   * The group's bot. Absent is the backend's default, `exclude`: people only,
   * the set `memberCount` counts. `only` is the member page's own spot for
   * it; `include` is the admin page, which lists it among everybody.
   */
  bots?: "include" | "only" | undefined;
}

export function useV1Members(
  ref: string,
  filters: MemberFilters = {},
  options: { enabled?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: membersKey(ref, filters),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const page = (sort: MemberFilters["sort"], bots: MemberFilters["bots"]) =>
        thetaApi.http
          .GET("/groups/{ref}/members", {
            params: {
              path: { ref },
              query: {
                ...(filters.status ? { status: filters.status } : {}),
                ...(filters.role ? { role: filters.role } : {}),
                ...(filters.q ? { q: filters.q } : {}),
                ...(filters.includeInherited ? { includeInherited: "true" as const } : {}),
                ...(filters.limit ? { limit: filters.limit } : {}),
                ...(sort ? { sort } : {}),
                ...(bots ? { bots } : {}),
                ...(pageParam ? { cursor: pageParam } : {}),
              },
            },
          })
          .then(pageOf<Membership>);
      // A backend from before `sort` or `bots` refuses the unknown param with
      // a 400 — during a rollout. The faces in join order beat no faces at
      // all, and that backend listed the bot with everybody: `include` is its
      // default, and `only` is a spot the page can leave empty until it lands.
      return page(filters.sort, filters.bots).catch((err: unknown) => {
        if (!(err instanceof ThetaError && err.status === 400)) throw err;
        if (filters.bots === "only") {
          return { items: [], nextCursor: null, prevCursor: null, hasMore: false };
        }
        if (filters.sort || filters.bots) return page(undefined, undefined);
        throw err;
      });
    },
    getNextPageParam: (last: Page<Membership>) => (last.hasMore ? last.nextCursor : undefined),
    enabled: ref.length > 0 && (options.enabled ?? true),
    retry: retryUnlessRefused,
  });
}

export function flatMembers(data: { pages: Page<Membership>[] } | undefined): Membership[] {
  return data?.pages.flatMap((page) => page.items) ?? [];
}

function invalidateMembers(queryClient: QueryClient, ref: string) {
  void queryClient.invalidateQueries({ queryKey: ["v1", "members", ref] });
  // `pendingCounts.requests` — the admin sidebar's "Medlemsanmodninger"
  // badge — is on the group document, so approving or rejecting has to make
  // it be read again. Every cached spelling of the ref, not just the one
  // this hook was handed: see `invalidateGroupDocuments` (OSO-432).
  invalidateGroupDocuments(queryClient);
  void queryClient.invalidateQueries({ queryKey: ["v1", "groups"] });
}

/**
 * The join in flight, per group. A double click on "Bliv medlem" asked twice
 * before `disabled={isPending}` landed (QA, OSO-1452); every button that joins
 * comes through `useJoinGroup`, so the second press gets the first request's
 * answer here instead of a second PUT.
 */
const joinsInFlight = new Map<string, Promise<Membership>>();

/**
 * Join, or apply. A PUT on the viewer's own membership: a second identical
 * call has nothing to duplicate and answers with the same row (D10b).
 *
 * A group that requires approval — every non-public one does — produces a
 * PENDING membership, which grants nothing. Every question the group asks must
 * be answered or the server refuses with the field named.
 */
export function useJoinGroup(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (applicationAnswers?: Record<string, string>) => {
      const running = joinsInFlight.get(ref);
      if (running) return running;
      const request = thetaApi.http
        .PUT("/groups/{ref}/membership", {
          params: { path: { ref } },
          body: applicationAnswers ? { applicationAnswers } : {},
        })
        .then(dataOf<Membership>)
        .finally(() => joinsInFlight.delete(ref));
      joinsInFlight.set(ref, request);
      return request;
    },
    onSuccess: () => {
      invalidateMembers(queryClient, ref);
      /**
       * AN EVENT DISCUSSION RE-READS TOO, and this belongs HERE rather than at
       * the one call site that needs it (`PostJoinPrompt`, OSO-763). A
       * `mutate`-scoped `onSuccess` is dropped when its component unmounts
       * before the request settles, and dismissing that card mid-request is
       * one tap — which would leave the new member looking at
       * `can.react: false` cards. This callback survives the unmount.
       *
       * The feeds do not need naming: their `?ifChanged` tokens hash the
       * viewer's membership, so they re-read on their next tick.
       * `useV1EventPosts` neither polls nor carries one. The prefix, because
       * a joiner is rarely holding an event id.
       */
      void queryClient.invalidateQueries({ queryKey: ["v1", "event-posts"] });
    },
    // OSO-1577: kept until the person is verified; the list of what is kept re-reads.
    onError: (error) => {
      if (isJoinHeld(error)) void queryClient.invalidateQueries({ queryKey: myVerificationKey });
    },
  });
}

/**
 * Leave, or withdraw a pending application — the same address, DELETE.
 *
 * `GroupHeader` is the caller (OSO-421 — for the whole port there was none,
 * and the only e2e coverage clicked the button "if visible", so nothing
 * failed while the button did not exist).
 *
 * WHAT GATES IT IS `can.leave`, AND THAT IS NOT THE LAST-ADMIN RULE.
 * `can.leave` is "this viewer holds an active membership"
 * (`groupCapabilities`, src/modules/groups/access.ts). The SOLE ADMIN of a
 * group holds one, sees the control, and is refused by `409 lastAdmin` — the
 * guard G11 put on role changes and, until the port, never on this route, so
 * an admin could walk out of their own group and strand it. Counting admins
 * in the client to hide the button would be that rule restated where it
 * cannot be enforced; the caller shows the server's own sentence instead.
 */
export function useLeaveGroup(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      thetaApi.http
        .DELETE("/groups/{ref}/membership", { params: { path: { ref } } })
        .then(dataOf<null>),
    onSuccess: () => invalidateMembers(queryClient, ref),
  });
}

/**
 * D8: the members-only sub-groups the viewer would also leave by leaving
 * `ref` (`GET …/membership/leave-preview`, a dry run, tree order). Read while
 * the leave dialog is open, so it names them before the click.
 */
export function useLeavePreview(ref: string, options: { enabled: boolean }) {
  return useQuery({
    queryKey: ["v1", "leave-preview", ref],
    queryFn: () =>
      thetaApi.http
        .GET("/groups/{ref}/membership/leave-preview", { params: { path: { ref } } })
        .then(dataOf<Schemas["LeavePreview"]>),
    enabled: options.enabled,
    retry: retryUnlessRefused,
    staleTime: 0,
  });
}

/**
 * The members-only sub-groups an expulsion or a ban also removes the person
 * from (D8, D15, P14): `GET …/members/{userId}/removal-preview`, a dry run,
 * read while the admin's dialog is open.
 */
export function useRemovalPreview(ref: string, userId: number, options: { enabled: boolean }) {
  return useQuery({
    queryKey: ["v1", "removal-preview", ref, userId],
    queryFn: () =>
      thetaApi.http
        .GET("/groups/{ref}/members/{userId}/removal-preview", {
          params: { path: { ref, userId } },
        })
        .then(dataOf<Schemas["LeavePreview"]>),
    enabled: options.enabled,
    retry: retryUnlessRefused,
    staleTime: 0,
  });
}

/**
 * One person's membership, with its `can`: the moderation queue reads the
 * author of a flagged item to know which sanctions to offer. Under the members
 * prefix, so a sanction made anywhere refreshes it. A 404 (they left, or were
 * never a member) is an answer, not a failure to retry.
 */
export function useV1Member(ref: string, userId: number | null) {
  return useQuery({
    queryKey: ["v1", "members", ref, "one", userId],
    queryFn: () =>
      thetaApi.http
        .GET("/groups/{ref}/members/{userId}", { params: { path: { ref, userId: userId! } } })
        .then(dataOf<Membership>),
    enabled: userId !== null,
    retry: retryUnlessRefused,
  });
}

/**
 * The viewer's own settings for a group: favourite, flag notifications, and
 * `hasVisited`.
 *
 * `hasVisited: true` is WHAT CLEARS THE UNREAD BADGE. §1.6 forbids a GET with
 * a side effect, so the stamp the old by-slug read did on the way past is an
 * explicit act — which is why opening a group posts this.
 */
export function useUpdateMembership(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Schemas["UpdateMembershipBodyInput"]) =>
      thetaApi.http
        .PATCH("/groups/{ref}/membership", { params: { path: { ref } }, body })
        .then(dataOf<Membership>),
    onSuccess: () => invalidateMembers(queryClient, ref),
  });
}

/** The moderation queue's verbs, and the admin-only role change. */
export function useMemberActions(ref: string) {
  const queryClient = useQueryClient();
  const settled = { onSuccess: () => invalidateMembers(queryClient, ref) };

  const approve = useMutation({
    mutationFn: (userId: number) =>
      thetaApi.http
        .POST("/groups/{ref}/members/{userId}/approve", { params: { path: { ref, userId } } })
        .then(dataOf<Membership>),
    ...settled,
  });

  /**
   * "GODKEND ALLE" (OSO-1476): the row's own approve, once per person, one
   * after another. No bulk endpoint: each call is the same route with the
   * same per-row `can.approve` and the same notification, so there is no
   * second permission path to keep in step. A row somebody else answered
   * meanwhile (404/409) is not a failure; anything else is counted, and
   * the list is read once at the end rather than after every call.
   */
  const approveAll = useMutation({
    mutationFn: async (userIds: number[]) => {
      const result = { approved: [] as number[], gone: 0, failed: 0 };
      for (const userId of userIds) {
        try {
          await thetaApi.http
            .POST("/groups/{ref}/members/{userId}/approve", { params: { path: { ref, userId } } })
            .then(dataOf<Membership>);
          result.approved.push(userId);
        } catch (err) {
          if (err instanceof ThetaError && (err.status === 404 || err.status === 409)) result.gone += 1;
          else result.failed += 1;
        }
      }
      return result;
    },
    onSettled: () => invalidateMembers(queryClient, ref),
  });

  const reject = useMutation({
    mutationFn: ({ userId, reason }: { userId: number; reason?: string }) =>
      thetaApi.http
        .POST("/groups/{ref}/members/{userId}/reject", {
          params: { path: { ref, userId } },
          body: { reason: reason ?? null },
        })
        .then(dataOf<Membership>),
    ...settled,
  });

  const ban = useMutation({
    mutationFn: ({ userId, reason, untilDays }: { userId: number; reason: string; untilDays?: number | null }) =>
      thetaApi.http
        .POST("/groups/{ref}/members/{userId}/ban", {
          params: { path: { ref, userId } },
          body: { reason, untilDays: untilDays ?? null },
        })
        .then(dataOf<Membership>),
    ...settled,
  });

  const expel = useMutation({
    mutationFn: ({ userId, reason }: { userId: number; reason: string }) =>
      thetaApi.http
        .POST("/groups/{ref}/members/{userId}/expel", {
          params: { path: { ref, userId } },
          body: { reason },
        })
        .then(dataOf<Membership>),
    ...settled,
  });

  /** OSO-1105: end a suspension early. Imposing one is `ban` with `untilDays`. */
  const liftSuspension = useMutation({
    mutationFn: (userId: number) =>
      thetaApi.http
        .DELETE("/groups/{ref}/members/{userId}/suspension", { params: { path: { ref, userId } } })
        .then(dataOf<null>),
    ...settled,
  });

  const changeRole = useMutation({
    mutationFn: ({ userId, role }: { userId: number; role: MemberRole }) =>
      thetaApi.http
        .PATCH("/groups/{ref}/members/{userId}", {
          params: { path: { ref, userId } },
          body: { role },
        })
        .then(dataOf<Membership>),
    ...settled,
  });

  return { approve, approveAll, reject, ban, expel, liftSuspension, changeRole };
}

/**
 * "Skal gruppen med i dit feed?" (the bell, drizzle/0205). Settles only once
 * the group document and the home feed are read again, so the switch the
 * caller holds until then never flicks back to the old answer.
 */
export function useSetHiddenFromFeed(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (hiddenFromFeed: boolean) =>
      thetaApi.http
        .PATCH("/groups/{ref}/membership", { params: { path: { ref } }, body: { hiddenFromFeed } })
        .then(dataOf<Membership>),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["v1", "group"] }),
        queryClient.invalidateQueries({ queryKey: ["v1", "home-feed"] }),
        // The lists carry it too, and seed a group page's first paint.
        queryClient.invalidateQueries({ queryKey: MY_GROUPS_KEY }),
      ]),
  });
}

/**
 * The favourite star, for a list that shows many groups at once.
 *
 * `useUpdateMembership` is bound to one ref; the sidebars star whichever row
 * was clicked, so the ref travels with the call. It is the SAME route and the
 * same `isFavourite` field — a value, never a toggle.
 */
export function useSetFavourite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ref, isFavourite }: { ref: string; isFavourite: boolean }) =>
      thetaApi.http
        .PATCH("/groups/{ref}/membership", {
          params: { path: { ref } },
          body: { isFavourite },
        })
        .then(dataOf<Membership>),
    onSuccess: (_row, { ref }) => invalidateMembers(queryClient, ref),
  });
}
