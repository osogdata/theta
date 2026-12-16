"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { components } from "@theta/api-client";
import { dataOf, thetaApi, unwrapV1 } from "../api/theta";
// From `useCurrentUser`, the module the component tests already stand in for the signed-in person.
import { useMe } from "./useCurrentUser";
import { retryUnlessRefused } from "./queryRetry";

type Schemas = components["schemas"];
export type AdminVerificationStatus = Schemas["AdminVerificationStatus"];
export type AdminVerificationRequest = Schemas["AdminVerificationRequest"];
export type AdminUserVerification = Schemas["AdminUserVerification"];
export type AdminUserLookup = Schemas["AdminUserLookup"];
export type VerificationReplyTemplate = Schemas["VerificationReplyTemplate"];

/**
 * `/admin/verificering` (OSO-1577): site admins only, as the routes are.
 * Moderators have no `can.administerSite`, so none of this is asked for them.
 */
const statusKey = ["v1", "admin", "verification"] as const;
const requestsKey = ["v1", "admin", "verification-requests"] as const;
const templatesKey = ["v1", "admin", "verification-reply-templates"] as const;
/** The same key as the experiments page's lookup: one cache entry for one request. */
const lookupKey = ["v1", "admin", "user-lookup"] as const;

const useIsAdmin = () => useMe().data?.can.administerSite === true;

/** A grant, a revoke or a dismissal moves all three: the count, the list and the looked-up person. */
function refresh(queryClient: QueryClient) {
  for (const queryKey of [statusKey, requestsKey, lookupKey]) void queryClient.invalidateQueries({ queryKey });
}

export function useAdminVerificationStatus() {
  return useQuery({
    queryKey: statusKey,
    queryFn: async () => dataOf<AdminVerificationStatus>(await thetaApi.http.GET("/admin/verification", {})),
    enabled: useIsAdmin(),
    retry: retryUnlessRefused,
  });
}

export function useAdminVerificationRequests() {
  return useQuery({
    queryKey: requestsKey,
    queryFn: async () =>
      dataOf<AdminVerificationRequest[]>(await thetaApi.http.GET("/admin/verification-requests", {})),
    enabled: useIsAdmin(),
    retry: retryUnlessRefused,
  });
}

/** By e-mail or id: the way to somebody who sent no request (a test or App Store review account). */
export function useAdminVerificationLookup(q: string) {
  const admin = useIsAdmin();
  return useQuery({
    queryKey: [...lookupKey, q] as const,
    queryFn: async () =>
      dataOf<AdminUserLookup>(await thetaApi.http.GET("/admin/users/lookup", { params: { query: { q } } })),
    enabled: q.length > 0 && admin,
    retry: retryUnlessRefused,
  });
}

/**
 * Grant "Verificeret af Theta". THE CPR NUMBER GOES IN THE REQUEST BODY AND
 * NOWHERE ELSE: not in a query key, a URL, a draft or storage. The mutation's
 * variables are dropped with `gcTime: 0` once it settles.
 */
export function useGrantThetaVerification() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async ({
      userId,
      cpr,
      note,
      confirmedAdult,
    }: {
      userId: number;
      cpr?: string;
      note?: string;
      /** Seen proof of 18+: required when the age cannot be read from `cpr`. */
      confirmedAdult?: boolean;
    }) =>
      dataOf<AdminUserVerification>(
        await thetaApi.http.PUT("/admin/users/{id}/theta-verification", {
          params: { path: { id: userId } },
          body: { ...(cpr ? { cpr } : {}), ...(note ? { note } : {}), ...(confirmedAdult ? { confirmedAdult } : {}) },
        }),
      ),
    onSuccess: () => refresh(queryClient),
  });
}

/** "Giv et ekstra navneskift" (drizzle/0201): one more free name change, with an optional why. */
export function useGrantNameChange() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, note }: { userId: number; note?: string }) =>
      dataOf<AdminUserVerification>(
        await thetaApi.http.POST("/admin/users/{id}/name-changes", {
          params: { path: { id: userId } },
          body: note ? { note } : {},
        }),
      ),
    onSuccess: () => refresh(queryClient),
  });
}

/**
 * "Frigiv MitID" (drizzle/0201): the account loses its MitID verification and
 * confirmed name, and the MitID may then verify another account.
 */
export function useReleaseMitid() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, note }: { userId: number; note?: string }) =>
      dataOf<AdminUserVerification>(
        await thetaApi.http.POST("/admin/users/{id}/mitid-release", {
          params: { path: { id: userId } },
          body: note ? { note } : {},
        }),
      ),
    onSuccess: () => refresh(queryClient),
  });
}

/**
 * "Bekræft navn" for a person Theta verified (a live grant): the legal name as
 * it stands on the ID shown, at least two words. Turns the confirmed name on
 * at once, showing the first and the last word.
 */
export function useConfirmVerifiedName() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, legalName }: { userId: number; legalName: string }) =>
      dataOf<AdminUserVerification>(
        await thetaApi.http.PUT("/admin/users/{id}/verified-name", {
          params: { path: { id: userId } },
          body: { legalName },
        }),
      ),
    onSuccess: () => refresh(queryClient),
  });
}

export function useRevokeThetaVerification() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (userId: number) =>
      dataOf<AdminUserVerification>(
        await thetaApi.http.DELETE("/admin/users/{id}/theta-verification", { params: { path: { id: userId } } }),
      ),
    onSuccess: () => refresh(queryClient),
  });
}

export function useDismissVerificationRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      unwrapV1<null>(
        await thetaApi.http.POST("/admin/verification-requests/{id}/dismiss", { params: { path: { id } } }),
      );
    },
    onSuccess: () => refresh(queryClient),
  });
}

/** How a request is sorted; `null` takes the tag off. */
export function useTagVerificationRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, tag }: { id: number; tag: AdminVerificationRequest["tag"] }) => {
      unwrapV1<null>(
        await thetaApi.http.PUT("/admin/verification-requests/{id}/tag", { params: { path: { id } }, body: { tag } }),
      );
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: requestsKey }),
  });
}

/**
 * A mail to the person. The request stays open. `idempotencyKey` is the
 * caller's, held across a retry: a press after an answer that never arrived
 * must not mail them twice.
 */
export function useReplyToVerificationRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, subject, body, idempotencyKey }: { id: number; subject: string; body: string; idempotencyKey: string }) => {
      unwrapV1<null>(
        await thetaApi.http.POST("/admin/verification-requests/{id}/reply", {
          params: { path: { id } },
          body: { subject, body },
          headers: { "Idempotency-Key": idempotencyKey },
        }),
      );
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: requestsKey }),
  });
}

/** The standard replies, one per tag. */
export function useVerificationReplyTemplates() {
  return useQuery({
    queryKey: templatesKey,
    queryFn: async () =>
      dataOf<VerificationReplyTemplate[]>(await thetaApi.http.GET("/admin/verification-reply-templates", {})),
    enabled: useIsAdmin(),
    retry: retryUnlessRefused,
  });
}

export function useSaveVerificationReplyTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ tag, subject, body }: VerificationReplyTemplate) =>
      dataOf<VerificationReplyTemplate>(
        await thetaApi.http.PUT("/admin/verification-reply-templates/{tag}", {
          params: { path: { tag } },
          body: { subject, body },
        }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: templatesKey }),
  });
}

/** The one mail to every unverified account. Once per date; the server refuses a second. */
export function useSendVerificationAnnouncement() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      dataOf<NonNullable<AdminVerificationStatus["announcement"]>>(
        await thetaApi.http.POST("/admin/verification/announcement", {}),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKey }),
  });
}
