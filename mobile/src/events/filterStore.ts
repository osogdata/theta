import * as SecureStore from "expo-secure-store";

import { FIRST_FILTERS, readFilters, type EventFilters } from "./filters";

/**
 * Begivenheder's filters, remembered on this phone (OSO-2357, decision 9) as
 * Udseende's choices and the Grupper tab's folds are (groups/foldState.ts):
 * SecureStore, read synchronously at the tab's first draw.
 */
const KEY = "theta.eventFilters";

export function loadFilters(): EventFilters {
  try {
    return readFilters(SecureStore.getItem(KEY)) ?? FIRST_FILTERS;
  } catch {
    // No store (the web preview): the first opening's.
    return FIRST_FILTERS;
  }
}

/** The caller stores "Vis dem" (no place) as the place it came from: it is a look at the leftovers, not a place to come back to. */
export function saveFilters(f: EventFilters) {
  try {
    SecureStore.setItem(KEY, JSON.stringify(f));
  } catch {
    // Held while the app runs.
  }
}

/** Signed out (cache.ts `forgetEverything`): the next member on this phone starts afresh. */
export function forgetEventFilters() {
  void SecureStore.deleteItemAsync(KEY).catch(() => {});
}
