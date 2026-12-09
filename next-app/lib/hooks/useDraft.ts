import { useCallback, useEffect, useState } from "react";

/**
 * Auto-save a text draft to localStorage, keyed by `scope`. Hydrates the saved
 * value on mount, persists on every change, and removes the entry when the text
 * is cleared. `initial` is the value when nothing is saved. Pass `null` as
 * the scope to disable persistence (state-only).
 *
 * `session` keeps it in sessionStorage instead: kept while the tab is open,
 * through a reload and a trip to another page, and gone when the tab closes.
 * For what a stranger types on a shared computer (`useSignupDraft`).
 *
 * Scope examples: `post:my-group-slug`, `comment:123`, `comment:123:45`.
 */
export function useDraft(scope: string | null, { session = false, initial = "" }: { session?: boolean; initial?: string } = {}) {
  const storageKey = scope ? `${DRAFT_PREFIX}${scope}` : null;
  const [value, setValue] = useState(initial);
  // Tracks which key the current `value` was hydrated from, so the persist
  // effect doesn't fire (and wipe the saved draft) before hydration completes.
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!storageKey) return;
    let saved = initial;
    try {
      saved = storeOf(session).getItem(storageKey) ?? initial;
    } catch {
      // localStorage unavailable (SSR, privacy mode) — fall back to empty.
    }
    // localStorage is unavailable during SSR; reading it in render would produce
    // a hydration mismatch, so the draft is hydrated on mount instead.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setValue(saved);
    setHydratedKey(storageKey);
    // `initial` is read once per key, as `useState`'s is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey, session]);

  useEffect(() => {
    if (!storageKey || hydratedKey !== storageKey) return;
    try {
      // `initial` is a guess, not something typed: it is never saved for another form to show.
      if (value && value !== initial) storeOf(session).setItem(storageKey, value);
      else storeOf(session).removeItem(storageKey);
    } catch {
      // Ignore write failures (quota, privacy mode).
    }
  }, [storageKey, hydratedKey, value, session, initial]);

  /**
   * Drop the SAVED draft and leave `value` alone — for a form that is leaving
   * (posted, or discarded) and should not blank itself on the way out.
   */
  const forget = useCallback(() => {
    if (!storageKey) return;
    try {
      storeOf(session).removeItem(storageKey);
    } catch {
      // Ignore.
    }
  }, [storageKey, session]);

  const clear = useCallback(() => {
    setValue("");
    forget();
  }, [forget]);

  /**
   * Whether `value` is the saved draft yet. It is `""` both before hydration
   * and when there is nothing saved, and a caller that writes into an empty
   * box on mount — the reply composer's @-tag prefill (OSO-596) — has to tell
   * those two apart or it overwrites the draft it was supposed to leave alone.
   * With persistence off there is nothing to wait for.
   */
  const hydrated = storageKey === null || hydratedKey === storageKey;

  return { value, setValue, clear, forget, hydrated };
}

function storeOf(session: boolean): Storage {
  return session ? sessionStorage : localStorage;
}

export const DRAFT_PREFIX = "theta:draft:";

/** Whose the saved drafts are: a user id, outside `DRAFT_PREFIX`'s keys. */
const DRAFT_OWNER_KEY = "theta:draft-owner";

/**
 * Drop every saved draft, and whose they were (OSO-1216). The draft keys carry
 * no user, so on a shared browser the next person to sign in would open the
 * previous one's unfinished post, with groups picked that they cannot see.
 * Called when the reader signs out, and by `claimDrafts` for another user.
 */
export function clearDrafts(): void {
  try {
    dropKeys(localStorage, DRAFT_PREFIX);
    dropKeys(sessionStorage, DRAFT_PREFIX);
    localStorage.removeItem(DRAFT_OWNER_KEY);
  } catch {
    // Ignore (privacy mode): there is nothing stored to leak.
  }
}

/** Every key in `store` that starts with `prefix`, removed. */
function dropKeys(store: Storage, prefix: string): void {
  for (let i = store.length - 1; i >= 0; i--) {
    const key = store.key(i);
    if (key?.startsWith(prefix)) store.removeItem(key);
  }
}

/**
 * The forms of someone not signed in (`useSignupDraft`, the login's address):
 * once anyone is signed in, in whatever way (a mailed link in another tab,
 * MitID), they are not kept for the next person at this computer (OSO-1923).
 */
const SIGNED_OUT_SCOPES = ["signup:", "login:"];

/**
 * `userId` is the one signed in (from `GET /me`): the saved drafts are theirs
 * from now on, and drafts another user left are dropped first (OSO-1216).
 * Nobody signed in changes nothing, so a session that simply expired keeps
 * its reader's unsent post for when they sign in again.
 */
export function claimDrafts(userId: number): void {
  try {
    for (const scope of SIGNED_OUT_SCOPES) dropKeys(sessionStorage, `${DRAFT_PREFIX}${scope}`);
    const owner = localStorage.getItem(DRAFT_OWNER_KEY);
    if (owner === String(userId)) return;
    if (owner !== null) clearDrafts();
    localStorage.setItem(DRAFT_OWNER_KEY, String(userId));
  } catch {
    // Ignore (privacy mode): there is nothing stored to leak.
  }
}

/**
 * Write `text` as `scope`'s draft unless one is already there — for a screen
 * that knows what the next composer should start from before it mounts
 * (OSO-1047: a post's link, into the conversation it leads to).
 */
export function seedDraft(scope: string, text: string): void {
  const key = `${DRAFT_PREFIX}${scope}`;
  try {
    if (!localStorage.getItem(key)) localStorage.setItem(key, text);
  } catch {
    // Ignore (privacy mode): the composer simply starts empty.
  }
}

/**
 * Carry `from`'s draft over to `to` unless `to` already has one — for a
 * composer whose address changes under the text (OSO-1310: adding a person
 * to a new message), so what was written follows it rather than hiding
 * under the old address.
 *
 * With `append`, a draft already at `to` is kept and the text added after it,
 * a blank line between — once: text already in it is not added twice. For a
 * message carried into a conversation that may hold a half-written one
 * ("Send som besked" back into a conversation you left, as Native's).
 */
export function moveDraft(from: string, to: string, { append = false }: { append?: boolean } = {}): void {
  try {
    const text = localStorage.getItem(`${DRAFT_PREFIX}${from}`);
    const there = localStorage.getItem(`${DRAFT_PREFIX}${to}`);
    if (!text || (there && !append)) return;
    const trimmed = text.trim();
    if (there && !there.includes(trimmed)) localStorage.setItem(`${DRAFT_PREFIX}${to}`, `${there.trimEnd()}\n\n${trimmed}`);
    else if (!there) localStorage.setItem(`${DRAFT_PREFIX}${to}`, text);
    localStorage.removeItem(`${DRAFT_PREFIX}${from}`);
  } catch {
    // Ignore (privacy mode): there is no saved draft to move.
  }
}

/**
 * Rewrite `scope`'s saved draft through `update` — for a composer whose send
 * failed after it may have unmounted (its own `setValue` then reaches
 * nothing), so the message is still there the next time it opens.
 */
export function updateSavedDraft(scope: string, update: (saved: string) => string): void {
  const key = `${DRAFT_PREFIX}${scope}`;
  try {
    const next = update(localStorage.getItem(key) ?? "");
    if (next) localStorage.setItem(key, next);
    else localStorage.removeItem(key);
  } catch {
    // Ignore (privacy mode): there is no saved draft to keep.
  }
}
