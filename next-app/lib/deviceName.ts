/**
 * A NAME FOR THE DEVICE a session was made on (Aktive sessioner, OSO-2225),
 * from its `User-Agent`. The API sends that raw on purpose (`SessionSchema`),
 * so this is a short guess, and what it does not know falls back to the raw
 * string rather than to a wrong name. Order matters: Edge and Chrome on iOS
 * say "Safari" too, and Chrome says "Safari" everywhere.
 */
export function deviceOf(userAgent: string | null): { browser: string | null; system: string | null; app: boolean } {
  const ua = userAgent ?? "";
  if (/Theta-app|theta-mobile/i.test(ua)) return { browser: null, system: null, app: true };
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? "Edge"
    : /Firefox\/|FxiOS\//.test(ua)
      ? "Firefox"
      : /Chrome\/|CriOS\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : null;
  const system = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Mac OS X|Macintosh/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : /Linux/.test(ua)
              ? "Linux"
              : null;
  return { browser, system, app: false };
}
