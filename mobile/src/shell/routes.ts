import { THETA_URL } from "../config";
import { sharedPathFrom } from "../../../next-app/lib/shareMessage";
import { TABS, type TabKey } from "../tabs";

/**
 * THE ROUTE TABLE (theta-internal/plans/superpowers/specs/2026-09-24-native-feed.md §3.3).
 *
 * The app's routes are the web's paths. A web path either has a native screen
 * — then it is also an Expo Router route in app/ — or it opens in a WebView.
 * Push taps, links inside a WebView and deep links all ask this one function,
 * so porting a screen is: add the route file, add its pattern here.
 *
 * What comes back is `/beskeder…` — the Beskeder tab's own stack — or a
 * screen pushed on a tab's stack (`StackTab`), whichever tab the reader is in
 * (app/(tabs)/(feed,grupper,begivenheder,notifikationer,profil)/). A tab's own root page
 * (`/feed`, …) is `rootPageTab`'s.
 *
 * Paths are compared DECODED: a WebView reports `/grupper/h%C3%B8st`, a route
 * param is `høst`. The routes it returns encode the slug again, so two routes
 * for one screen are equal strings.
 */
export function nativeRouteFor(webPath: string): string | null {
  const [beforeHash, hash = ""] = webPath.split("#");
  const [rawPath, query = ""] = beforeHash.split("?");
  const path = decode(rawPath);
  const params = new URLSearchParams(query);
  if (/^\/beskeder\/?$/.test(path)) return "/beskeder";
  if (path === "/beskeder/anmodninger") return path;
  // The web's "Send som besked" at phone width (its own page since OSO-1311):
  // the app's "Send opslag som besked", as the older `/beskeder/ny?del=` below.
  if (path === "/beskeder/send") {
    const shared = params.get("del");
    const among = params.get("blandt");
    const link = ownLink(shared ? `${THETA_URL}${shared}` : null);
    return link ? `/send-link?link=${encodeURIComponent(link)}${among ? `&within=${encodeURIComponent(among)}` : ""}` : null;
  }
  if (path === "/beskeder/ny") {
    // The web's "Send besked" names the recipient `til-id`; its "Opret gruppechat" the group `gruppe`;
    // a post's "Skriv til deltagerne" the post `opslag` (OSO-1047). `link` is the app's own:
    // a post's or group's "Send som besked", its link written in the message; the web's phone
    // width sends the same as `del`, the shared page's path, with `blandt` when only that
    // group's members may read it. Only a link to this site is ever written in a message.
    // That one is "Send opslag som besked", pushed on the stack it is shared from, so back
    // returns to the post (`/send-link`).
    const to = params.get("til-id");
    // Several people picked to start with (OSO-1563: "Opret ny gruppechat i stedet").
    const toMany = params.get("til-ids");
    const group = params.get("gruppe");
    const among = params.get("blandt");
    const post = params.get("opslag");
    const shared = params.get("del");
    const link = ownLink(params.get("link") ?? (shared ? `${THETA_URL}${shared}` : null));
    if (to) return `/beskeder/ny?toUserId=${encodeURIComponent(to)}`;
    if (toMany) return `/beskeder/ny?toUserIds=${encodeURIComponent(toMany)}`;
    if (post) return `/beskeder/ny?post=${encodeURIComponent(post)}`;
    if (link) return `/send-link?link=${encodeURIComponent(link)}${among ? `&within=${encodeURIComponent(among)}` : ""}`;
    return group ? `/beskeder/ny?group=${encodeURIComponent(group)}` : "/beskeder/ny";
  }
  // A group conversation's invite link (OSO-1713): its own join page, on Beskeder's stack.
  const chatInvite = path.match(/^\/invitationer\/samtale\/([^/]+)\/?$/);
  if (chatInvite) return `/beskeder/invitation?token=${encodeURIComponent(chatInvite[1])}`;
  const thread = path.match(/^\/beskeder\/(\d+)$/);
  if (thread) return `/beskeder/${thread[1]}`;

  // A post's `#kommentar-N` survives as `?kommentar=N` — or `9,7,4`, a grouped
  // notification's: the screen tints them and scrolls to the first. `?fokus=1`
  // (the app's own, from a card's "Kommentér"/"Svar") opens it with the keyboard up,
  // `?fokus=rediger` (a card's comment menu, OSO-1134) with that comment being edited.
  const comment = hash.match(/^kommentar-(\d+(?:,\d+)*)$/)?.[1];
  const fokus = params.get("fokus");
  const postQuery = [comment && `kommentar=${comment}`, (fokus === "1" || fokus === "rediger") && `fokus=${fokus}`].filter(Boolean).join("&");
  const withComment = (route: string) => (postQuery ? `${route}?${postQuery}` : route);
  const post = path.match(/^(?:\/grupper\/([^/]+))?\/opslag\/(\d+)\/?$/);
  if (post && (!post[1] || isGroupSlug(post[1]))) {
    return withComment(post[1] ? `/grupper/${encodeURIComponent(post[1])}/opslag/${post[2]}` : `/opslag/${post[2]}`);
  }
  // An event's post (the permalink the server mints for it): the post's own
  // screen, which reads an event post by its id as it reads a group's.
  const eventPost = path.match(/^\/begivenheder\/\d+\/opslag\/(\d+)\/?$/);
  if (eventPost) return withComment(`/opslag/${eventPost[1]}`);
  // NYHEDER FRA THETA (OSO-2326): the index is a screen of its own; an article
  // (`/om/nyheder/N`) and the changelog (`/om/nyheder/changelog`) stay web.
  // An old changelog link's day (`#2026-05-04`) is the web's to forward there.
  if (/^\/om\/nyheder\/?$/.test(path)) return /^\d{4}-\d{2}-\d{2}$/.test(hash) ? null : "/om/nyheder";
  // The rest keep their query: a screen may read it (`/grupper?location=`,
  // `/profil/5?rediger=1`, `/grupper/x/admin/medlemmer?search=`).
  const withQuery = (route: string) => (query ? `${route}?${query}` : route);
  const group = path.match(GROUP_PAGE);
  if (group && isGroupSlug(group[1])) return withQuery(`/grupper/${encodeURIComponent(group[1])}${group[2] ?? ""}`);
  // Why a post or comment of yours was removed (OSO-666): where "Dit opslag er skjult …" leads.
  const decision = path.match(/^\/afgoerelser\/(\d+)\/?$/);
  if (decision) return `/afgoerelser/${decision[1]}`;
  const discussion = path.match(/^\/begivenheder\/(\d+)\/diskussion\/?$/);
  if (discussion) return `/begivenheder/${discussion[1]}/diskussion`;
  // The events list is the Begivenheder tab's own root (`rootPageTab`).
  // Opret begivenhed is native (OSO-1268), at its page and at the old
  // `/begivenheder?opret=1` the bot's proposal links still use, both with
  // their `?gruppe=` and draft fields.
  if (/^\/begivenheder\/opret\/?$/.test(path)) return withQuery("/begivenheder/opret");
  if (/^\/begivenheder\/?$/.test(path) && params.get("opret") === "1") {
    params.delete("opret");
    const rest = params.toString();
    return `/begivenheder/opret${rest ? `?${rest}` : ""}`;
  }
  const event = path.match(/^\/begivenheder\/(\d+)\/?$/);
  // The web's in-place edit of one part (`?rediger=info|details|groups`) is a screen of its own here.
  const part = params.get("rediger");
  if (event && (part === "info" || part === "details" || part === "groups")) return `/begivenheder/${event[1]}/rediger?del=${part}`;
  if (event) return withQuery(`/begivenheder/${event[1]}`);
  // The directory. Its route cannot be `/grupper`: that is the Grupper tab's
  // own root (app/(tabs)/(grupper)/grupper.tsx), and a `/grupper/…` name
  // would shadow a group with that slug.
  if (/^\/grupper\/?$/.test(path)) return withQuery("/udforsk");
  const profile = path.match(/^\/profil\/(\d+)\/?$/);
  if (profile) return withQuery(`/profil/${profile[1]}`);
  // Ofte stillede spørgsmål, from the bulb's drawer (OSO-1989); the rest of /om stays web, but for Nyheder (above).
  // `/om/greatest-feedback` was its address until 2026-12-18; an old link still lands here.
  if (/^\/om\/(faq|greatest-feedback)\/?$/.test(path)) return "/om/faq";
  // The newcomer's welcome screen (OSO-974).
  if (/^\/velkommen\/?$/.test(path)) return "/velkommen";
  // Gemte opslag: the posts you saved, from your own profile.
  if (/^\/gemte\/?$/.test(path)) return "/gemte";
  // "Inviter til Theta" (/inviter, /inviter/nyt-link) is the web's alone since
  // 2026-12-08: Native opens the web page for it.
  // The web's phone pages for what Native has screens of its own (OSO-1532):
  // Om samtalen and Anmeld.
  const about = path.match(/^\/beskeder\/om\/(\d+)\/?$/);
  if (about) return `/beskeder/om/${about[1]}`;
  if (/^\/anmeld\/?$/.test(path)) {
    const number = (key: string) => (/^\d+$/.test(params.get(key) ?? "") ? params.get(key) : null);
    const [postId, commentId, groupId, conversation, user] = ["opslag", "kommentar", "gruppe", "samtale", "person"].map(number);
    if (conversation) return `/rapporter?kind=user&conversation=${conversation}${user ? `&user=${user}` : ""}${params.get("bloker") === "1" ? "&block=1" : ""}`;
    const subject = postId ? `kind=post&id=${postId}` : commentId ? `kind=comment&id=${commentId}` : null;
    if (subject) return `/rapporter?${subject}${groupId ? `&group=${groupId}` : ""}`;
    // A group named alone is the group itself, to Theta's team (OSO-1527).
    if (groupId) return `/rapporter?kind=group&id=${groupId}`;
  }
  // Totrinsbekræftelse and Aktive sessioner (OSO-2226): native screens beside Konto's, as Skift adgangskode.
  const security = path.match(/^\/indstillinger\/konto\/(totrinsbekraeftelse|sessioner)\/?$/);
  if (security) return `/indstillinger/${security[1]}`;
  // Its setup, the web's own page (an admin page's "Slå totrinsbekræftelse til"): the native steps.
  if (/^\/indstillinger\/totrinsbekraeftelse\/opsaet\/?$/.test(path)) return "/indstillinger/totrinsbekraeftelse/opsaet";
  const settings = path.match(/^\/indstillinger(\/(konto|notifikationer|privatliv|udseende|verificering))?\/?$/);
  if (settings) return withQuery(`/indstillinger${settings[1] ?? ""}`);
  // Search (OSO-973); a `?q=` is the term, as on the web.
  if (/^\/soeg\/?$/.test(path)) return withQuery("/soeg");
  // "Opret gruppe" (OSO-1034). A sub-group's (`?parent_group_id=`) stays web:
  // nothing in the app links there — the native admin has its own
  // "Opret undergruppe" (src/admin/settings/SubGroupsScreens.tsx).
  if (/^\/grupper\/opret\/?$/.test(path) && !params.has("parent_group_id")) return "/grupper/opret";
  // Everything else — the composer routes (/skriv, /opslag/{id}/rediger) the
  // native composer replaced — stays web.
  return null;
}

