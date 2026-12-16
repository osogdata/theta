"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError, type components, type Page } from "@theta/api-client";
import { thetaApi, dataOf, pageOf } from "@/lib/api/theta";
import { retryUnlessRefused } from "./queryRetry";
import { isJoinHeld, myVerificationKey } from "./useVerification";

/**
 * INVITATIONS, ON /api/v1 — spec §2.5
 *
 * THE ONE THAT MATTERS: `GET /groups/{ref}/invites` NO LONGER CARRIES A TOKEN
 * OR A URL (A9). The legacy list shipped a working credential per row, to
 * every admin, on every render of the page — anybody who could see that
 * response could join the group as somebody else's invitee. The link is minted
 * on demand now, for ONE invitation, by `useInviteLink`, and that is why "Kopiér
 * link" is a request instead of a field read.
 *
 * The rest:
 *  - ONE response shape on create. The legacy route answered
 *    `{success, existing_user, invite}` and every caller branched on it;
 *    `Invite.user` is non-null when the address already has an account.
 *  - RESEND IS RATE LIMITED to one per invitation per minute, staff included,
 *    and a breach is `429` with `meta.retryAfter` rather than a generic error.
 *  - A SPENT token is `410 gone`, an unknown one is `404`, and the two are
 *    told apart WITHOUT disclosing anything about the group — so "already
 *    used" and "no such invitation" are different sentences here.
 */

type Schemas = components["schemas"];

type Invite = Schemas["Invite"];
type PublicInvite = Schemas["PublicInvite"];

/** The admin's list of outstanding invitations. ADMINS only; below that, 404 (D7). */
export function useV1Invites(ref: string, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: ["v1", "invites", ref],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      thetaApi.http
        .GET("/groups/{ref}/invites", {
          params: { path: { ref }, query: pageParam ? { cursor: pageParam } : {} },
        })
        .then(pageOf<Invite>),
    getNextPageParam: (last: Page<Invite>) => (last.hasMore ? last.nextCursor : undefined),
    enabled: ref.length > 0 && (options.enabled ?? true),
    retry: retryUnlessRefused,
  });
}

/**
 * Who is being invited: an ADDRESS, or a PERSON (OSO-441).
 *
 * EXACTLY ONE, and the server says so too — it answers `422` with a Danish
 * sentence rather than picking one. The `userId` arm resolves only for
 * somebody the inviter already shares an active group with, which is the same
 * scope `useRecipientSearch` (the picker that produces the id) filters on; the
 * invitation it creates is identical to the address one below that line, and
 * the resolved address is never sent back — `Invite.email` is `null` whenever
 * `Invite.user` is not.
 */
export type InviteTarget =
  | { email: string }
  // The BRANDED id off the body schema, so a group id cannot be passed here.
  | { userId: NonNullable<Schemas["CreateInviteBodyInput"]["userId"]> };

export function useCreateInvite(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (target: InviteTarget) =>
      thetaApi.http
        .POST("/groups/{ref}/invites", { params: { path: { ref } }, body: target })
        .then(dataOf<Schemas["InviteCreated"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "invites", ref] });
      void queryClient.invalidateQueries({ queryKey: ["v1", "members", ref] });
    },
  });
}

export function useResendInvite(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (inviteId: number) =>
      thetaApi.http
        .POST("/invites/{id}/resend", { params: { path: { id: inviteId } } })
        .then(dataOf<null>),
    onError: (error) => {
      // The invitation is spent or gone: drop it from the list rather than
      // leaving a row whose only remaining action fails.
      if (isThetaError(error, "notFound")) {
        void queryClient.invalidateQueries({ queryKey: ["v1", "invites", ref] });
      }
    },
  });
}

/**
 * Mint the invitation link, once, when an admin asks for it.
 *
 * A MUTATION rather than a query on purpose: it is a POST, it is the one place
 * a token leaves the server, and it must not be prefetched, cached or
 * re-rendered into a list. Nothing here stores the result.
 */
