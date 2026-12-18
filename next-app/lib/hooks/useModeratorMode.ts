"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * MODERATORTILSTAND: whether Theta's staff want the moderator tools on group
 * pages (`StaffGroupBar`: open a closed group read-only, see its admins,
 * delete it). Off unless switched on under Anmeldelser, so a staff member's
 * own groups look as they do to everybody else. Per browser, in
 * localStorage: a display choice, not a permission. The server still decides
 * who is staff (`group.staff`) and enforces every action.
 */
const KEY = "theta.moderatorMode";
/** Same-tab changes: the `storage` event only fires in OTHER tabs. */
const EVENT = "theta:moderator-mode";

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(EVENT, onChange);
  };
}

/** `[on, setOn]`. Off on the server and in the first render, so the bar never flashes in. */
export function useModeratorMode(): [boolean, (next: boolean) => void] {
  const on = useSyncExternalStore(subscribe, read, () => false);
  const set = useCallback((next: boolean) => {
    try {
      if (next) window.localStorage.setItem(KEY, "1");
      else window.localStorage.removeItem(KEY);
    } catch {
      // Storage refused (private mode): nothing to keep, the switch stays off.
    }
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [on, set];
}
