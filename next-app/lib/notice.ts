/**
 * A SHORT NOTICE AT THE BOTTOM OF THE SCREEN — "Linket er kopieret" — for an
 * action whose result has nowhere else to show: the menu that started it has
 * already closed. One at a time; a new one replaces the last. `NoticeHost`
 * (mounted once in the root layout) is the only reader.
 */

export interface Notice {
  /** Changes with every notice, so the same text twice still shows again. */
  id: number;
  text: string;
  /** A way on from it: "Gemt." and then "Se alle notifikationsindstillinger" (OSO-1640). */
  link?: { href: string; label: string };
  /** The page it was shown on: a notice with a link goes once the page is another. */
  path?: string;
}

/**
 * How long a notice stays before it fades: long enough to read twice at an
 * easy pace (WCAG 2.2.1), and it waits while the pointer is on it (`holdNotice`).
 */
export const NOTICE_MS = 5000;

let current: Notice | null = null;
let nextId = 1;
let timer: ReturnType<typeof setTimeout> | null = null;
/** How long the current notice holds: `NOTICE_MS`, or what `showNotice` was asked for. */
let holdMs = NOTICE_MS;
const listeners = new Set<() => void>();

function publish(next: Notice | null) {
  current = next;
  for (const listener of listeners) listener();
}

function startTimer() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    publish(null);
  }, holdMs);
}

/**
 * A notice with a link does not fade by itself: somebody on a keyboard or a
 * screen reader needs the time to get to the link (WCAG 2.2.1). It stays
 * until it is closed (`dismissNotice`, its ×) or the next notice replaces it.
 * `opts.ms` holds a notice without a link longer than `NOTICE_MS` (the full call's 8 s).
 */
export function showNotice(text: string, link?: Notice["link"], opts?: { ms?: number }): void {
  holdMs = opts?.ms ?? NOTICE_MS;
  publish({ id: nextId++, text, link, path: typeof location === "undefined" ? undefined : location.pathname });
  if (link) {
    if (timer) clearTimeout(timer);
    timer = null;
  } else {
    startTimer();
  }
}

export function dismissNotice(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  publish(null);
}

/** The pointer is on the notice: it stays until the pointer leaves (`releaseNotice`). */
export function holdNotice(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** The pointer has left the notice: its full time starts again. */
export function releaseNotice(): void {
  if (current && !current.link) startTimer();
}

export function subscribeToNotice(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

export function currentNotice(): Notice | null {
  return current;
}
