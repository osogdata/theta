import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { useCallback, useRef } from "react";

import { useAuthMaybe } from "../auth/AuthProvider";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useShell } from "../shell/Shell";
import type { ThetaNewsSettings, ThetaNewsTop } from "./api";

/** The web's path of the index, and of an article on it (a web page in the app). */
export const THETA_NEWS_PATH = "/om/nyheder";
export const thetaNewsPostPath = (id: number) => `${THETA_NEWS_PATH}/${id}`;
/** Where the changelog moved to (D1): a web page. */
export const CHANGELOG_PATH = `${THETA_NEWS_PATH}/changelog`;

/** The member's two switches, one value for the index and Notifikationer. */
export const THETA_NEWS_SETTINGS_KEY = ["me", "theta-news"] as const;
export const THETA_NEWS_LIST_KEY = ["theta-news", "list"] as const;
/**
 * The feed's slim card. NOT in the cold-start snapshot (src/cachePolicy.ts
 * keeps the feed's prompts): a kept card the member has since opened or
 * closed would come back at the next launch and go again a moment later.
 */
const TOP_KEY = ["theta-news", "top"] as const;

const NO_CARD: ThetaNewsTop = { post: null };

/**
 * THE FEED'S SLIM CARD: the newest article until the member opens it or
 * closes the card, or none. A server from before OSO-2326 answers 404: no
 * card, never an error on the feed.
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
 * The slim card opened or closed with ×: the server is told (`POST
 * /theta-news/seen`, it stops sending the card) and the card goes at once.
 * A read on its way would bring it back, so that is called off first. A
 * failed write leaves it gone until the feed's next read brings it again.
 */
export function useMarkThetaNewsSeen(): (postId: number) => void {
  const api = useApi();
  const qc = useQueryClient();
  return useCallback(
    (postId: number) => {
      void qc.cancelQueries({ queryKey: TOP_KEY });
      qc.setQueriesData<ThetaNewsTop>({ queryKey: TOP_KEY }, (d) => (d?.post?.id === postId ? NO_CARD : d));
      api.thetaNewsSeen(postId).catch(() => {});
    },
    [api, qc],
  );
}

export function useThetaNewsSettings() {
  const api = useApi();
  return useQuery({ queryKey: THETA_NEWS_SETTINGS_KEY, queryFn: async () => (await api.thetaNewsSettings()).data });
}

/**
 * Saves a switch the moment it changes, shown at once; a failure puts the
 * value back and rejects, so the switch says "not saved". The feed's card
 * follows "Vis i mit feed".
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
      await qc.cancelQueries({ queryKey: THETA_NEWS_SETTINGS_KEY });
      const before = qc.getQueryData<ThetaNewsSettings>(THETA_NEWS_SETTINGS_KEY);
      qc.setQueryData<ThetaNewsSettings>(THETA_NEWS_SETTINGS_KEY, (s) => (s ? { ...s, ...patch } : s));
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
 * the OS still lets us ask, as Notifikationer's "Slå push til" does, and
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
 * "Notifikationer om nyheder" on: the permission first, then the switch, which
 * is the member's answer either way (the bell rows come regardless). `blocked`:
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
