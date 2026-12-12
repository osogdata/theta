"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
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
  passkeyChallenge,
  passkeyRegistration,
  addPasskey,
  adminResetTwoStep,
  activateTwoStep,
  dismissTwoStepOffer,
} from "@/lib/api/twoStep";
import { platformPasskeyAvailable, type AssertionJSON, type RegistrationJSON } from "@/lib/webauthn";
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
 * Pass the second factor: a typed code, or a passkey. For a passkey the
 * caller fetched the challenge first (`usePasskeyChallenge`) and hands over
 * the `get()` its press started (Safari asks only in a user's gesture);
 * this waits for it and verifies. On success `/me` and
 * everything under it is read again: a pending session has just become a
 * full one, and a staff lock may have lifted. A closed passkey prompt
 * rejects with the browser's `NotAllowedError` (`passkeyCancelled`).
 */
export function useVerifyTwoStep() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (
      proof: { method: "totp" | "recoveryCode"; code: string } | { method: "passkey"; assertion: Promise<AssertionJSON> },
    ) =>
      proof.method === "passkey"
        ? verifyTwoStep({ method: "passkey", credential: await proof.assertion })
        : verifyTwoStep(proof),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: meKey });
    },
  });
}

/** A passkey challenge for the second step, fetched before the press. */
export const usePasskeyChallenge = () => useMutation({ mutationFn: passkeyChallenge, gcTime: 0 });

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
/**
 * "Slå totrinsbekræftelse til" after the recovery codes. Its answer is the
 * settings document, kept at once (Færdig lists the methods from it), and
 * `/me` is read again (the offer, the staff lock).
 */
export function useActivateTwoStep() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      try {
        return await activateTwoStep();
      } catch (err) {
        // A `409` may be the retry of a press whose answer was lost after the server turned it on.
        if (!isThetaError(err) || err.status !== 409) throw err;
        const now = await fetchTwoStep();
        if (now.enabled) return now;
        throw err;
      }
    },
    onSuccess: (twoStep) => {
      queryClient.setQueryData(twoStepKey, twoStep);
      void queryClient.invalidateQueries({ queryKey: meKey, exact: true });
    },
  });
}
/** "Ikke nu" / "Spring over" on the offer; `/me` is read again, so it says no more. */
export const useDismissTwoStepOffer = () => useTwoStepWrite(dismissTwoStepOffer);

/**
 * This device can make a passkey of its own (Touch ID, Windows Hello, a
 * phone's screen lock), so the setup suggests one. `undefined` until the
 * browser has answered.
 */
export function usePlatformPasskey(): boolean | undefined {
  const [available, setAvailable] = useState<boolean>();
  useEffect(() => {
    let live = true;
    void platformPasskeyAvailable().then((yes) => {
      if (live) setAvailable(yes);
    });
    return () => {
      live = false;
    };
  }, []);
  return available;
}

/**
 * A PASSKEY IN TWO PRESSES' WORTH (Safari wants `create()` called in the
 * press itself): `usePasskeyOptions` asks for the options first (with the
 * account's proof when it turns two-step on, a step-up by the transport
 * while it is on), then `useStorePasskey` is handed the `create()` the
 * press started and stores what it makes. The first one answers the
 * recovery codes.
 */
export const usePasskeyOptions = () =>
  useMutation({ mutationFn: passkeyRegistration, gcTime: 0 });

export const useStorePasskey = () =>
  useTwoStepWrite(
    async ({ made, name }: { made: Promise<RegistrationJSON>; name?: string }) =>
      addPasskey({ credential: await made, ...(name ? { name } : {}) }),
    { secret: true },
  );

/** Staff: reset a member's two-step (D7.3); their security log is read again. */
export function useAdminResetTwoStep(userId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => adminResetTwoStep(userId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["v1", "admin", "user-lookup"] });
    },
  });
}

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

/**
 * ONE SEND AT A TIME (OSO-2225 click-through): `isPending` is drawn a
 * moment after the press, so a double click sent `/two-step/verify` (which
 * counts wrong codes) or `/totp/confirm` twice. This is set in the press
 * itself: `once(done => mutate(…, { onSettled: done }))`.
 */
export function useOneAtATime() {
  const busy = useRef(false);
  return useCallback((send: (done: () => void) => void) => {
    if (busy.current) return;
    busy.current = true;
    send(() => {
      busy.current = false;
    });
  }, []);
}

/**
 * AFTER A REFUSAL, THE FOCUS GOES BACK TO WHAT TO FIX: the field marked
 * invalid, else the first field. The one typed in was disabled while it was
 * sent, which leaves the focus on the page. Put the ref on what holds them.
 */
export function useFocusOnError<T extends HTMLElement>(failed: boolean) {
  const box = useRef<T>(null);
  useEffect(() => {
    if (!failed) return;
    const within = box.current;
    const target =
      within?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      within?.querySelector<HTMLElement>("input:not([disabled]):not([type=hidden])");
    target?.focus();
  }, [failed]);
  return box;
}

/** After an act that took away what had the focus (a row, a dialog's opener): the heading that is left. */
export function focusSoon(id: string): void {
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}
