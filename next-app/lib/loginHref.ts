/**
 * "Log ind, og kom tilbage hertil" — the one spelling of the login redirect.
 *
 * Every "Log ind" a screen draws for a signed-out reader carries the page they
 * were on. Since open sign-up (2026-12-02) it goes to `/login/log-ind`, the
 * sign-in on its own in the sign-up's layout, with a way back to that page —
 * not to `/login`, which is now the welcome screen for somebody who opens
 * Theta from nothing. `middleware.ts` still bounces a signed-out browser to
 * `/login?redirect=`: there is no page behind them to go back to.
 *
 * `redirectTo` is a PATHNAME (`usePathname()`, or a path built from route
 * params) — not a full URL, which the open-redirect guard ignores in favour of
 * `/feed`.
 */
export function loginHref(redirectTo: string): string {
  return `/login/log-ind?redirect=${encodeURIComponent(redirectTo)}`;
}

/**
 * "Opret konto" from a page. On a group invitation the sign-up is the
 * invitation's: its own (`?invite=`, the address filled in) or, from an open
 * link, one that joins the link's group (`?link=`) or group conversation
 * (`?samtale=`, OSO-1713). On a member's personal link it is the open
 * sign-up with the link along (`?personlig=`), which records who invited and
 * tells them. Anywhere else, the ordinary open sign-up, and back to the page
 * once the account is made (`?redirect=`, R4), as "Log ind" does.
 */
export function signUpHref(pathname: string): string {
  const personal = /^\/invitationer\/personlig\/([^/]+)\/?$/.exec(pathname);
  if (personal) return `/login/opret-konto?personlig=${personal[1]}`;
  const link = /^\/invitationer\/link\/([^/]+)\/?$/.exec(pathname);
  if (link) return `/login/opret-konto?link=${link[1]}`;
  const chat = /^\/invitationer\/samtale\/([^/]+)\/?$/.exec(pathname);
  if (chat) return `/login/opret-konto?samtale=${chat[1]}`;
  const invite = /^\/invitationer\/(?!personlig\/|messenger\/|link\/?$|samtale\/?$)([^/]+)\/?$/.exec(pathname);
  if (invite) return `/login/opret-konto?invite=${invite[1]}`;
  // Nowhere to go back to: no page, the feed (where a new account goes anyway), the login, or an invitation of another kind.
  if (!pathname.startsWith("/") || pathname.startsWith("//") || pathname === "/" || /^\/(feed|login|invitationer)(\/|$|\?)/.test(pathname)) {
    return "/login/opret-konto";
  }
  return `/login/opret-konto?redirect=${encodeURIComponent(pathname)}`;
}