/**
 * `url` if it is one of this site's posts or groups — the web's `sharedPathFrom`
 * rule, whole — else null: nothing from outside is ever written in a message.
 */
export function ownLink(url: string | null | undefined): string | null {
  if (!url?.startsWith(THETA_URL)) return null;
  const path = sharedPathFrom(url.slice(THETA_URL.length));
  return path && `${THETA_URL}${path}`;
}

/**
 * A group's own pages that are native (spec 2026-09-25 §4.1): the group, its
 * tabs (Chat too: the opt-in notice's `/grupper/{id}/chat`), a document, and the admin area: `admin` its overview, the rest its
 * pages (Statistik, Massepost and Bot are the web's, drawn in a native
 * screen: AdminWebPage).
 * Groups: 1 the slug, 2 the rest.
 */
const GROUP_PAGE =
  /^\/grupper\/([^/]+)(\/(?:om|chat|begivenheder|medlemmer|medier|dokumenter(?:\/\d+)?|undergrupper|emojis|admin(?:\/(?:anmodninger|moderering|spam|medlemmer|invitationer|indstillinger|faner|gruppechat|undergrupper|statistik|massepost|bot))?))?\/?$/;

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** `/grupper/mine` and `/grupper/opret` are pages of their own, not groups. */
function isGroupSlug(slug: string): boolean {
  return slug !== "mine" && slug !== "opret";
}