export function useInviteLink() {
  return useMutation({
    mutationFn: (inviteId: number) =>
      thetaApi.http
        .POST("/invites/{id}/link", { params: { path: { id: inviteId } } })
        .then(dataOf<Schemas["InviteLink"]>),
  });
}

/**
 * What an invitation says to its holder: the group's name and slug and the
 * address it was sent to. Nothing about the group's privacy or its size.
 */
export function usePublicInvite(token: string | null) {
  return useQuery({
    queryKey: ["v1", "invite-token", token ?? ""],
    queryFn: () =>
      thetaApi.http
        .GET("/invites/token/{token}", { params: { path: { token: token! } } })
        .then(dataOf<PublicInvite>),
    enabled: !!token,
    retry: false,
    staleTime: 60 * 1000,
  });
}

export function useAcceptInvite(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      thetaApi.http
        .POST("/invites/token/{token}/accept", { params: { path: { token } } })
        .then(dataOf<Schemas["InviteAccepted"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "groups"] });
    },
  });
}

export function useDeclineInvite(token: string) {
  return useMutation({
    mutationFn: () =>
      thetaApi.http
        .POST("/invites/token/{token}/decline", { params: { path: { token } } })
        .then(dataOf<PublicInvite>),
  });
}

/* ---------------------------------------------------------------------------
 * REVOKING AN EMAILED INVITATION
 * ------------------------------------------------------------------------ */

/**
 * `DELETE /invites/{id}` — withdraw an invitation that has not been answered.
 *
 * The route has existed since the port and had no button in front of it, so an
 * address invited by mistake stayed invited for good. It also removes the
 * placeholder `invited` MEMBERSHIP row, which is why the member list is
 * invalidated alongside the invitation list.
 */
export function useRevokeInvite(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (inviteId: number) =>
      thetaApi.http
        .DELETE("/invites/{id}", { params: { path: { id: inviteId } } })
        .then(() => null),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "invites", ref] });
      void queryClient.invalidateQueries({ queryKey: ["v1", "members", ref] });
    },
  });
}

/* ---------------------------------------------------------------------------
 * THE OPEN INVITATION LINK — OSO-409
 * ------------------------------------------------------------------------ */

type GroupInviteLink = Schemas["GroupInviteLink"];

/**
 * The group's live open link, or `null` when it has none.
 *
 * NO URL IN THIS ANSWER, deliberately, and the same rule as the invitation
 * list: the URL is minted by `useInviteLinkUrl` when an admin clicks "kopiér".
 * It matters more here than on an emailed invitation — this token is not spent
 * by being used, so a copy of it anywhere is a standing door into the group.
 */
export function useGroupInviteLink(ref: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["v1", "invite-link", ref],
    queryFn: () =>
      thetaApi.http
        .GET("/groups/{ref}/invite-link", { params: { path: { ref } } })
        .then(dataOf<GroupInviteLink | null>),
    enabled: ref.length > 0 && (options.enabled ?? true),
    retry: retryUnlessRefused,
  });
}

export function useCreateGroupInviteLink(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      thetaApi.http
        .POST("/groups/{ref}/invite-link", { params: { path: { ref } } })
        .then(dataOf<GroupInviteLink>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "invite-link", ref] });
    },
  });
}

/**
 * The link's URL, for the admin screen to SHOW.
 *
 * A QUERY, unlike `useInviteLink` next door, and the difference is the whole
 * point of the two shapes. An invitation's token is a credential to accept
 * somebody else's invitation, so it is minted on click and dropped; this one
 * is a URL whose entire purpose is to be posted in public, and an admin cannot
 * decide whether to share a link they are not allowed to look at.
 *
 * What stays true is the part A9 was about: the token is never in a LIST, and
 * never in the `GET` that reads the link's own document. It comes from one
 * request, for one link, made by a screen only that group's admins can open.
 */
export function useGroupInviteLinkUrl(linkId: number | null) {
  return useQuery({
    queryKey: ["v1", "invite-link-url", linkId ?? 0],
    queryFn: () =>
      thetaApi.http
        .POST("/invite-links/{id}/link", { params: { path: { id: linkId! } } })
        .then(dataOf<Schemas["InviteLink"]>),
    enabled: linkId != null,
    // Derived from the row's id, so it cannot change while the link lives.
    staleTime: Infinity,
    retry: false,
  });
}

