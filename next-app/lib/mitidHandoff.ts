import { translate, type Locale } from "./i18n/core";
import m from "./i18n/messages/mitidHandoff";

/**
 * THE MITID RESULT, FROM THE BROWSER BACK TO THE APP (OSO-846, middleware.ts).
 *
 * The app runs MitID in the system's auth session; Idura sends the result to
 * /verificer with a state starting "app.", and the middleware hands it to
 * `theta://verificer`. A server redirect does that in one step, and is kept
 * everywhere but Android: on iOS the auth session catches the scheme itself.
 *
 * ANDROID GETS A PAGE (2026-12-03). On a Fairphone with /e/OS the redirect
 * was dropped without a word: the member tapped Idura's "Fortsæt til Theta
 * Verifikation", nothing happened, and no `/app-flow/complete` ever arrived.
 * Which Android browsers drop it cannot be told from the user agent (most
 * forks send `Chrome/` like Chrome itself), so every Android browser gets the
 * page. It tries the same jump by itself, and shows a button, because a tap is
 * what any browser lets through: at worst one extra tap, once in a member's
 * life. The button is an `intent://` link, the form Android browsers resolve
 * to an app most reliably; no package is named, so the dev build (its own
 * package, the same `theta` scheme) answers too.
 *
 * The app keeps an Android flow waiting for a late link after the browser
 * closes (mobile/src/settings/mitid.ts), so a link from this page completes it.
 *
 * IT JUMPS BY ITSELF ONCE (2026-12-08). The tab stays on this page after the
 * jump, and Chrome loads it again when it brings the tab back, as it does when
 * the member taps MitID once more. Every load jumped again with the old link,
 * which ended the new attempt in two seconds with `stateMismatch`, on every
 * tap (THETA-MOBILE-12). The tab's sessionStorage remembers the jump, so a
 * load after the first leaves it to the button.
 */
export function followsSchemeRedirect(userAgent: string | null): boolean {
  return !/Android/.test(userAgent ?? "");
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** `search` is the callback's own query, `?code=…&state=app.…` (or `?error=…`), passed on untouched. */
export function handoffPage(search: string, userAgent: string | null, locale: Locale): string {
  const t = translate(m, locale);
  // Every text here is reviewed in Greenlandic (round 4), so the page is in the reader's language.
  // If one goes back on klPending, it shows in Danish: mark that part lang="da".
  const lang = locale;
  const target = `theta://verificer${search}`;
  const tap = followsSchemeRedirect(userAgent) ? target : `intent://verificer${search}#Intent;scheme=theta;end`;
  // JSON in a script: `<` escaped so the query cannot close the element.
  const jump = JSON.stringify(target).replace(/</g, "\\u003c");
  return (
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light">` +
    `<title>${escapeHtml(t.title)}</title></head>` +
    `<body style="font-family:system-ui,sans-serif;max-width:28rem;margin:12vh auto;padding:0 1.25rem;color:#111827;line-height:1.5">` +
    `<h1 style="font-size:1.5rem;margin:0 0 .75rem">${escapeHtml(t.title)}</h1>` +
    `<p style="margin:0 0 1.5rem">${escapeHtml(t.body)}</p>` +
    `<p style="margin:0 0 1.5rem"><a href="${escapeHtml(tap)}" style="display:inline-block;padding:14px 32px;background:#6e31ff;color:#fff;border-radius:12px;font-weight:600;text-decoration:none">${escapeHtml(t.open)}</a></p>` +
    `<p style="margin:0;font-size:.875rem;color:#374151">${escapeHtml(t.stuck)}</p>` +
    // Storage refused (private tab, blocked): it jumps, as before.
    `<script>var j=${jump},k="theta.mitidJump";try{if(sessionStorage.getItem(k)===j)j="";else sessionStorage.setItem(k,j)}catch(e){}if(j)location.href=j</script>` +
    `</body></html>`
  );
}
