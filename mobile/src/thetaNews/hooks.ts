import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { useCallback, useRef } from "react";

import { useAuthMaybe } from "../auth/AuthProvider";
import { useApi } from "../dm/hooks";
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
/**
 * The feed's card. NOT in the cold-start snapshot (src/cachePolicy.ts keeps
 * the feed's prompts): a kept card the member has since seen would come back
 * at the next launch and go again a moment later. Read when the feed mounts
 * and on a pull to refresh, so a card seen goes with the feed's next read,
 * never while it is on screen.
 */
const TOP_KEY = ["theta-news", "top"] as const;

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

/**
 * Seen once per member, post and launch (the server keeps it; D8): the card
 * held on screen a second, or the post opened. By member, so the next one to
 * sign in on this phone is told afresh.
 */
const seen = new Set<string>();
export function useMarkThetaNewsSeen(): (postId: number) => void {
  const api = useApi();
  const userId = useShell().me?.id;
  return useCallback(
    (postId: number) => {
      if (userId == null) return;
      const key = `${userId}:${postId}`;
      if (seen.has(key)) return;
      seen.add(key);
      api.thetaNewsSeen(postId).catch(() => seen.delete(key));
    },
    [api, userId],
  );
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
    onMutate: async (patch) => {
      // A read on its way would land over the change shown here.
      await Promise.all([qc.cancelQueries({ queryKey: THETA_NEWS_SETTINGS_KEY }), qc.cancelQueries({ queryKey: TOP_KEY })]);
      const before = qc.getQueryData<ThetaNewsSettings>(THETA_NEWS_SETTINGS_KEY);
      const tops = qc.getQueriesData<ThetaNewsTop>({ queryKey: TOP_KEY });
      qc.setQueryData<ThetaNewsSettings>(THETA_NEWS_SETTINGS_KEY, (s) => (s ? { ...s, ...patch } : s));
      if (patch.push !== undefined) qc.setQueriesData<ThetaNewsTop>({ queryKey: TOP_KEY }, (d) => (d ? { ...d, askPush: false } : d));
      return { before, tops };
    },
    onError: (_e, _patch, ctx) => {
      qc.setQueryData(THETA_NEWS_SETTINGS_KEY, ctx?.before);
      // The question comes back with the failed answer.
      for (const [key, data] of ctx?.tops ?? ([] as [QueryKey, ThetaNewsTop | undefined][])) qc.setQueryData(key, data);
    },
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
 * registers the device once it is. Whether the phone will show a push: false
 * when it says no (now, or for good before); null when the phone could not
 * be asked.
 */
export function useAskPushPermission(): () => Promise<boolean | null> {
  const authNow = useAuthMaybe();
  // By ref: auth is a new object on every /me poll.
  const auth = useRef(authNow);
  auth.current = authNow;
  return useCallback(async () => {
    try {
      const before = await Notifications.getPermissionsAsync();
      if (before.granted) return true;
      if (!before.canAskAgain) return false;
      const granted = (await Notifications.requestPermissionsAsync()).granted;
      if (granted) auth.current?.registerPush();
      return granted;
    } catch {
      return null;
    }
  }, []);
}

/**
 * "Notifikation ved nyt" on: the permission first, then the switch, which is
 * the member's answer either way (the bell rows come regardless). `blocked`:
 * the phone will not show the push, which the caller says, with the way to
 * the phone's settings.
 */
export function useTurnPushOn(): () => Promise<{ blocked: boolean }> {
  const update = useUpdateThetaNewsSettings();
  const ask = useAskPushPermission();
  return useCallback(async () => {
    const shows = await ask();
    await update({ push: true });
    return { blocked: shows === false };
  }, [ask, update]);
}
