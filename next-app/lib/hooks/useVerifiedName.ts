"use client";

import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { components } from "@theta/api-client";
import { dataOf, thetaApi, unwrapV1 } from "../api/theta";
import { meKey } from "./useCurrentUser";

export type VerifiedName = components["schemas"]["VerifiedName"];
export type VerifiedNameOffer = components["schemas"]["VerifiedNameOffer"];

/**
 * "BEKRÆFTET NAVN" (tier 2): a verified person shows words of their legal
 * name, with the blue check beside it everywhere.
 *
 * The MitID round trip leaves through `/verificer?formaal=navn` and comes back
 * there; `/verificer` trades the id token for an OFFER (`POST
 * /me/verified-name/mitid`: the name's words and a sealed ten-minute token,
 * nothing stored) and keeps it here, in this tab's sessionStorage, for
 * /indstillinger/verificering to show the picker. Never in a URL: the words
 * are the person's legal name.
 */
export const NAME_OFFER_KEY = "theta_verified_name_offer";
/** Set before MitID is started for the name, read by `/verificer` on its way back. */
export const NAME_PURPOSE_KEY = "mitid_purpose";
/** `?formaal=navn` on `/verificer`: MitID is for the confirmed name, not for verifying. */
export const NAME_PURPOSE = "navn";

export function readNameOffer(): VerifiedNameOffer | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(NAME_OFFER_KEY);
    if (!raw) return null;
    const offer = JSON.parse(raw) as Partial<VerifiedNameOffer>;
    if (typeof offer.token !== "string" || !Array.isArray(offer.words)) return null;
    return {
      token: offer.token,
      words: offer.words.filter((w): w is string => typeof w === "string"),
      sameLegalName: offer.sameLegalName === true,
    };
  } catch {
    return null;
  }
}

export function storeNameOffer(offer: VerifiedNameOffer) {
  sessionStorage.setItem(
    NAME_OFFER_KEY,
    JSON.stringify({ token: offer.token, words: offer.words, sameLegalName: offer.sameLegalName }),
  );
}

export function clearNameOffer() {
  sessionStorage.removeItem(NAME_OFFER_KEY);
}

/** The words of a stored legal name, split as the server splits it: on whitespace. */
export function legalNameWords(legalName: string): string[] {
  return legalName.trim().split(/\s+/).filter(Boolean);
}

/** Me, and every profile read: the badge, the name and the name changes left all move. */
function refresh(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: meKey });
  void queryClient.invalidateQueries({ queryKey: ["v1", "user"] });
}

/** `POST /me/verified-name/mitid`: MitID's id token for an offer of the name's words. */
export async function fetchNameOffer(idToken: string): Promise<VerifiedNameOffer> {
  return dataOf<VerifiedNameOffer>(await thetaApi.http.POST("/me/verified-name/mitid", { body: { idToken } }));
}

/**
 * Pick the shown words (`keep`: indexes into the words, at least two, in
 * order; the last kept is the last name). With the offer's `token` this turns
 * the confirmed name on, or puts a new legal name under it, for free; without
 * (or with a `sameLegalName` offer) it re-picks words of the stored name,
 * which spends the free name change (`422` with none left, drizzle/0201).
 */
export function usePickVerifiedName() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { token?: string; keep: number[] }) =>
      dataOf<VerifiedName>(await thetaApi.http.PUT("/me/verified-name", { body })),
    onSuccess: () => refresh(queryClient),
  });
}

/** Turn it off: the name becomes free text again. Free: no name change is spent. */
export function useRemoveVerifiedName() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      unwrapV1<null>(await thetaApi.http.DELETE("/me/verified-name", {}));
    },
    onSuccess: () => refresh(queryClient),
  });
}

/** Where the picker is: a whole page load, as the MitID round trip that led here was. */
export function goToNamePicker() {
  window.location.replace(NAME_SETTINGS_PATH);
}

export const NAME_SETTINGS_PATH = "/indstillinger/verificering";

/** "Verificér dig med navn": MitID for the name, and back to the settings after. */
export const NAME_MITID_HREF = `/verificer?formaal=${NAME_PURPOSE}&return=${encodeURIComponent(NAME_SETTINGS_PATH)}`;
