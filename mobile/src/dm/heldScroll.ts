/**
 * A SCROLL TO PASS ON LATER: what the event said, not the event.
 *
 * `ChatScroll` (keyboard.tsx) holds the last scroll while the Android keyboard
 * slides and passes it on once the keyboard is up. React Native clears the
 * event it dispatched once its handlers have run (`nativeEvent` becomes null),
 * so the event itself, passed on a moment later, crashed whoever read it: the
 * list's own bookkeeping (`layoutMeasurement`) and the thread's arrow
 * (`contentOffset`), every time a thread's list scrolled under the rising
 * keyboard (THETA-MOBILE-13/14/1C/1D, 2026-12-06). So the parts are copied out
 * while the event is live.
 *
 * Free of react-native so `scripts/check-held-scroll.cjs` can load it.
 */
export function holdScroll<E extends { nativeEvent: object; timeStamp?: number }>(e: E): E {
  const n = e.nativeEvent as Record<string, unknown>;
  const copy = (v: unknown) => (v && typeof v === "object" ? { ...(v as object) } : v);
  const nativeEvent = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, copy(v)]));
  return { ...e, nativeEvent, timeStamp: e.timeStamp } as E;
}
