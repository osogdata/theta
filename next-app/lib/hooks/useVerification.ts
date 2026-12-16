"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError, type components } from "@theta/api-client";
import { dataOf, thetaApi, unwrapV1 } from "../api/theta";
import {
  keptJoinRefs,
  openVerificationSheet,
  setKeptJoins,
  subscribeToKeptJoins,
  subscribeToVerificationRule,
  verificationRule,
} from "../verificationSheet";
import { retryUnlessRefused } from "./queryRetry";

type Schemas = components["schemas"];
export type MyIdentityVerification = Schemas["MyIdentityVerification"];
export type VerificationCompleted = Schemas["VerificationCompleted"];

/**
 * Under `meKey` (`["v1", "me"]`), so everything that re-reads `/me` after
 * verifying re-reads this too. Spelled out, not spread from it: this module is
 * imported by most of the write surfaces, and reading `meKey` at import time
 * would break every test that stands a partial `useConversations` in.
 */
export const myVerificationKey = ["v1", "me", "verification"] as const;

/**
 * MANDATORY VERIFICATION, AS THIS READER MEETS IT (OSO-1577).
 *
 * `readOnly` is the whole rule: the date has passed and they are not verified.
 * It comes from `Me.verification`, the document every page already polls
 * (noted in `lib/verificationSheet.ts` as it arrives), so the flip at midnight
 * and becoming verified both arrive without a reload. Unknown (`/me` not here
 * yet, signed out) is NOT read-only: the server is still the one that
 * refuses, and its refusal opens the same sheet.
 *
 * `intercept()` is for a handler: `if (intercept()) return;` opens the sheet
 * instead of doing the thing. Markup is easier wrapped in `VerificationGate`.
 */
export function useVerificationGate() {
  const verification = useSyncExternalStore(subscribeToVerificationRule, verificationRule, () => undefined);
  const readOnly = !!verification && verification.enforced && !verification.isVerified;
  const intercept = useCallback(() => {
    if (!readOnly) return false;
    openVerificationSheet();
    return true;
  }, [readOnly]);
  return { readOnly, intercept, verification };
}

/** `GET /me/verification`: status, the open meeting request, and what is kept until verified. */
export function useMyVerification(enabled = true) {
  return useQuery({
    queryKey: myVerificationKey,
    queryFn: async () => dataOf<MyIdentityVerification>(await thetaApi.http.GET("/me/verification", {})),
    enabled,
    retry: retryUnlessRefused,
  });
}

/** Ask for the meeting with Theta: the route for people without MitID. */
export function useRequestVerificationMeeting() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (reason: string) =>
      dataOf<Schemas["VerificationRequest"]>(
        await thetaApi.http.POST("/me/verification-request", { body: { reason, consent: true } }),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: myVerificationKey }),
  });
}

/**
 * `403 joinHeld`: the server did not join the person but REMEMBERED the join,
 * and runs it the moment they are verified. To the person it is closer to a
 * success than a refusal, so a join button says so instead of drawing an error.
 */
export const isJoinHeld = (error: unknown): boolean => isThetaError(error, "joinHeld");

/**
 * WHETHER A JOIN OF THIS GROUP IS ALREADY KEPT for the reader. `isJoinHeld`
 * only knows the press that was just refused; this is what the server holds,
 * so a reload, another tab, or the account an invitation just made still says
 * "kept" where the join button would otherwise invite a second press.
 */
export function useIsJoinKept(group: number | string | null | undefined): boolean {
  const kept = useSyncExternalStore(subscribeToKeptJoins, keptJoinRefs, () => NONE_KEPT);
  return group != null && kept.includes(String(group));
}
const NONE_KEPT: readonly string[] = [];

/** Keeps the list above current. Mounted once, by the sheet's host. */
export function useKeptJoinsSync() {
  const { readOnly } = useVerificationGate();
  const { data } = useMyVerification(readOnly);
  useEffect(() => {
    setKeptJoins(readOnly && data ? data.heldJoins.flatMap((held) => [String(held.group.id), held.group.slug]) : []);
  }, [readOnly, data]);
}

/**
 * Being verified runs what was kept (joins, the launch page's community) at
 * once. This runs whatever is STILL kept, for the rare first run that was
 * interrupted between the verification and its joins.
 */
export function useCompleteHeld() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      dataOf<VerificationCompleted>(await thetaApi.http.POST("/me/verification/complete-held", {})),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: myVerificationKey });
      void queryClient.invalidateQueries({ queryKey: ["v1", "group"] });
      // A kept seat in a group conversation is taken too (OSO-1713). `conversationsKey`, spelled out as the key above is.
      void queryClient.invalidateQueries({ queryKey: ["v1", "conversations"] });
    },
  });
}

/**
 * TAKE BACK SOMETHING KEPT UNTIL VERIFICATION, so being verified later does
 * not join a group or make a community the person no longer wants. A kept
 * join is dropped by leaving, the address a real membership is left by; a
 * kept community has an address of its own, and so has a kept seat in a
 * group conversation (OSO-1713). Either way the list re-reads.
 */
export function useWithdrawHeld() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (held: { join: string } | { groupCreation: number } | { conversationJoin: number }) => {
      unwrapV1<null>(
        "join" in held
          ? await thetaApi.http.DELETE("/groups/{ref}/membership", { params: { path: { ref: held.join } } })
          : "conversationJoin" in held
            ? await thetaApi.http.DELETE("/me/verification/held-conversation-joins/{conversationId}", {
                params: { path: { conversationId: held.conversationJoin } },
              })
            : await thetaApi.http.DELETE("/me/held-group-creations/{id}", { params: { path: { id: held.groupCreation } } }),
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: myVerificationKey }),
  });
}
