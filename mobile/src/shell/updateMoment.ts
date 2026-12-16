/**
 * WHEN THE APP LOOKS FOR AN UPDATE, AND WHEN IT SWITCHES TO ONE (OSO-1683):
 * the pure half of OtaUpdates.tsx, checked by scripts/check-update-moment.cjs.
 */

const MINUTE = 60_000;
/** At most one check per this long. The launch's own check (app.json `ON_LOAD`) counts as one. */
export const CHECK_EVERY = 30 * MINUTE;
/** Away at least this long, the reader is starting over: the moment a cold start would have been. */
export const AWAY_LONG = 30 * MINUTE;

export function checkDue(now: number, lastCheck: number): boolean {
  return now - lastCheck >= CHECK_EVERY;
}

/** A navigator's state, as much of it as this reads. */
export type NavState = { index?: number; routes: readonly { name: string; state?: NavState }[] };

/**
 * The feed's root in front with nothing over it, and no screen pushed on any
 * tab: what a cold start opens on, so a reload changes nothing the reader
 * sees. Nothing pushed anywhere also means no composer, no thread, no post
 * with its comment box, no WebView and no upload (they all live on pushed or
 * presented screens). Anything unexpected is not at rest.
 *
 * `state` is the container's root state: expo-router's own `__root` route
 * around the app's root stack (app/_layout.tsx). On that stack, `index` is
 * app/index.tsx, a Redirect that draws nothing; anything else beside the
 * tabs (the composer, Del, Anmeld, Giv feedback) is a screen over them.
 */
export function atRest(state: NavState | undefined): boolean {
  const root = state?.routes.length === 1 && state.routes[0].name === "__root" ? state.routes[0].state : state;
  const screens = root?.routes.filter((r) => r.name !== "index") ?? [];
  const tabs = screens.length === 1 && screens[0].name === "(tabs)" ? screens[0].state : undefined;
  if (!tabs || tabs.index === undefined || tabs.routes[tabs.index]?.name !== "(feed)") return false;
  // A tab never visited has no state yet.
  return tabs.routes.every((tab) => bare(tab.state));
}

const bare = (s: NavState | undefined): boolean => !s || (s.routes.length === 1 && bare(s.routes[0].state));

export type Moment = {
  /** An update is downloaded and waiting, from before the app came back. */
  pending: boolean;
  /** How long the app was in the background. */
  away: number;
  /** A notification tap or a link opened something since the app went away. */
  outside: boolean;
  atRest: boolean;
  /** Something open or running that a reload would end (OtaUpdates.tsx lists them). */
  busy: boolean;
};

export function mayReload(m: Moment): boolean {
  return m.pending && m.away >= AWAY_LONG && !m.outside && m.atRest && !m.busy;
}