/** Mint the URL, once, when it is asked for. Nothing here stores the result. */
export function useInviteLinkUrl() {
  return useMutation({
    mutationFn: (linkId: number) =>
      thetaApi.http
        .POST("/invite-links/{id}/link", { params: { path: { id: linkId } } })
        .then(dataOf<Schemas["InviteLink"]>),
  });
}

export function useRevokeGroupInviteLink(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (linkId: number) =>
      thetaApi.http
        .DELETE("/invite-links/{id}", { params: { path: { id: linkId } } })
        .then(() => null),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "invite-link", ref] });
    },
  });
}

/** What an open link says about itself: the group's name and slug. */
export function usePublicInviteLink(token: string | null) {
  return useQuery({
    queryKey: ["v1", "invite-link-token", token ?? ""],
    queryFn: () =>
      thetaApi.http
        .GET("/invite-links/token/{token}", { params: { path: { token: token! } } })
        .then(dataOf<Schemas["PublicGroupInviteLink"]>),
    enabled: !!token,
    retry: false,
    staleTime: 60 * 1000,
  });
}

/** For somebody who already has an account. */
export function useJoinViaInviteLink(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      thetaApi.http
        .POST("/invite-links/token/{token}/join", { params: { path: { token } } })
        .then(dataOf<Schemas["InviteAccepted"]>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "groups"] });
    },
    // OSO-1577: kept until the person is verified; the list of what is kept re-reads.
    onError: (error) => {
      if (isJoinHeld(error)) void queryClient.invalidateQueries({ queryKey: myVerificationKey });
    },
  });
}

/**
 * Sign up through an open link.
 *
 * NO PASSWORD IN THE BODY — the credential is chosen from the mailed link
 * instead, because whoever fills in this form is not necessarily the person
 * whose address they typed (see `GroupInviteLinkRegistrationBody`).
 *
 * ANSWERS NOTHING, AND THAT IS THE FEATURE: the same empty `202` comes back
 * whether the address was free or already had an account, so a link anybody
 * may hold cannot be used to test addresses. The screen it belongs to says
 * "check your inbox" either way — which is true either way.
 */
export function useRegisterViaInviteLink(token: string) {
  return useMutation({
    mutationFn: (body: { firstName: string; lastName: string; email: string }) =>
      thetaApi.http
        .POST("/invite-links/token/{token}/registrations", {
          params: { path: { token } },
          body,
        })
        // Unwrapped, so a refusal (a dead link, a rate limit) throws: the raw client only hands back `{error}`.
        .then(dataOf<null>),
  });
}

/**
 * What a member's PERSONAL link says (OSO-454): who invited you, and the groups
 * they recommend. A dead link — deactivated, or its creator may no longer
 * invite — is a 404, the same as one that never existed.
 */
export function usePublicPersonalInviteLink(token: string | null) {
  return useQuery({
    queryKey: ["v1", "personal-invite-link-token", token ?? ""],
    queryFn: () =>
      thetaApi.http
        .GET("/personal-invite-links/token/{token}", { params: { path: { token: token! } } })
        .then(dataOf<Schemas["PublicPersonalInviteLink"]>),
    enabled: !!token,
    retry: false,
    staleTime: 60 * 1000,
  });
}

/* ---------------------------------------------------------------------------
 * MY OWN INVITATION LINKS — "Inviter en ven" (OSO-1015; the web's alone
 * since 2026-12-08). Live links only, newest first, and no URL in them (A9):
 * `useMyInviteLinkUrl` mints one when it is asked for.
 * ------------------------------------------------------------------------- */

export type MyInviteLink = Schemas["PersonalInviteLink"];

const MY_INVITE_LINKS_KEY = ["v1", "me", "invite-links"] as const;

