import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { useCallback, useRef } from "react";

import { useAuthMaybe } from "../auth/AuthProvider";
import { FEED_PROMPTS_KEY } from "../cachePolicy";
import { useApi } from "../dm/hooks";
import type { Api } from "../dm/api";
import { ApiError } from "../dm/transport";
import { useShell } from "../shell/Shell";
import type { ThetaNewsSettings, ThetaNewsTop } from "./api";

/** The web's path of the blog (D1), and of a post on it. */
export const THETA_NEWS_PATH = "/om/nyheder";
export const thetaNewsPostPath = (id: number) => `${THETA_NEWS_PATH}/${id}`;
/** Where the changelog moved to (D1): a web page. */
export const CHANGELOG_PATH = `${THETA_NEWS_PATH}/changelog`;

/** The member's two switches, one value for the blog's screen and Notifikationer (D12). */
export const THETA_NEWS_SETTINGS_KEY = ["me", "theta-news"] as const;
export const THETA_NEWS_LIST_KEY = ["theta-news", "list"] as const;
/** The feed's card: one of the feed's prompts, so the cold-start snapshot keeps it (src/cachePolicy.ts). */
const TOP_KEY = [FEED_PROMPTS_KEY, "theta-news"] as const;

const NO_CARD: ThetaNewsTop = { post: null, askPush: false };

/**
 * THE FEED'S CARD (D8): the newest post until it is seen, or none. A server
 * from before OSO-2326 answers 404: no card, never an error on the feed.
 */
export function useThetaNewsTop() {
  const api = useApi();
  const { me } = useShell();
  return useQuery({
    queryKey: [...TOP_KEY, me?.id],
    queryFn: async () => {
      try {
        return (await api.thetaNewsTop()).data ?? NO_CARD;
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return NO_CARD;
        throw e;
      }
    },
    enabled: !!me,
    staleTime: 60_000,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
}

/** Seen once per post and launch (the server keeps it; D8): the card held on screen a second, or the post opened. */
const seen = new Set<number>();
export function markThetaNewsSeen(api: Api, postId: number): void {
  if (seen.has(postId)) return;
  seen.add(postId);
  api.thetaNewsSeen(postId).catch(() => seen.delete(postId));
}

export function useThetaNewsSettings() {
  const api = useApi();
  return useQuery({ queryKey: THETA_NEWS_SETTINGS_KEY, queryFn: async () => (await api.thetaNewsSettings()).data });
}

/**
 * Saves a switch the moment it changes, shown at once; a failure puts the
 * value back and rejects, so the switch says "not saved". The card follows:
 * its push question goes once answered, the card itself with "Vis i mit feed".
 */
export function useUpdateThetaNewsSettings(): (patch: { push?: boolean; inFeed?: boolean }) => Promise<ThetaNewsSettings> {
  const api = useApi();
  const qc = useQueryClient();
  const { mutateAsync } = useMutation({
    mutationKey: [...THETA_NEWS_SETTINGS_KEY, "update"],
    scope: { id: "theta-news-settings" },
    mutationFn: async (patch: { push?: boolean; inFeed?: boolean }) => (await api.updateThetaNewsSettings(patch)).data,
    onMutate: (patch) => {
      const before = qc.getQueryData<ThetaNewsSettings>(THETA_NEWS_SETTINGS_KEY);
      qc.setQueryData<ThetaNewsSettings>(THETA_NEWS_SETTINGS_KEY, (s) => (s ? { ...s, ...patch } : s));
      if (patch.push !== undefined) qc.setQueriesData<ThetaNewsTop>({ queryKey: TOP_KEY }, (d) => (d ? { ...d, askPush: false } : d));
      return { before };
    },
    onError: (_e, _patch, ctx) => qc.setQueryData(THETA_NEWS_SETTINGS_KEY, ctx?.before),
    onSuccess: (data, patch) => {
      qc.setQueryData(THETA_NEWS_SETTINGS_KEY, data);
      if (patch.inFeed !== undefined) void qc.invalidateQueries({ queryKey: TOP_KEY });
    },
  });
  return mutateAsync;
}

/**
 * Turning push on asks for the phone's permission where it is not given and
 * the OS still lets us ask (D10), as Notifikationer's "Slå push til" does, and
 * registers the device once it is. The answer is the member's to give: the
 * switch is on either way.
 */
export function useAskPushPermission(): () => Promise<void> {
  const authNow = useAuthMaybe();
  // By ref: auth is a new object on every /me poll.
  const auth = useRef(authNow);
  auth.current = authNow;
  return useCallback(async () => {
    try {
      const before = await Notifications.getPermissionsAsync();
      if (before.granted || !before.canAskAgain) return;
      if ((await Notifications.requestPermissionsAsync()).granted) auth.current?.registerPush();
    } catch {
      // No push on this platform (the web preview): the switch is saved all the same.
    }
  }, []);
}

/** "Notifikation ved nyt" on: the permission first, then the switch. */
export function useTurnPushOn() {
  const update = useUpdateThetaNewsSettings();
  const ask = useAskPushPermission();
  return useCallback(async () => {
    await ask();
    return update({ push: true });
  }, [ask, update]);
}
