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

/** "Vis dem" is a look at the leftovers, not a place to come back to: the filters before it stay stored. */
export function saveFilters(f: EventFilters) {
  if (f.place?.kind === "unplaced") return;
  try {
    SecureStore.setItem(KEY, JSON.stringify(f));
  } catch {
    // Held while the app runs.
  }
}