export function useMyInviteLinks() {
  return useQuery({
    queryKey: MY_INVITE_LINKS_KEY,
    queryFn: () => thetaApi.http.GET("/me/invite-links").then(dataOf<MyInviteLink[]>),
    retry: retryUnlessRefused,
  });
}

/** The server takes up to 20 groups, a name up to 80 and a message up to 500. */
export function useCreateMyInviteLink() {
  const queryClient = useQueryClient();
  return useMutation({
    // `notifySignups` is optional: the generated type loses the schema's default (true).
    mutationFn: (body: Omit<Schemas["CreatePersonalInviteLinkBodyInput"], "notifySignups"> & { notifySignups?: boolean }) =>
      thetaApi.http.POST("/me/invite-links", { body: body as Schemas["CreatePersonalInviteLinkBodyInput"] }).then(dataOf<MyInviteLink>),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: MY_INVITE_LINKS_KEY });
    },
  });
}

/**
 * Mint a link's URL when it is asked for — derived from the row, so the same
 * every time. A 404 is a link deactivated elsewhere (in the app, say): the
 * list is read again, and the row goes.
 */
export function useMyInviteLinkUrl() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (linkId: number) =>
      thetaApi.http
        .POST("/me/invite-links/{id}/link", { params: { path: { id: linkId } } })
        .then(dataOf<Schemas["InviteLink"]>),
    onError: (error) => {
      if (isThetaError(error, "notFound")) void queryClient.invalidateQueries({ queryKey: MY_INVITE_LINKS_KEY });
    },
  });
}

/** A 404 is a link already deactivated (in the app, say): the row goes all the same. */
export function useDeactivateMyInviteLink() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (linkId: number) =>
      thetaApi.http
        .DELETE("/me/invite-links/{id}", { params: { path: { id: linkId } } })
        .then(() => null)
        .catch((error: unknown) => {
          if (isThetaError(error, "notFound")) return null;
          throw error;
        }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: MY_INVITE_LINKS_KEY });
    },
  });
}

/**
 * The per-link notify switch (OSO-1271), saved at once: the list shows the new
 * position straight away and goes back to the old one if the save fails.
 */
export function useSetInviteLinkNotify() {
  const queryClient = useQueryClient();
  const patch = (linkId: number, notifySignups: boolean) =>
    queryClient.setQueryData<MyInviteLink[]>(MY_INVITE_LINKS_KEY, (old) =>
      old?.map((l) => (l.id === linkId ? { ...l, notifySignups } : l)),
    );
  return useMutation({
    mutationFn: ({ linkId, notifySignups }: { linkId: number; notifySignups: boolean }) =>
      thetaApi.http
        .PATCH("/me/invite-links/{id}", { params: { path: { id: linkId } }, body: { notifySignups } })
        .then(dataOf<MyInviteLink>),
    onMutate: async ({ linkId, notifySignups }) => {
      await queryClient.cancelQueries({ queryKey: MY_INVITE_LINKS_KEY });
      patch(linkId, notifySignups);
    },
    onError: (error, { linkId, notifySignups }) => {
      patch(linkId, !notifySignups);
      if (isThetaError(error, "notFound")) void queryClient.invalidateQueries({ queryKey: MY_INVITE_LINKS_KEY });
    },
  });
}

/**
 * "Rediger link" (2026-12-04): the name, the message and the groups. A blank
 * name or message removes it. A 404 is a link deactivated elsewhere: the list
 * is read again, and the row goes.
 */
export function useUpdateMyInviteLink() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ linkId, ...body }: { linkId: number } & Schemas["UpdatePersonalInviteLinkBodyInput"]) =>
      thetaApi.http
        .PATCH("/me/invite-links/{id}", { params: { path: { id: linkId } }, body })
        .then(dataOf<MyInviteLink>),
    onSuccess: (link) => {
      queryClient.setQueryData<MyInviteLink[]>(MY_INVITE_LINKS_KEY, (old) => old?.map((l) => (l.id === link.id ? link : l)));
    },
    onError: (error) => {
      if (isThetaError(error, "notFound")) void queryClient.invalidateQueries({ queryKey: MY_INVITE_LINKS_KEY });
    },
  });
}
