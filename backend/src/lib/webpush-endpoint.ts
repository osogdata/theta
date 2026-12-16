/**
 * THE PUSH SERVICES A WEB PUSH SUBSCRIPTION MAY POINT AT.
 *
 * A subscription's `endpoint` comes from the member's browser, which is to say
 * from the request body: nothing stops a client sending any URL at all, and
 * the backend POSTs to it every time that member is notified. Left open, that
 * is a request from inside the cluster to an address of the caller's choosing,
 * with `errorCount` telling them whether it answered. So the endpoint is held
 * to the push services browsers actually use, when it is stored
 * (`CreatePushSubscriptionBodySchema`) and again when it is sent to
 * (`sendWebPush`), which also covers a row stored before this check existed.
 *
 *   fcm.googleapis.com            Chrome, Edge on Android, Opera, Samsung
 *   jmt17.google.com              Chrome's older FCM endpoint, still handed out
 *   web.push.apple.com            Safari
 *   *.push.services.mozilla.com   Firefox
 *   *.notify.windows.com          Edge's WNS endpoint
 *
 * A browser that registers somewhere new gets a 422 on subscribe, which is the
 * right failure: the list is short, and adding a host is a one-line change made
 * on purpose. `outbound-metrics.ts` labels the same hosts `webpush`.
 */

const EXACT_HOSTS = new Set(["fcm.googleapis.com", "jmt17.google.com", "web.push.apple.com"]);
const HOST_SUFFIXES = [".push.services.mozilla.com", ".notify.windows.com"];

/** Is this a push service's hostname? `URL` has already lower-cased it. */
export function isWebPushHost(host: string): boolean {
  return EXACT_HOSTS.has(host) || HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * May a web push subscription use this endpoint? HTTPS on the default port, no
 * credentials in the URL, and a host from the list above.
 */
export function isWebPushEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    isWebPushHost(url.hostname)
  );
}
