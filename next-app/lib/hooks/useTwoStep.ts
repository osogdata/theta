"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  confirmTotp,
  fetchSecurityEvents,
  fetchTwoStep,
  newRecoveryCodes,
  removeFactor,
  renameFactor,
  startTotp,
  turnOffTwoStep,
  verifyTwoStep,
  type TwoStepMethod,
} from "@/lib/api/twoStep";
import { listSessions, revokeOtherSessions, revokeSession } from "@/lib/api/session";
import { meKey } from "@/lib/hooks/useConversations";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";

/**
 * Totrinsbekræftelse and Aktive sessioner (OSO-2225). Under `["v1", "me"]`,
 * so whatever re-reads `/me` (a sign-in, a step-up) re-reads these too.
 */
export const twoStepKey = [...meKey, "two-step"] as const;
const sessionsKey = [...meKey, "sessions"] as const;

export function useTwoStep({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({ queryKey: twoStepKey, queryFn: fetchTwoStep, retry: retryUnlessRefused, enabled });
}

/**
 * Pass the second factor. On success `/me` and everything under it is read
 * again: a pending session has just become a full one, and a staff lock may
 * have lifted.
 */
export function useVerifyTwoStep() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ method, code }: { method: TwoStepMethod; code: string }) => verifyTwoStep(method, code),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: meKey });
    },
  });
}

/**
 * A write on the factors: the settings page reads its document again, and
 * `/me` (the staff lock). `secret`: the answer holds recovery codes, which
 * the mutation cache must not keep once the dialog showing them is gone.
 */
function useTwoStepWrite<A, R>(mutationFn: (arg: A) => Promise<R>, { secret = false } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    ...(secret ? { gcTime: 0 } : {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: meKey });
    },
  });
}

/** Its answer is the TOTP secret: not kept once the setup dialog is gone. */
export const useStartTotp = () => useMutation({ mutationFn: startTotp, gcTime: 0 });
export const useConfirmTotp = () => useTwoStepWrite(confirmTotp, { secret: true });
export const useRenameFactor = () =>
  useTwoStepWrite(({ id, name }: { id: number; name: string }) => renameFactor(id, name));
export const useRemoveFactor = () => useTwoStepWrite(removeFactor);
export const useTurnOffTwoStep = () => useTwoStepWrite(turnOffTwoStep);
export const useNewRecoveryCodes = () => useTwoStepWrite(newRecoveryCodes, { secret: true });

/** My live logins, newest first. */
export function useSessions() {
  return useInfiniteQuery({
    queryKey: sessionsKey,
    queryFn: ({ pageParam }) => listSessions(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    retry: retryUnlessRefused,
  });
}

function useSessionsWrite<A>(mutationFn: (arg: A) => Promise<void>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: sessionsKey });
    },
  });
}

export const useRevokeSession = () => useSessionsWrite(revokeSession);
export const useRevokeOtherSessions = () => useSessionsWrite(revokeOtherSessions);

/**
 * A person's security log on /admin/brugere (D10). Under the lookup's key, so
 * a suspension or a lift (both logged) reads it again with the person.
 */
export function useSecurityEvents(userId: number) {
  return useInfiniteQuery({
    queryKey: ["v1", "admin", "user-lookup", "security-events", userId] as const,
    queryFn: ({ pageParam }) => fetchSecurityEvents(userId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    retry: retryUnlessRefused,
  });
}