/** A group's page in a stack: the routes that draw GroupScreen, whose tabs then switch in place. */
const GROUP_SCREEN = /^grupper\/\[slug\](?:\/(?:index|om|chat|begivenheder|medier|medlemmer|emojis|undergrupper|dokumenter\/index))?$/;

/**
 * Whether the screen right under the one keyed `key` is `group`'s page (by
 * its slug or id), so a tap on the post screen's group tab steps back to it
 * as it was left, as the web's `groupTabStepsBack` (OSO-1552); otherwise the
 * tab opens the group as a new page. Under this screen, not under the
 * stack's top: a screen may be pushed over this one.
 */
export function groupPageBelow(
  routes: readonly { key: string; name: string; params?: object }[],
  key: string,
  group: { slug: string; id: number },
): boolean {
  const at = routes.findIndex((r) => r.key === key);
  const below = at > 0 ? routes[at - 1] : undefined;
  if (!below || !GROUP_SCREEN.test(below.name)) return false;
  const slug = (below.params as { slug?: string } | undefined)?.slug;
  return slug === group.slug || slug === String(group.id);
}

/** The tabs that are a stack of native and web screens over a native root. */
export type StackTab = Exclude<TabKey, "beskeder">;

/** A tab's route or group name — `(feed)`, `feed` — as its key; undefined for Beskeder and the rest. */
export function stackTabOf(name: string | undefined): StackTab | undefined {
  const key = name?.replace(/[()]/g, "");
  return key === "feed" || key === "grupper" || key === "begivenheder" || key === "notifikationer" || key === "profil" ? key : undefined;
}

/**
 * The stack a screen is on (StackTabContext): a tab's, or Beskeder's for a
 * screen opened from a conversation (OSO-1163).
 */
export type ScreenStack = StackTab | "beskeder";

/**
 * The Expo Router href of a screen on one stack: `/opslag/5` on Notifikationer.
 * On Beskeder's, a screen it has no route file for goes on the tab it belongs to.
 */
export function stackHref(tab: ScreenStack, route: string): string {
  if (tab === "beskeder") return beskederStackRoute(route) ?? stackHref(webTabFor(route), route);
  return `/(tabs)/(${tab})${route}`;
}

/** The pushed WebView screen for any web path (app/(tabs)/(…)/web.tsx). */
export function webScreenRoute(path: string): string {
  return `/web?path=${encodeURIComponent(path)}`;
}

/** Which tab an un-ported path belongs on when the reader is in none (Beskeder, a cold link). */
export function webTabFor(path: string): StackTab {
  if (path.startsWith("/notifikationer")) return "notifikationer";
  if (path.startsWith("/begivenheder")) return "begivenheder";
  if (path.startsWith("/grupper")) return "grupper";
  // The site administration and Gemte opslag open from your own profile (OSO-961).
  if (path.startsWith("/profil") || path.startsWith("/indstillinger") || path.startsWith("/admin") || path.startsWith("/gemte")) return "profil";
  return "feed";
}

/**
 * The stack tab whose root page `path` is (`/feed`, `/grupper/mine`,
 * `/notifikationer`, and `ownProfile` — the Profil tab's root): that opens as
 * the tab itself, popped to its root, never as a second copy of the screen.
 */
export function rootPageTab(path: string, ownProfile?: string): StackTab | undefined {
  const p = decode(path.split(/[?#]/)[0]).replace(/(.)\/$/, "$1");
  if (ownProfile && p === ownProfile) return "profil";
  // "Opret begivenhed" (`?opret=1`) is its own screen, not the Begivenheder tab.
  if (p === "/begivenheder" && /[?&]opret=1(?:[&#]|$)/.test(path)) return undefined;
  if (p === FEED_NEWS) return "feed";
  return stackTabOf(TABS.find((t) => t.path === p)?.key);
}

/**
 * A screen opened FROM a conversation that goes on Beskeder's own stack, over
 * the conversation, so back is the conversation (Shell `open`): someone's
 * profile, a post (OSO-1150: back from a poll a chat linked to landed on
 * the Grupper list), a group with everything under it (its tabs, documents,
 * admin) and an event with its Diskussion, Redigér, Anmodninger and
 * Anmod (OSO-1163: a message's cards, and back from what they lead to), the
 * map pin a form there picks, and "Send link til opslag" from a post's Del. `route` is a native route; null for the rest, which open on the
 * tab they belong to. app/(tabs)/beskeder/ has a route file for each
 * (scripts/check-routes.cjs keeps them in step).
 */
export function beskederStackRoute(route: string): string | null {
  return BESKEDER_STACK.test(route) ? `/beskeder${route}` : null;
}
const BESKEDER_STACK =
  /^\/(?:profil\/\d+|opslag\/\d+|grupper\/(?!(?:mine|opret)(?:[/?]|$))[^/?]+(?:\/[^?]+)?|begivenheder\/\d+(?:\/(?:diskussion|rediger|anmodninger|anmod|afvis))?|kort\/naal|send-link)(?:\?|$)/;

/** Where a web path opens — the one decision `open()` (Shell.tsx) and a cold link (`hrefFor`) share. */
type Target =
  | { kind: "root"; tab: StackTab } // a tab's own root page: the tab itself
  | { kind: "beskeder"; href: string } // the Beskeder tab's stack
  | { kind: "push"; tab: StackTab; route: string } // a fresh screen on a stack
  | { kind: "modal"; href: string }; // a page over every tab (Anmeld, as the composer)

/**
 * `tab` is where a pushed screen goes (default: the tab the path belongs to);
 * `webOnly` keeps a path with a native screen on the web.
 */
export function targetFor(path: string, o: { ownProfile?: string; tab?: StackTab; webOnly?: boolean } = {}): Target {
  const root = rootPageTab(path, o.ownProfile);
  if (root) return { kind: "root", tab: root };
  const native = o.webOnly ? null : nativeRouteFor(path);
  if (native?.startsWith("/beskeder")) return { kind: "beskeder", href: native };
  if (native?.startsWith("/rapporter")) return { kind: "modal", href: native };
  return { kind: "push", tab: o.tab ?? webTabFor(path), route: native ?? webScreenRoute(path) };
}

/**
 * A tab's root screen, carrying the query of the root page it was opened as:
 * `/profil/12?mitid=verified` → the Profil root with `mitid=verified`, which
 * the screen reads (and clears) as route params.
 */
export function rootHref(tab: StackTab, path?: string): string {
  const [page = "", query] = path?.split("#")[0].split("?") ?? [];
  const news = tab === "feed" && decode(page).replace(/(.)\/$/, "$1") === FEED_NEWS ? "tab=nyheder" : undefined;
  const params = [query, news].filter(Boolean).join("&");
  return stackHref(tab, `/${tab}`) + (params ? `?${params}` : "");
}

/**
 * THE WEB'S NYHEDER PAGE (OSO-1119, the news experiment): the feed's root with
 * `?tab=nyheder`, which FeedScreen opens on its Nyheder tab when the reader
 * has the experiment on, else on Grupper. There is no screen of its own: the
 * app's tabs are in the feed's header.
 */
const FEED_NEWS = "/feed/nyheder";

/**
 * A web path as an href, where there is no shell to ask which tab is in front
 * or who is signed in: a cold deep link. (A link to your own profile lands as a
 * pushed profile on the Profil tab — your own, with everything the root has.)
 */
export function hrefFor(webPath: string): string {
  const t = targetFor(webPath);
  if (t.kind === "root") return rootHref(t.tab, webPath);
  if (t.kind === "beskeder" || t.kind === "modal") return t.href;
  return stackHref(t.tab, t.route);
}

/**
 * `nativeRouteFor(p) || rootPageTab(p)` as ONE regex over an (encoded)
 * pathname, for the page's own link handler (bridge.ts) — the page cannot call
 * this module. scripts/check-routes.cjs keeps the two in step.
 */
const GROUP_TABS = String.raw`om|begivenheder|medlemmer|medier|dokumenter(\/\d+)?|undergrupper|emojis|opslag\/\d+`;
const ADMIN = String.raw`admin(\/(anmodninger|moderering|spam|medlemmer|invitationer|indstillinger|faner|gruppechat|undergrupper|statistik|massepost|bot))?`;
const TAKE_OVER = String.raw`^\/(beskeder(\/(\d+|ny|anmodninger))?|feed(\/nyheder)?|notifikationer|indstillinger(\/(konto|notifikationer|privatliv|udseende|verificering|konto\/totrinsbekraeftelse|konto\/sessioner|totrinsbekraeftelse\/opsaet))?|grupper|grupper\/mine|grupper\/opret|grupper\/(?!(mine|opret)(\/|$))[^/]+(\/(${GROUP_TABS}|${ADMIN}))?|opslag\/\d+|begivenheder(\/opret|\/\d+(\/diskussion|\/opslag\/\d+)?)?|profil(\/\d+)?|afgoerelser\/\d+|soeg|velkommen|gemte|om\/faq|om\/greatest-feedback|om\/nyheder|anmeld|beskeder\/om\/\d+|invitationer\/samtale\/[^/]+|indstillinger\/notifikationer\/[^/]+)\/?$`;

export function takeOverPattern(ownProfile?: string): RegExp {
  // And a page's MitID button: the app runs MitID itself (src/settings/mitid.ts).
  const own = ownProfile ? `|^${ownProfile}\/?$` : "";
  return new RegExp(`${TAKE_OVER}${own}|^\\/verificer\\/?$`);
}

/**
 * Two native routes that are the same screen: whatever their `?kommentar=`, and
 * a post by either address — the web redirects `/opslag/5` to its group's. The
 * directory filtered to another `?location=` is another screen: a map
 * marker's link in the web map (`/grupper?kort=1`) opens the native list there.
 */
export function sameScreen(a: string, b: string | null): boolean {
  const screenOf = (route: string) => {
    const [path, query = ""] = route.split("?");
    // Udforsk grupper is another screen for another place, search or open
    // group (`?place=`, older links' `?location=`); the view, order and the
    // map's position are the same screen (`?kort=1`, `?view=`, `?sort=`, `?at=`).
    let what = "";
    if (path === "/udforsk") {
      const p = new URLSearchParams(query);
      const kept = new URLSearchParams();
      const place = p.get("place") ?? p.get("location");
      if (place) kept.set("place", place);
      if (p.get("q")) kept.set("q", p.get("q")!);
      if (p.get("group")) kept.set("group", p.get("group")!);
      what = kept.toString() ? `?${kept.toString()}` : "";
    }
    return path.replace(/^\/grupper\/[^/]+(?=\/opslag\/)/, "") + what;
  };
  return b !== null && screenOf(a) === screenOf(b);
}

/**
 * The origin whose links the OS hands to the app (OSO-1010): app.json's
 * `associatedDomains` and Android `intentFilters`, served the other half by
 * next-app's `/.well-known/` files — a link in an email opened on the phone.
 */
const APP_LINK = /^https:\/\/app\.theta\.dk(?::443)?(?=[/?#]|$)(.*)$/i;

/**
 * A `theta://…` or app link as the web path it names; null for any other URL
 * (the dev client's own). The development build's own scheme, `theta-dev`
 * (app.config.js), reads the same: `theta://` is the App Store app's too, so
 * a link meant for "Theta dev", a login link for stage, needs one only it
 * answers. Its `expo-development-client` links stay the dev client's.
 */
export function webPathOfLink(url: string): string | null {
  const m = url.match(/^theta(?:-dev)?:\/\/(?!\/?expo-development-client(?:[/?#]|$))\/?(.*)$/i);
  if (m) return "/" + m[1];
  const rest = url.match(APP_LINK)?.[1];
  if (rest === undefined) return null;
  return rest.startsWith("/") ? rest : "/" + rest;
}

/**
 * Where MitID's auth session comes back to (src/settings/mitid.ts, OSO-846).
 * It is the flow's answer, never a place: `app/+native-intent.tsx` keeps it
 * out of the router and hands it to `mitidReturnLink`.
 */
export const MITID_RETURN = "theta://verificer";
export const isMitidReturn = (url: string) => /^theta:\/\/\/?verificer(?:[/?#]|$)/i.test(url);

/**
 * Every return link goes to the flow (`take`, set by the shell) — the auth
 * session's own, one Android delivers after its session gave up, one that
 * cold-started the app (`pending` until the shell is up). The flow decides
 * whether it is its answer.
 */
export const mitidLink: { take: ((url: string) => void) | null; pending: string | null; live: boolean } = {
  take: null,
  pending: null,
  live: false,
};

/**
 * MITID APP SWITCH: the universal link the MitID app reopens Theta with after
 * approval, with no parameters (backend/src/modules/auth/mitid-app-flow.ts
 * `MITID_RESUME_PATH`). The auth session is still open on top and finishes by
 * itself; while a flow is `live` the link is only a wake-up and goes nowhere.
 * Outside a flow it is an ordinary link to the screen.
 */
export const MITID_RESUME_PATH = "/indstillinger/verificering";
export function isMitidResume(url: string): boolean {
  const path = webPathOfLink(url);
  return mitidLink.live && path !== null && path.split(/[?#]/)[0]!.replace(/\/$/, "") === MITID_RESUME_PATH;
}
export function mitidReturnLink(url: string): void {
  if (mitidLink.take) mitidLink.take(url);
  else mitidLink.pending = url;
}

/**
 * AN OLD LOGIN MAIL'S LINK: `https://app.theta.dk/adgang/<token>`, or
 * `theta://adgang/<token>`. The login mail carried one until 2026-12-01 and
 * the app redeemed it (OSO-1056); the mail is code-only now and nothing
 * redeems them. A build from before still claims the path (Android's intent
 * filter), so app/+native-intent.tsx still catches it rather than open it in a
 * WebView: signed out, the login screen says the link is gone (AuthProvider);
 * signed in, the app just opens.
 */
export function isOldLoginLink(url: string): boolean {
  return /^\/adgang\/[^/?#]+/.test(webPathOfLink(url) ?? "");
}

/**
 * Who hears of one: the auth provider, once the stored session has been
 * checked. Before that — a cold start — it waits in `pending`, as MitID's
 * return does.
 */
const oldLoginLink: { take: (() => void) | null; pending: boolean } = { take: null, pending: false };
export function oldLoginLinkArrived(): void {
  if (oldLoginLink.take) oldLoginLink.take();
  else oldLoginLink.pending = true;
}
/** Hear of every old login link from now on, the one waiting first; returns the release. */
export function takeOldLoginLinks(take: () => void): () => void {
  oldLoginLink.take = take;
  if (oldLoginLink.pending) {
    oldLoginLink.pending = false;
    take();
  }
  return () => {
    if (oldLoginLink.take === take) oldLoginLink.take = null;
  };
}

/**
 * A path that STARTS the web's MitID flow (its MitidButton's `/verificer?return=…`),
 * which the app runs itself — never the flow's callback, and never the app's
 * own fallback to the web (`web=1`, when the backend has no app flow).
 */
export function webMitidStart(path: string) {
  const match = /^\/verificer\/?(?:\?([^#]*))?(?:#.*)?$/.exec(path);
  if (!match) return null;
  const params = new URLSearchParams(match[1]);
  if (["code", "state", "error", "web"].some((key) => params.has(key))) return null;
  const purposes = params.getAll("formaal");
  const names = params.getAll("navn");
  if (purposes.length > 1 || names.length > 1 || (purposes.length && names.length)) return "invalid";
  switch (purposes[0]) {
    case undefined: return { purpose: "verify", withName: names[0] === "ja" } as const;
    case "navn": return { purpose: "name", withName: false } as const;
    case "organisation":
      // Only this page consumes the business claim. Never forward an arbitrary return URL.
      return { purpose: "business", url: `${THETA_URL}/verificer?formaal=organisation&return=%2Findstillinger%2Forganisationer` } as const;
    default: return "invalid";
  }
}

export const isWebMitidStart = (path: string) => webMitidStart(path) !== null;

/**
 * Where a link that arrives while the app runs goes: the shell (Shell.tsx)
 * sets this, so the link opens like any other — pushed on the tab in front.
 */
export const incomingLink: { open: ((path: string) => void) | null } = { open: null };

/**
 * A link that came while no shell was up to open it (OSO-1011): the app was
 * starting, or signed out. The shell opens it once it is mounted; until then
 * the login screen shows it — an invitation offers someone new the browser's
 * signup (OSO-1055).
 */
export const heldLink: { path: string | null } = { path: null };
const heldListeners = new Set<() => void>();
export function holdLink(path: string | null): void {
  heldLink.path = path;
  heldListeners.forEach((l) => l());
}
export function onHeldLink(listener: () => void): () => void {
  heldListeners.add(listener);
  return () => heldListeners.delete(listener);
}

/**
 * An invitation's page (`/invitationer/…`): where someone new signs up, in the browser.
 * A group conversation's (`/invitationer/samtale/…`, OSO-1713) is one too while signed out;
 * signed in, the app has its own join page for it (`nativeRouteFor`).
 */
export const isInvitation = (path: string) => /^\/invitationer\/[^/?#]/.test(path);

/**
 * An event's open signup (`/begivenheder/{id}/tilmeld`, OSO-785): for someone
 * with no account yet, so signed out it opens in the browser (OSO-1249).
 * Signed in it opens like any page, and the page signs the member up.
 */
export const isEventSignup = (path: string) => /^\/begivenheder\/\d+\/tilmeld\/?(?:[?#]|$)/.test(path);

/**
 * A link to a page that may be public (OSO-1257): a group (or one of its
 * tabs), a document, a post or an event, read off its native route
 * (`nativeRouteFor`), so reserved slugs and the rest are its rules. Signed
 * out, the login screen names it and offers it in the browser, where a public
 * one can be read without an account. Null for the rest (a conversation,
 * settings, an admin page: nothing to read there signed out).
 */
export function publicLinkKind(path: string): "group" | "document" | "post" | "event" | null {
  const route = nativeRouteFor(path)?.split("?")[0];
  if (!route) return null;
  if (/^(?:\/grupper\/[^/]+)?\/opslag\/\d+$/.test(route)) return "post";
  if (/^\/begivenheder\/\d+(?:\/diskussion)?$/.test(route)) return "event";
  if (/^\/grupper\/[^/]+\/dokumenter\/\d+$/.test(route)) return "document";
  // A group and its tabs (Om, Medlemmer, Emojis, …); not its admin, nor Opret gruppe.
  if (/^\/grupper\/(?!opret$)[^/]+(?:\/(?!admin$)[^/]+)?$/.test(route)) return "group";
  return null;
}
