/**
 * The route table (src/shell/routes.ts) against the cases that have bitten:
 * reserved slugs, composer routes, Danish slugs, root pages, theta:// links —
 * and the page's link handler (bridge.ts), run in a stand-in page.
 * No test runner in mobile/, so plain asserts; run from mobile/:
 *
 *   node scripts/check-routes.cjs
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const ts = require(path.resolve("node_modules/typescript"));
// The repo's layout, so routes.ts finds next-app/lib (the web's share rules) where it does in the app.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-routes-"));
const out = path.join(root, "mobile", "src");
fs.mkdirSync(path.join(out, "shell"), { recursive: true });
fs.mkdirSync(path.join(root, "next-app", "lib"), { recursive: true });
const transpile = (from, to) =>
  fs.writeFileSync(to, ts.transpileModule(fs.readFileSync(from, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText);
for (const f of ["src/tabs.ts", "src/bridge.ts", "src/shell/routes.ts"]) transpile(f, path.join(out, f.replace(/^src\//, "").replace(/\.ts$/, ".js")));
transpile("../next-app/lib/shareMessage.ts", path.join(root, "next-app", "lib", "shareMessage.js"));
// bridge.ts reads the app's version and origin and routes.ts the site's address from config.ts, which needs React Native: a stand-in.
fs.writeFileSync(path.join(out, "config.js"), 'exports.APP_VERSION = {}; exports.THETA_URL = "https://theta.test"; exports.THETA_ORIGIN = "https://theta.test";');
const r = require(path.join(out, "shell/routes.js"));
const eq = (a, b) => assert.deepStrictEqual(a, b);

// The table (§3.3).
eq(r.nativeRouteFor("/grupper/haven"), "/grupper/haven");
eq(r.nativeRouteFor("/grupper/haven/om"), "/grupper/haven/om");
eq(r.nativeRouteFor("/grupper/haven/opslag/9#kommentar-4"), "/grupper/haven/opslag/9?kommentar=4");
eq(r.nativeRouteFor("/opslag/9"), "/opslag/9");
eq(r.nativeRouteFor("/grupper/haven/opslag/9#kommentar-9,7,4"), "/grupper/haven/opslag/9?kommentar=9,7,4");
eq(r.nativeRouteFor("/grupper/haven/opslag/9?fokus=1#kommentar-4"), "/grupper/haven/opslag/9?kommentar=4&fokus=1");
eq(r.nativeRouteFor("/opslag/9?fokus=1"), "/opslag/9?fokus=1");
eq(r.nativeRouteFor("/grupper/haven/opslag/9?fokus=rediger#kommentar-4"), "/grupper/haven/opslag/9?kommentar=4&fokus=rediger");
eq(r.nativeRouteFor("/opslag/9?fokus=nej"), "/opslag/9");
eq(r.nativeRouteFor("/begivenheder/4/diskussion"), "/begivenheder/4/diskussion");
eq(r.nativeRouteFor("/afgoerelser/12"), "/afgoerelser/12");
eq(r.nativeRouteFor("/begivenheder/4/opslag/9"), "/opslag/9");
eq(r.nativeRouteFor("/begivenheder/4/opslag/9#kommentar-5"), "/opslag/9?kommentar=5");
eq(r.nativeRouteFor("/begivenheder/4/opslag/x"), null);
eq(r.nativeRouteFor("/afgoerelser/x"), null);
eq(r.nativeRouteFor("/beskeder/anmodninger"), "/beskeder/anmodninger");
eq(r.nativeRouteFor("/beskeder/ny?til-id=7"), "/beskeder/ny?toUserId=7");
eq(r.nativeRouteFor("/beskeder/ny?til-ids=7,9"), "/beskeder/ny?toUserIds=7%2C9");
eq(r.nativeRouteFor("/beskeder/ny?opslag=5"), "/beskeder/ny?post=5");
// The web's phone-width "Send som besked": the shared page's path, its group only narrowing the web's picker.
eq(r.nativeRouteFor("/beskeder/ny?del=%2Fopslag%2F5&blandt=fugle"), `/send-link?link=${encodeURIComponent("https://theta.test/opslag/5")}&within=fugle`);
// Pushed where it is shared from: on a tab's stack, or over a conversation on Beskeder's.
eq(r.stackHref("feed", "/send-link?link=x"), "/(tabs)/(feed)/send-link?link=x");
eq(r.beskederStackRoute("/send-link?link=x"), "/beskeder/send-link?link=x");
// A link from outside is never written in a message under the reader's name.
eq(r.nativeRouteFor("/beskeder/ny?link=https%3A%2F%2Fevil.example%2Fx"), "/beskeder/ny");
// Nor anything after one of ours.
eq(r.nativeRouteFor(`/beskeder/ny?link=${encodeURIComponent("https://theta.test/x Klik her: https://evil.example")}`), "/beskeder/ny");
eq(r.ownLink("https://theta.test/grupper/fugle"), "https://theta.test/grupper/fugle");
for (const web of ["/grupper/mine", "/grupper/opret?parent_group_id=4&parent_name=Haven", "/grupper/opret/x", "/grupper/haven/skriv", "/grupper/haven/opslag/9/rediger", "/grupper/haven/admin/x", "/grupper/haven/dokumenter/x", "/indstillinger/eksperimentelt", "/profil/x"]) eq(r.nativeRouteFor(web), null);

// The rest of the app (spec 2026-09-25 §4.1): queries kept, hashes not.
eq(r.nativeRouteFor("/grupper/haven/medlemmer"), "/grupper/haven/medlemmer");
eq(r.nativeRouteFor("/grupper/haven/medier/"), "/grupper/haven/medier");
// The group's chat tab (group chat opt-in): the opt-in notice's `/grupper/{id}/chat` opens the group on it.
eq(r.nativeRouteFor("/grupper/7/chat"), "/grupper/7/chat");
eq(r.nativeRouteFor("/grupper/haven/chat/"), "/grupper/haven/chat");
eq(r.nativeRouteFor("/grupper/haven/chat/x"), null);
eq(r.nativeRouteFor("/grupper/haven/dokumenter/12"), "/grupper/haven/dokumenter/12");
eq(r.nativeRouteFor("/grupper/haven/admin"), "/grupper/haven/admin");
eq(r.nativeRouteFor("/grupper/haven/admin/medlemmer?search=Anna"), "/grupper/haven/admin/medlemmer?search=Anna");
eq(r.nativeRouteFor("/grupper/høst/emojis"), "/grupper/h%C3%B8st/emojis");
// Om's "N undergrupper" (OSO-1270), with the slug encoded as GroupAbout sends it.
eq(r.nativeRouteFor("/grupper/h%C3%B8st/undergrupper"), "/grupper/h%C3%B8st/undergrupper");
eq(r.nativeRouteFor("/grupper?location=kommune%3A0101"), "/udforsk?location=kommune%3A0101");
// The events list is the Begivenheder tab's root, not a pushed screen.
eq(r.nativeRouteFor("/begivenheder"), null);
eq(r.nativeRouteFor("/begivenheder/4"), "/begivenheder/4");
// A request's notification (OSO-1269): the event screen, which pushes its native Anmodninger over itself.
eq(r.nativeRouteFor("/begivenheder/4?fane=anmodninger"), "/begivenheder/4?fane=anmodninger");
eq(r.targetFor("/begivenheder/4?fane=anmodninger", { tab: "notifikationer" }), { kind: "push", tab: "notifikationer", route: "/begivenheder/4?fane=anmodninger" });
eq(r.nativeRouteFor("/profil/5?rediger=1"), "/profil/5?rediger=1");
eq(r.nativeRouteFor("/indstillinger"), "/indstillinger");
eq(r.nativeRouteFor("/indstillinger/notifikationer#grupper"), "/indstillinger/notifikationer");
// Totrinsbekræftelse and Aktive sessioner (OSO-2226): the web's pages under Konto, the app's beside it.
eq(r.nativeRouteFor("/indstillinger/konto/totrinsbekraeftelse"), "/indstillinger/totrinsbekraeftelse");
eq(r.nativeRouteFor("/indstillinger/konto/sessioner/"), "/indstillinger/sessioner");
eq(r.nativeRouteFor("/indstillinger/konto/x"), null);
eq(r.nativeRouteFor("/indstillinger/totrinsbekraeftelse/opsaet"), "/indstillinger/totrinsbekraeftelse/opsaet");
eq(r.nativeRouteFor("/indstillinger/totrinsbekraeftelse"), null);
eq(r.nativeRouteFor("/soeg?q=nabo"), "/soeg?q=nabo"); // search is native (OSO-973)
eq(r.nativeRouteFor("/soeg?q=sokker&gruppe=42"), "/soeg?q=sokker&gruppe=42"); // "Søg i {gruppe}" (OSO-1282)
// Gemte opslag: native, pushed on Profil (your own profile's row) when no tab is asked for.
eq([r.nativeRouteFor("/gemte"), r.nativeRouteFor("/gemte/"), r.nativeRouteFor("/gemte/x")], ["/gemte", "/gemte", null]);
eq(r.webTabFor("/gemte"), "profil");
eq(r.targetFor("/gemte", { tab: "profil" }), { kind: "push", tab: "profil", route: "/gemte" });

// Danish slugs: what the WebView reports (encoded) and what the placeholder
// builds from the decoded param give the same route.
const reported = "/grupper/h%C3%B8st-og-%C3%A6bler";
const fromParam = `/grupper/${encodeURIComponent("høst-og-æbler")}`;
eq(r.nativeRouteFor(reported), r.nativeRouteFor(fromParam));
eq(r.nativeRouteFor("/grupper/høst-og-æbler/opslag/3"), r.nativeRouteFor("/grupper/h%C3%B8st-og-%C3%A6bler/opslag/3"));
eq(r.nativeRouteFor("/grupper/%E0%A4"), "/grupper/%25E0%25A4"); // undecodable: kept, never throws

// Root pages open as their tab.
eq(r.rootPageTab("/notifikationer"), "notifikationer");
eq(r.rootPageTab("/grupper/mine"), "grupper");
eq(r.rootPageTab("/indstillinger"), undefined); // a pushed screen since 2026-09-25
eq(r.rootPageTab("/profil/12", "/profil/12"), "profil");
eq(r.rootPageTab("/profil/13", "/profil/12"), undefined);
eq(r.rootPageTab("/feed"), "feed");
eq(r.rootPageTab("/feed/nyheder"), "feed");
eq(r.rootPageTab("/begivenheder"), "begivenheder");
eq(r.rootPageTab("/begivenheder?opret=1"), undefined); // Opret begivenhed, its own screen (OSO-1268)
eq(r.rootPageTab("/begivenheder?gruppe=4&opret=1"), undefined);
// Only `opret=1`, as `nativeRouteFor` reads it: anything else is the tab, not a screen nobody routes.
eq([r.rootPageTab("/begivenheder?opret=0"), r.rootPageTab("/begivenheder?opret=10")], ["begivenheder", "begivenheder"]);
eq(r.targetFor("/begivenheder?opret=0"), { kind: "root", tab: "begivenheder" });
eq(r.rootPageTab("/admin"), undefined); // a pushed web page on Profil since OSO-961
eq(r.webTabFor("/admin/feedback"), "profil");
eq(r.targetFor("/begivenheder?opret=1&gruppe=4", { tab: "grupper" }), { kind: "push", tab: "grupper", route: "/begivenheder/opret?gruppe=4" });
eq(r.rootPageTab("/grupper/haven"), undefined);

eq(r.stackTabOf("(feed)"), "feed");
eq(r.stackTabOf("notifikationer"), "notifikationer");
eq(r.stackTabOf("beskeder"), undefined);

// Links from outside.
eq(r.webPathOfLink("theta://opslag/5"), "/opslag/5");
eq(r.webPathOfLink("theta:///grupper/haven"), "/grupper/haven");
eq(r.webPathOfLink("exp+theta://expo-development-client/?url=x"), null);
// The development build's own scheme reads the same, its dev-client links excepted.
eq(r.webPathOfLink("theta-dev://adgang/abc.123"), "/adgang/abc.123");
eq(r.webPathOfLink("theta-dev:///grupper/haven"), "/grupper/haven");
eq(r.webPathOfLink("theta-dev://expo-development-client/?url=x"), null);
eq(r.webPathOfLink("theta-dev://expo-development-client?url=x"), null);
eq(r.webPathOfLink("theta-dev:///expo-development-client/?url=x"), null);
eq(r.webPathOfLink("theta-dev://expo-development-clientx/a"), "/expo-development-clientx/a");
eq(r.isOldLoginLink("theta-dev://adgang/abc.123"), true);
eq(r.webPathOfLink("theta-devx://adgang/abc"), null);
// An email's link opened on the phone (OSO-1010): the claimed origin only.
eq(r.webPathOfLink("https://app.theta.dk/grupper/7/opslag/9#kommentar-4"), "/grupper/7/opslag/9#kommentar-4");
eq(r.webPathOfLink("https://app.theta.dk/beskeder/3"), "/beskeder/3");
eq(r.webPathOfLink("https://app.theta.dk"), "/");
eq(r.webPathOfLink("https://app.theta.dk?utm=x"), "/?utm=x");
eq(r.webPathOfLink("https://APP.theta.dk:443/feed#top"), "/feed#top");
eq(r.webPathOfLink("https://app.theta.dk:8443/feed"), null);
eq(r.webPathOfLink("https://app.theta.dk.evil.example/grupper/7"), null);
eq(r.webPathOfLink("https://stage.theta.dk/grupper/7"), null);
eq(r.webPathOfLink("http://app.theta.dk/grupper/7"), null);
// An invitation (OSO-1055) opens as the web's page; the login screen knows one when it holds it.
eq(r.hrefFor(r.webPathOfLink("https://app.theta.dk/invitationer/personlig/abc")), "/(tabs)/(feed)/web?path=%2Finvitationer%2Fpersonlig%2Fabc");
eq(["/invitationer/abc", "/invitationer/link/abc", "/invitationer/personlig/abc", "/invitationer/messenger/abc"].every(r.isInvitation), true);
eq(["/invitationer", "/invitationer/", "/grupper/haven/admin/invitationer"].some(r.isInvitation), false);
// An event's open signup (OSO-1249) goes to the browser while signed out.
eq(["/begivenheder/699741353682110/tilmeld", "/begivenheder/4/tilmeld/", "/begivenheder/4/tilmeld?utm_source=x"].every(r.isEventSignup), true);
eq(["/begivenheder/4", "/begivenheder/4/diskussion", "/begivenheder/4/tilmeldte", "/begivenheder/x/tilmeld", "/tilmelding/abc", "/grupper/haven/begivenheder"].some(r.isEventSignup), false);
// A signed-out link the login screen names and offers in the browser (OSO-1257).
eq(["/opslag/5", "/grupper/haven/opslag/5#kommentar-3", "/begivenheder/4/opslag/9"].map(r.publicLinkKind), ["post", "post", "post"]);
eq(["/begivenheder/4", "/begivenheder/4/", "/begivenheder/4/diskussion?x=1"].map(r.publicLinkKind), ["event", "event", "event"]);
eq(["/grupper/haven", "/grupper/h%C3%B8st/om", "/grupper/haven?x=1", "/grupper/haven/dokumenter", "/grupper/haven/emojis"].map(r.publicLinkKind), ["group", "group", "group", "group", "group"]);
// A document is not "en gruppe" (review round 1); the kind follows the route table.
eq(["/grupper/haven/dokumenter/7", "/grupper/h%C3%B8st/dokumenter/7/"].map(r.publicLinkKind), ["document", "document"]);
for (const p of [
  "/grupper", "/grupper/mine", "/grupper/opret", "/grupper/haven/admin", "/grupper/haven/admin/medlemmer", "/grupper/haven/skriv", "/grupper/haven/dokumenter/x",
  "/beskeder/3", "/begivenheder", "/begivenheder/4/tilmeld", "/begivenheder/opret", "/begivenheder/4?rediger=info", "/feed", "/profil/12", "/invitationer/abc",
]) eq(r.publicLinkKind(p), null);
// A link held while signed out (OSO-1011): the login screen hears of it.
let heard = 0;
const stop = r.onHeldLink(() => heard++);
r.holdLink("/opslag/5");
eq([r.heldLink.path, heard], ["/opslag/5", 1]);
stop();
r.holdLink(null);
eq([r.heldLink.path, heard], [null, 1]);
// MitID's return (OSO-846) is never routed: app/+native-intent.tsx drops it.
eq(r.isMitidReturn("theta://verificer?code=a&state=app.x.y"), true);
eq(r.isMitidReturn("theta:///verificer?error=access_denied"), true);
eq(r.isMitidReturn(r.MITID_RETURN), true);
eq(r.isMitidReturn("theta://verificering"), false);
eq(r.isMitidReturn("theta:///indstillinger/verificering"), false);
// MitID's app-switch resume link is swallowed only while a flow is live; otherwise it is the screen.
eq(r.MITID_RESUME_PATH, "/indstillinger/verificering");
eq(r.isMitidResume("https://app.theta.dk/indstillinger/verificering"), false);
r.mitidLink.live = true;
eq(r.isMitidResume("https://app.theta.dk/indstillinger/verificering"), true);
eq(r.isMitidResume("https://app.theta.dk/indstillinger/verificering/"), true);
eq(r.isMitidResume("https://app.theta.dk/indstillinger/konto"), false);
eq(r.isMitidResume("https://example.com/indstillinger/verificering"), false);
r.mitidLink.live = false;
// The START of the web's MitID flow is the app's to run (OSO-846); its callback never is.
eq(r.isWebMitidStart("/verificer?return=%2Fprofil%2F1"), true);
eq(r.isWebMitidStart("/verificer"), true);
eq(r.isWebMitidStart("/verificer?code=a&state=app.1.2"), false);
eq(r.isWebMitidStart("/verificer?error=access_denied&state=app.1.2"), false);
eq(r.isWebMitidStart("/verificering"), false);
eq(r.isWebMitidStart("/indstillinger/verificering"), false);
eq(r.isWebMitidStart("/verificer?state=app.1.2"), false);
eq(r.isWebMitidStart("/verificer?return=%2Ffeed&web=1"), false); // the app's own fallback to the web
// Every return link goes to the flow, or waits for it (a cold start).
r.mitidReturnLink("theta://verificer?code=a&state=s");
eq(r.mitidLink.pending, "theta://verificer?code=a&state=s");
const taken = [];
r.mitidLink.take = (u) => taken.push(u);
r.mitidReturnLink("theta://verificer?code=b&state=s");
eq(taken, ["theta://verificer?code=b&state=s"]);
// An old login mail's link (retired 2026-12-01), by app link or theta://, whatever its query.
eq(r.isOldLoginLink("https://app.theta.dk/adgang/k1.abc?app=1"), true);
eq(r.isOldLoginLink("theta://adgang/k1.abc"), true);
eq(r.isOldLoginLink("theta:///adgang/k1.abc#x"), true);
eq(r.isOldLoginLink("https://app.theta.dk/adgang"), false);
eq(r.isOldLoginLink("https://app.theta.dk/login/link/k1.abc"), false);
eq(r.isOldLoginLink("https://evil.example/adgang/k1.abc"), false);
eq(r.isOldLoginLink("theta://opslag/5"), false);
// It waits for a taker (a cold start), then goes to whoever holds it, and a release frees only its own.
r.oldLoginLinkArrived();
const oldLinks = [];
const release = r.takeOldLoginLinks(() => oldLinks.push("a"));
r.oldLoginLinkArrived();
const releaseB = r.takeOldLoginLinks(() => oldLinks.push("b"));
release();
r.oldLoginLinkArrived();
releaseB();
r.oldLoginLinkArrived();
eq(oldLinks, ["a", "a", "b"]);
r.takeOldLoginLinks(() => oldLinks.push("c"))();
eq(oldLinks, ["a", "a", "b", "c"]);
const hrefs = {
  "/opslag/5": "/(tabs)/(feed)/opslag/5",
  "/grupper/haven/opslag/9#kommentar-4": "/(tabs)/(grupper)/grupper/haven/opslag/9?kommentar=4",
  "/grupper/h%C3%B8st": "/(tabs)/(grupper)/grupper/h%C3%B8st",
  // The admin overview (OSO-1167), and a page of it straight from a link.
  "/grupper/haven/admin": "/(tabs)/(grupper)/grupper/haven/admin",
  "/grupper/haven/admin/anmodninger": "/(tabs)/(grupper)/grupper/haven/admin/anmodninger",
  // Statistik, Massepost and Bot: a native screen, the web's page inside it (AdminWebPage).
  "/grupper/haven/admin/statistik": "/(tabs)/(grupper)/grupper/haven/admin/statistik",
  "/grupper/haven/admin/bot": "/(tabs)/(grupper)/grupper/haven/admin/bot",
  "/invitationer/abc": "/(tabs)/(feed)/web?path=%2Finvitationer%2Fabc",
  // A root page opens as its tab's root, its query as the root's params.
  "/notifikationer": "/(tabs)/(notifikationer)/notifikationer",
  "/grupper/mine": "/(tabs)/(grupper)/grupper",
  "/grupper/mine?x=1#y": "/(tabs)/(grupper)/grupper?x=1",
  "/indstillinger?fane=privatliv#slet": "/(tabs)/(profil)/indstillinger?fane=privatliv",
  "/profil/13": "/(tabs)/(profil)/profil/13",
  "/beskeder/3": "/beskeder/3",
  "/feed": "/(tabs)/(feed)/feed",
  // The web's Nyheder page (OSO-1119): the feed's root, on its Nyheder tab if the reader has it.
  "/feed/nyheder": "/(tabs)/(feed)/feed?tab=nyheder",
  "/feed/nyheder/?x=1": "/(tabs)/(feed)/feed?x=1&tab=nyheder",
  "/grupper?location=kommune%3A0101": "/(tabs)/(grupper)/udforsk?location=kommune%3A0101",
  "/soeg?q=nabo": "/(tabs)/(feed)/soeg?q=nabo",
  "/gemte": "/(tabs)/(profil)/gemte",
};
for (const [web, href] of Object.entries(hrefs)) eq(r.hrefFor(web), href);
// open() and hrefFor decide through one targetFor.
eq(r.targetFor("/profil/12", { ownProfile: "/profil/12", tab: "feed" }), { kind: "root", tab: "profil" });
eq(r.targetFor("/profil/13", { ownProfile: "/profil/12", tab: "feed" }), { kind: "push", tab: "feed", route: "/profil/13" });
eq(r.targetFor("/opslag/5", { tab: "notifikationer" }), { kind: "push", tab: "notifikationer", route: "/opslag/5" });
eq(r.targetFor("/opslag/5", { tab: "feed", webOnly: true }), { kind: "push", tab: "feed", route: "/web?path=%2Fopslag%2F5" });
eq(r.targetFor("/beskeder/3", { tab: "feed" }), { kind: "beskeder", href: "/beskeder/3" });
eq(r.targetFor("/profil/12?mitid=verified", { ownProfile: "/profil/12" }), { kind: "root", tab: "profil" });
eq(r.rootHref("profil", "/profil/12?mitid=error&reason=no_cpr#x"), "/(tabs)/(profil)/profil?mitid=error&reason=no_cpr");
eq(r.rootHref("profil", "/profil/12"), "/(tabs)/(profil)/profil");
// From a conversation, a profile and a post go on Beskeder's stack, over it,
// so back is the conversation (OSO-1150: a chat's poll post went on Grupper,
// and back landed on its list). The rest open on the tab they belong to.
eq(r.beskederStackRoute("/profil/13"), "/beskeder/profil/13");
eq(r.beskederStackRoute("/profil/13?rediger=1"), "/beskeder/profil/13?rediger=1");
eq(r.beskederStackRoute("/opslag/5"), "/beskeder/opslag/5");
eq(r.beskederStackRoute("/grupper/haven/opslag/9?kommentar=4"), "/beskeder/grupper/haven/opslag/9?kommentar=4");
eq(r.beskederStackRoute(r.nativeRouteFor("/grupper/h%C3%B8st/opslag/9")), "/beskeder/grupper/h%C3%B8st/opslag/9");
// And a message's group, document and event cards (OSO-1163): back went to that tab's list.
eq(r.beskederStackRoute("/grupper/haven"), "/beskeder/grupper/haven");
eq(r.beskederStackRoute(r.nativeRouteFor("/grupper/h%C3%B8st")), "/beskeder/grupper/h%C3%B8st");
eq(r.beskederStackRoute("/grupper/haven/dokumenter"), "/beskeder/grupper/haven/dokumenter");
eq(r.beskederStackRoute("/grupper/haven/dokumenter/12"), "/beskeder/grupper/haven/dokumenter/12");
eq(r.beskederStackRoute("/begivenheder/4"), "/beskeder/begivenheder/4");
eq(r.beskederStackRoute(r.nativeRouteFor("/begivenheder/4?x=1")), "/beskeder/begivenheder/4?x=1");
// What those lead to stays there too (OSO-1163 round 1): back from a group's
// Om or admin, an event's Diskussion or Rediger, landed on that tab's list.
eq(r.beskederStackRoute("/grupper/haven/om"), "/beskeder/grupper/haven/om");
eq(r.beskederStackRoute(r.nativeRouteFor("/grupper/haven/admin/medlemmer?search=Anna")), "/beskeder/grupper/haven/admin/medlemmer?search=Anna");
eq(r.beskederStackRoute("/grupper/haven/admin/medlem/5/bortvis"), "/beskeder/grupper/haven/admin/medlem/5/bortvis");
eq(r.beskederStackRoute(r.nativeRouteFor("/begivenheder/4/diskussion")), "/beskeder/begivenheder/4/diskussion");
eq(r.beskederStackRoute(r.nativeRouteFor("/begivenheder/4?rediger=info")), "/beskeder/begivenheder/4/rediger?del=info");
eq(r.beskederStackRoute("/begivenheder/4/anmodninger"), "/beskeder/begivenheder/4/anmodninger");
eq(r.beskederStackRoute("/begivenheder/4/anmod"), "/beskeder/begivenheder/4/anmod");
eq(r.beskederStackRoute("/kort/naal"), "/beskeder/kort/naal");
for (const route of [
  "/grupper/opret", "/grupper/mine", "/grupper/mine?x=1", "/begivenheder/opret", "/begivenheder/4/opslag/9", "/udforsk",
  "/web?path=%2Fopslag%2F5%2Frediger", "/profil/placering", "/indstillinger/notifikationer", "/afgoerelser/3",
]) eq(r.beskederStackRoute(route), null);
// A screen on Beskeder's stack builds its pushes there (stackHref), and what
// has no file there on the tab it belongs to, never Feed's.
eq(r.stackHref("beskeder", "/begivenheder/4/anmodninger"), "/beskeder/begivenheder/4/anmodninger");
eq(r.stackHref("beskeder", "/grupper/h%C3%B8st/admin/regler"), "/beskeder/grupper/h%C3%B8st/admin/regler");
eq(r.stackHref("beskeder", "/begivenheder"), "/(tabs)/(begivenheder)/begivenheder");
eq(r.stackHref("beskeder", "/indstillinger/stille-timer"), "/(tabs)/(profil)/indstillinger/stille-timer");
eq(r.stackHref("grupper", "/grupper/haven/admin"), "/(tabs)/(grupper)/grupper/haven/admin");
// ...and every one of those has its route file in app/(tabs)/beskeder/: the
// tabs' screens under a group, an event and the map pin, file for file.
{
  const shared = "app/(tabs)/(feed,grupper,begivenheder,notifikationer,profil)";
  const walk = (dir) => fs.readdirSync(path.join(shared, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
  for (const file of [...walk("grupper/[slug]"), ...walk("begivenheder/[id]"), "kort/naal.tsx", "send-link.tsx"]) {
    assert(fs.existsSync(path.join("app/(tabs)/beskeder", file)), `app/(tabs)/beskeder/${file} is missing (OSO-1163)`);
    const route = "/" + file.replace(/\.tsx$/, "").replace(/\/index$/, "").replace("[slug]", "haven").replace(/\[\w+\]/g, "5");
    assert(r.beskederStackRoute(route), `${route} is not on Beskeder's stack (OSO-1163)`);
  }
}

// The directory's map stays web: `/grupper` asked for as the web.
eq(r.targetFor("/grupper", { tab: "grupper", webOnly: true }), { kind: "push", tab: "grupper", route: "/web?path=%2Fgrupper" });

// What a pushed web page hands to the app: not the screen it already is.
const same = (a, b) => r.sameScreen(r.nativeRouteFor(a), r.nativeRouteFor(b));
assert(same("/grupper/haven/opslag/9#kommentar-4", "/opslag/9"));
assert(!same("/opslag/9", "/opslag/10"));
assert(same("/grupper?kort=1", "/grupper"));
assert(!same("/grupper?location=kommune%3A0101", "/grupper?kort=1"));
assert(same("/grupper?location=kommune%3A0101&kort=1", "/grupper?location=kommune%3A0101"));
assert(same("/grupper?location=kommune%3A0101", "/grupper?view=map&place=kommune%3A0101"));
assert(same("/grupper?view=map&q=strik&at=55.4,11.7,9", "/grupper?q=strik&sort=largest"));
assert(!same("/grupper?q=strik", "/grupper"));
assert(!same("/grupper?view=map&group=12", "/grupper?view=map"));
assert(!r.sameScreen("/udforsk", null));

// "Opret gruppe" is native (OSO-1034); a sub-group's stays web.
eq(r.nativeRouteFor("/grupper/opret"), "/grupper/opret");
eq(r.nativeRouteFor("/grupper/opret/"), "/grupper/opret");
eq(r.hrefFor("/grupper/opret"), "/(tabs)/(grupper)/grupper/opret");
eq(r.targetFor("/grupper/opret", { tab: "feed" }), { kind: "push", tab: "feed", route: "/grupper/opret" });

// Opret begivenhed (OSO-1268) is native: its page, with `?gruppe=` and the bot's draft, and the old `?opret=1`.
eq(r.nativeRouteFor("/begivenheder/opret"), "/begivenheder/opret");
eq(r.nativeRouteFor("/begivenheder/opret/?gruppe=4"), "/begivenheder/opret?gruppe=4");
eq(r.nativeRouteFor("/begivenheder/opret?titel=Loppemarked&start=2026-11-08T10%3A00"), "/begivenheder/opret?titel=Loppemarked&start=2026-11-08T10%3A00");
eq(r.nativeRouteFor("/begivenheder?opret=1&gruppe=4&titel=Fest"), "/begivenheder/opret?gruppe=4&titel=Fest");
eq(r.nativeRouteFor("/begivenheder?opret=0"), null);
eq(r.nativeRouteFor("/begivenheder/opret/x"), null);
eq(r.hrefFor("/begivenheder/opret?gruppe=4"), "/(tabs)/(begivenheder)/begivenheder/opret?gruppe=4");
// The web's in-place edit of one part is the native edit screen; another `?rediger=` is the event.
eq(r.nativeRouteFor("/begivenheder/4?rediger=info"), "/begivenheder/4/rediger?del=info");
eq(r.nativeRouteFor("/begivenheder/4?rediger=details"), "/begivenheder/4/rediger?del=details");
eq(r.nativeRouteFor("/begivenheder/4/?rediger=groups"), "/begivenheder/4/rediger?del=groups");
eq(r.nativeRouteFor("/begivenheder/4?rediger=cover"), "/begivenheder/4?rediger=cover");
eq(r.nativeRouteFor("/begivenheder/4/rediger"), null);

// The welcome screen (OSO-974) is native, at the web's path.
assert.strictEqual(r.nativeRouteFor("/velkommen"), "/velkommen");
// Ofte stillede spørgsmål (OSO-1989) is native; the rest of Om Theta stays web.
assert.strictEqual(r.nativeRouteFor("/om/faq"), "/om/faq");
assert.strictEqual(r.nativeRouteFor("/om/greatest-feedback"), "/om/faq");
assert.strictEqual(r.nativeRouteFor("/om"), null);
// Nyheder fra Theta (OSO-2326): the index is native; an article is the web's page (a web screen), and so are
// the changelog and an old link to a day of it (`#YYYY-MM-DD`), which the web forwards to the changelog.
eq(r.nativeRouteFor("/om/nyheder"), "/om/nyheder");
eq(r.nativeRouteFor("/om/nyheder/"), "/om/nyheder");
eq(r.nativeRouteFor("/om/nyheder#2026-05-04"), null);
eq(r.nativeRouteFor("/om/nyheder/12"), null);
eq(r.nativeRouteFor("/om/nyheder/changelog"), null);
eq(r.nativeRouteFor("/om/nyheder/changelog#2026-05-04"), null);
eq(r.hrefFor("/om/nyheder"), "/(tabs)/(feed)/om/nyheder");
eq(r.hrefFor("/om/nyheder/12"), "/(tabs)/(feed)/web?path=%2Fom%2Fnyheder%2F12");
eq(r.targetFor("/om/nyheder/12", { tab: "notifikationer" }), { kind: "push", tab: "notifikationer", route: "/web?path=%2Fom%2Fnyheder%2F12" });
assert(fs.existsSync("app/(tabs)/(feed,grupper,begivenheder,notifikationer,profil)/om/nyheder/index.tsx"), "the blog's route file");
// "Inviter til Theta" is the web's alone (2026-12-08): Native opens the web page.
assert.strictEqual(r.nativeRouteFor("/inviter"), null);
assert.strictEqual(r.nativeRouteFor("/inviter/nyt-link?grupper=4,7"), null);
// The web's phone pages (OSO-1532) open Native's own screens.
assert.strictEqual(r.nativeRouteFor("/beskeder/om/12"), "/beskeder/om/12");
assert.strictEqual(r.nativeRouteFor("/anmeld?opslag=5&gruppe=71"), "/rapporter?kind=post&id=5&group=71");
assert.strictEqual(r.nativeRouteFor("/anmeld?kommentar=9"), "/rapporter?kind=comment&id=9");
assert.strictEqual(r.nativeRouteFor("/anmeld?samtale=3&person=8&bloker=1"), "/rapporter?kind=user&conversation=3&user=8&block=1");
assert.strictEqual(r.nativeRouteFor("/anmeld?gruppe=71"), "/rapporter?kind=group&id=71"); // OSO-1527: the group itself
assert.strictEqual(r.hrefFor("/anmeld?opslag=5"), "/rapporter?kind=post&id=5");
// A group conversation's invite link has its own join page, on Beskeder's stack (OSO-1713); any other invitation is the web's.
assert.strictEqual(r.nativeRouteFor("/invitationer/samtale/a.b-c"), "/beskeder/invitation?token=a.b-c");
assert.strictEqual(r.hrefFor("/invitationer/samtale/abc"), "/beskeder/invitation?token=abc");
assert.strictEqual(r.nativeRouteFor("/invitationer/abc"), null);
assert.strictEqual(r.nativeRouteFor("/invitationer/personlig/abc"), null);
// Kontakter (OSO-2341, spec R10): a sheet over the tabs, as Anmeld, from your own profile's row,
// a contact request's notification or push and an old link alike.
eq(r.nativeRouteFor("/kontakter"), "/kontakter");
eq(r.nativeRouteFor("/kontakter/"), "/kontakter");
eq(r.nativeRouteFor("/kontakter/x"), null);
eq(r.rootPageTab("/kontakter"), undefined);
eq(r.targetFor("/kontakter", { tab: "notifikationer", ownProfile: "/profil/12" }), { kind: "modal", href: "/kontakter" });
eq(r.hrefFor("/kontakter"), "/kontakter");
assert(fs.existsSync("app/kontakter.tsx"), "Kontakter's route file, beside the composer's");
assert(!fs.existsSync("app/(tabs)/(feed,grupper,begivenheder,notifikationer,profil)/kontakter.tsx"), "Kontakter is a sheet over the tabs, not a tab's page");

// The page's link regex (bridge.ts) says yes exactly where the table does.
const own = "/profil/12";
const takeOver = r.takeOverPattern(own);
const samples = [
  "/feed", "/feed/", "/feed/nyheder", "/feed/nyheder/", "/feed/x", "/notifikationer", "/indstillinger", "/grupper/mine", "/grupper/opret", "/grupper", "/grupper/mine/x",
  "/grupper/haven", "/grupper/haven/", "/grupper/haven/om", "/grupper/haven/opslag/9", "/grupper/haven/opslag/9/rediger",
  "/grupper/haven/skriv", "/grupper/haven/admin", "/grupper/haven/admin/medlemmer", "/grupper/haven/medlemmer",
  "/grupper/h%C3%B8st", "/grupper/h%C3%B8st/opslag/3", "/grupper/opret/opslag/3", "/grupper/mine/opslag/3",
  "/opslag/9", "/opslag/x", "/begivenheder/4", "/begivenheder/4/diskussion", "/beskeder", "/beskeder/3",
  "/beskeder/ny", "/beskeder/anmodninger", "/beskeder/x", "/profil/12", "/profil/12/", "/profil/123", "/profil/13",
  "/login", "/invitationer/abc", "/invitationer/samtale/abc", "/invitationer/samtale/abc/", "/invitationer/samtale", "/", "/soeg",
  "/grupper/haven/begivenheder", "/grupper/haven/medier", "/grupper/haven/dokumenter", "/grupper/haven/dokumenter/7",
  "/grupper/haven/dokumenter/x", "/grupper/haven/undergrupper", "/grupper/haven/emojis", "/grupper/haven/admin/",
  "/grupper/haven/admin/anmodninger", "/grupper/haven/admin/moderering", "/grupper/haven/admin/spam",
  "/grupper/haven/admin/invitationer", "/grupper/haven/admin/indstillinger", "/grupper/haven/admin/faner", "/grupper/haven/admin/gruppechat",
  "/grupper/haven/admin/undergrupper", "/grupper/haven/admin/statistik", "/grupper/haven/admin/massepost",
  "/grupper/haven/admin/bot", "/grupper/haven/admin/x", "/begivenheder", "/begivenheder/", "/indstillinger/konto",
  "/indstillinger/notifikationer", "/indstillinger/privatliv", "/indstillinger/udseende", "/indstillinger/verificering",
  "/indstillinger/eksperimentelt", "/indstillinger/konto/totrinsbekraeftelse", "/indstillinger/konto/sessioner", "/indstillinger/konto/x", "/indstillinger/totrinsbekraeftelse/opsaet", "/indstillinger/totrinsbekraeftelse", "/profil", "/profil/x", "/grupper/opret/medlemmer", "/grupper/mine/admin",
  "/velkommen", "/velkommen/", "/velkommen/x", "/gemte", "/gemte/", "/gemte/x", "/om", "/om/faq", "/om/faq/", "/om/greatest-feedback", "/om/greatest-feedback/", "/om/nyheder", "/om/nyheder/", "/om/nyheder/12", "/om/nyheder/changelog", "/om/nyheder/12/x", "/inviter", "/inviter/", "/inviter/x", "/inviter/nyt-link",
  "/kontakter", "/kontakter/", "/kontakter/x",
  "/begivenheder/opret", "/begivenheder/opret/", "/begivenheder/opret/x", "/begivenheder/4/rediger",
  "/afgoerelser/12", "/afgoerelser/12/", "/begivenheder/4/opslag/9", "/begivenheder/4/opslag/9/", "/begivenheder/4/opslag", "/begivenheder/4/opslag/x", "/afgoerelser", "/afgoerelser/x",
];
for (const p of samples) {
  const table = r.nativeRouteFor(p) !== null || r.rootPageTab(p, own) !== undefined;
  assert.strictEqual(takeOver.test(p), table, `takeOver disagrees with the table on ${p}`);
}
// Beyond the table: a page's MitID button (OSO-846). The pattern sees only the
// pathname, so it takes callbacks too; the shell's `isWebMitidStart` (above)
// is what lets them through to the page.
assert(takeOver.test("/verificer") && r.takeOverPattern().test("/verificer/") && !takeOver.test("/verificering"));

// The bootstrap in a stand-in page: a tap on a link the app opens is stopped
// and posted as `open`; everything else is the page's.
const { bootstrapScript } = require(path.join(out, "bridge.js"));
const { DOCK_HIDDEN_ROUTES } = require(path.join(out, "tabs.js"));
const posted = [];
const listeners = {};
const location = { origin: "https://app.theta.dk", pathname: "/grupper/haven", search: "", hash: "", href: "https://app.theta.dk/grupper/haven" };
const page = {
  location,
  URL,
  history: { pushState() {}, replaceState() {} },
  fetch() {},
  scrollTo() {},
  document: { documentElement: { dataset: {} }, head: { appendChild() {} }, createElement: () => ({}) },
  ReactNativeWebView: { postMessage: (m) => posted.push(JSON.parse(m)) },
  addEventListener: (type, f) => (listeners[type] = f),
};
page.window = page;
new Function(...Object.keys(page), bootstrapScript(100, DOCK_HIDDEN_ROUTES, takeOver))(...Object.values(page));
// The shell can restore a page before Next's router is ready.
{
  const calls = [];
  location.replace = (path) => calls.push(["replace", path]);
  location.assign = (path) => calls.push(["assign", path]);
  page.next = { router: {
    replace() { throw new Error("router not hydrated"); },
    push: (path) => calls.push(["push", path]),
  } };
  page.__thetaShell.go("./haven", true);
  eq(calls, []);
  page.__thetaShell.go("/om/nyheder/42", true);
  eq(calls, [["replace", "/om/nyheder/42"]]);
  page.__thetaShell.go("/feed");
  delete page.next;
  page.__thetaShell.go("/login");
  eq(calls.slice(1), [["push", "/feed"], ["assign", "/login"]]);
}

const tap = (href, anchor = {}) => {
  let stopped = false;
  const a = { href: new URL(href, location.href).href, target: "", hasAttribute: () => false, ...anchor };
  listeners.click({ defaultPrevented: false, button: 0, target: { closest: () => a }, preventDefault: () => (stopped = true), stopPropagation() {} });
  return stopped;
};
for (const href of ["/opslag/5#kommentar-2", "/grupper/h%C3%B8st", "/profil/12", "/notifikationer", "/grupper/haven/medlemmer"]) assert(tap(href), href);
for (const href of ["/grupper/haven/admin/x", "/grupper/haven#top", "/grupper/haven/skriv", "https://example.com/opslag/5"]) assert(!tap(href), href);
assert(!tap("/opslag/5", { target: "_blank" }));
eq(posted.map((m) => m.type + " " + m.path), ["route /grupper/haven", "open /opslag/5#kommentar-2", "open /grupper/h%C3%B8st", "open /profil/12", "open /notifikationer", "open /grupper/haven/medlemmer"]);

// Only Theta's own pages talk to the app (OSO-2332): a message counts when the
// frame it came from is on Theta's origin, as iOS (the frame's address) and
// Android (the frame's origin, "null" when opaque) report it.
{
  const { fromTheta, opensOutside, sessionCookieScript } = require(path.join(out, "bridge.js"));
  for (const url of ["https://theta.test", "https://theta.test/", "https://theta.test/login?next=%2Ffeed", "https://THETA.test/grupper/haven#x"]) assert(fromTheta(url), url);
  for (const url of [undefined, "", "null", "about:blank", "data:text/html,<p>x", "blob:https://evil.example/1", "http://theta.test/login", "https://theta.test:8443/login", "https://x.theta.test/login", "https://theta.test.example/login", "https://evil.example/theta.test", "https://pp.mitid.dk/login", "https://theta.idura.broker/login", "https://www.youtube-nocookie.com/embed/x"]) assert(!fromTheta(url), String(url));
  // TabWebView asks it before anything else; Shell sets the cookie only through the guarded script.
  const tabWebView = fs.readFileSync("src/TabWebView.tsx", "utf8");
  const shell = fs.readFileSync("src/shell/Shell.tsx", "utf8");
  assert(/onMessage=\{\(e\) => \{\s*(\/\/[^\n]*\s*)*if \(!fromTheta\(e\.nativeEvent\.url\)\) return;/.test(tabWebView), "TabWebView: onMessage drops what is not from Theta");
  assert(/sessionCookieScript\(/.test(shell) && !/document\.cookie/.test(shell), "Shell: the cookie only through sessionCookieScript");

  // Outside the app: a web page, a mail, a call; no other app's scheme.
  for (const url of ["https://example.com/x", "http://example.com", "HTTPS://example.com", "mailto:hej@example.com", "tel:+4512345678"]) assert(opensOutside(url), url);
  for (const url of ["intent://x#Intent;scheme=y;end", "javascript:alert(1)", "file:///etc/hosts", "sms:123", "otpauth://totp/x", "theta://verificer", "market://details?id=x", " https://example.com", "data:text/html,x"]) assert(!opensOutside(url), url);
  assert(/if \(opensOutside\(req\.url\)\) Linking\.openURL\(req\.url\)/.test(tabWebView) && tabWebView.match(/Linking\.openURL/g).length === 1, "TabWebView: every openURL behind opensOutside");

  // The cookie lands only on a page that is on Theta's origin when the script runs.
  const run = (origin) => {
    const doc = { cookie: "" };
    const loc = { origin, replaced: null, replace(u) { this.replaced = u; } };
    new Function("document", "location", sessionCookieScript('tok"en', "/grupper/haven"))(doc, loc);
    return [doc.cookie, loc.replaced];
  };
  eq(run("https://theta.test"), ['_t=tok"en; path=/; samesite=lax; secure', "/grupper/haven"]);
  eq(run("https://pp.mitid.dk"), ["", null]);
  eq(run("null"), ["", null]);
}

// The post screen's group tab steps back to the group's page right under it
// (OSO-1552, the web's groupTabStepsBack), by slug or id, from any of its tabs;
// anything else under it, or a screen in between, opens the group anew.
{
  const haven = { slug: "haven", id: 7 };
  const stack = (...below) => [...below.map(([name, params], i) => ({ key: `k${i}`, name, params })), { key: "post", name: "grupper/[slug]/opslag/[id]", params: { slug: "haven", id: "9" } }];
  assert(r.groupPageBelow(stack(["grupper/[slug]/index", { slug: "haven" }]), "post", haven));
  assert(r.groupPageBelow(stack(["grupper/[slug]/om", { slug: "haven" }]), "post", haven));
  assert(r.groupPageBelow(stack(["grupper/[slug]/chat", { slug: "haven" }]), "post", haven), "the chat tab draws GroupScreen");
  assert(/<GroupScreen slug=\{slug\} tab="chat" \/>/.test(fs.readFileSync("app/(tabs)/(feed,grupper,begivenheder,notifikationer,profil)/grupper/[slug]/chat.tsx", "utf8")), "chat.tsx opens the group on its Chat tab");
  assert(r.groupPageBelow(stack(["grupper/[slug]/index", { slug: "7" }]), "post", haven));
  assert(!r.groupPageBelow(stack(["grupper/[slug]/index", { slug: "skoven" }]), "post", haven));
  assert(!r.groupPageBelow(stack(["feed"]), "post", haven));
  assert(!r.groupPageBelow(stack(["grupper/[slug]/admin/index", { slug: "haven" }]), "post", haven));
  assert(!r.groupPageBelow(stack(["grupper/[slug]/index", { slug: "haven" }], ["notifikationer"]), "post", haven), "the screen right under, not any below");
  assert(!r.groupPageBelow(stack(), "post", haven), "nothing under it");
  // Under THIS screen, not under the stack's top.
  const covered = [...stack(["grupper/[slug]/index", { slug: "haven" }]), { key: "top", name: "profil/[id]", params: { id: "3" } }];
  assert(r.groupPageBelow(covered, "post", haven));
}

// The pages with no top bar (a group's, an event's) have their "‹": the round
// one over the cover and the pop-in header's (OSO-1552). A group's card has no
// back chevron of its own any more: Udforsk grupper's row is gone and the way
// up to a main group is a link, "Undergruppe af … ›". Read off the source, as
// there is no renderer here.
{
  const src = (f) => fs.readFileSync(f, "utf8");
  const header = src("src/group/GroupHeader.tsx");
  assert(!/chevron-back|onBackToList|\.explore\b/.test(header), "GroupHeader: no back row above the card");
  assert(/\{back && <CoverBack \/>\}/.test(header), "GroupHeader: the round ‹ over the cover");
  assert(/<GroupHeader\b[^/]*?\n\s+back\n/.test(src("src/screens/GroupScreen.tsx")), "GroupScreen asks for the round ‹");
  assert(/<PageHeader back /.test(src("src/screens/GroupScreen.tsx")), "GroupScreen: the pop-in header's ‹");
  assert(/<CoverBack \/>/.test(src("src/events/EventScreen.tsx")), "EventScreen: the round ‹");
  assert(/<PageHeader back /.test(src("src/events/EventScreen.tsx")), "EventScreen: the pop-in header's ‹");
  assert(!/<GroupHeader\b[^\n]*\sback\b/.test(src("src/screens/PostScreen.tsx")), "a post's join card has its bar's ‹, not a round one");
  assert(/headerTitle: g\s*\?\s*\(\) => <GroupBarTitle/.test(src("src/screens/PostScreen.tsx")), "the post screen's bar title is its group");
  assert(/const g = eventPost \? undefined/.test(src("src/screens/PostScreen.tsx")), "an event's post shows no group in the bar");
  assert(!/showGroup/.test(src("src/screens/PostScreen.tsx")), "the post screen has one band on top: no group tab under the bar");
  // Until the page is there (loading, failed, not found) there is no cover: the stack's bar keeps its "‹".
  assert(/headerShown: !loaded/.test(src("src/screens/GroupScreen.tsx")), "GroupScreen: the bar's ‹ until the group is there");
  assert(/headerShown: !loaded/.test(src("src/events/EventScreen.tsx")), "EventScreen: the bar's ‹ until the event is there");
}

// An Om list card's groups are compact rows that open the group (OSO-1537), drawn
// from what the phone has: a card may list twenty, so no row reads its group.
{
  const about = fs.readFileSync("src/group/GroupAbout.tsx", "utf8");
  assert(/c\.groups\.map\(\(g\) => <CardGroupRow /.test(about), "GroupAbout: a list card's groups as CardGroupRow");
  assert(/useKnownGroup\(group\.slug\)/.test(about) && !/useGroup\(/.test(about), "CardGroupRow reads no group and makes no query");
  assert(/openPath\(`\/grupper\/\$\{encodeURIComponent\(group\.slug\)\}`\)/.test(about), "CardGroupRow opens the group");
}

// An admin changes the group's cover by tapping it (OSO-1573): the cover is a
// button for who may administer the group, opening Gruppeindstillinger's own
// flow (useGroupCover), and a picture for everybody else.
{
  const header = fs.readFileSync("src/group/GroupHeader.tsx", "utf8");
  assert(/group\.can\.administer \? \(\s*<Pressable\s+onPress=\{coverChange\.pick\}/.test(header), "GroupHeader: the cover is the admin's Skift cover");
  assert(/accessibilityLabel=\{tcv\.changeCover\}/.test(header), "GroupHeader: the cover's button is named Skift cover");
  assert(/\) : \(\s*picture\s*\)\}/.test(header), "GroupHeader: a picture for everybody else");
  assert(/useGroupCover\(/.test(fs.readFileSync("src/admin/settings/GroupSettingsScreen.tsx", "utf8")), "Gruppeindstillinger's row opens the same flow");
}

// No dock on a form (OSO-1560): each dockless name is a real route in one of
// the stacks (a typo would quietly keep the dock), the forms are in, and the
// dock and the screens' bottom room both read the one set.
const { DOCKLESS_SCREENS } = require(path.join(out, "tabs.js"));
const stacks = ["app/(tabs)/(feed,grupper,begivenheder,notifikationer,profil)", "app/(tabs)/beskeder"];
for (const name of DOCKLESS_SCREENS) assert(stacks.some((s) => fs.existsSync(path.join(s, `${name}.tsx`))), `no route ${name}`);
for (const form of [
  "grupper/opret", "begivenheder/opret", "begivenheder/[id]/rediger",
  "grupper/[slug]/admin/indstillinger-navn", "grupper/[slug]/admin/indstillinger-om", "grupper/[slug]/admin/indstillinger-kort-rediger",
  "grupper/[slug]/admin/indstillinger-spoergsmaal-rediger", "grupper/[slug]/admin/regler-rediger", "grupper/[slug]/admin/undergrupper-opret",
  "grupper/[slug]/admin/medlem/[userId]/[action]", "grupper/[slug]/admin/indstillinger-maalgruppe", "grupper/[slug]/admin/indstillinger-flyt",
  "grupper/[slug]/admin/indstillinger-selvstaendig", "grupper/[slug]/admin/indstillinger-slet", "grupper/[slug]/admin/massepost",
  "indstillinger/adgangskode", "indstillinger/email", "indstillinger/slet-konto",
]) assert(DOCKLESS_SCREENS.has(form), `dock on form ${form}`);
// The pages that are not forms keep it (decided with the product owner).
for (const page of ["grupper/[slug]/index", "begivenheder/[id]/index", "grupper/[slug]/admin/index", "grupper/[slug]/admin/medlemmer", "indstillinger/index", "indstillinger/konto"]) assert(!DOCKLESS_SCREENS.has(page), page);
assert(/DOCKLESS_SCREENS\.has\(top\.name\)/.test(fs.readFileSync("src/shell/DockBar.tsx", "utf8")), "DockBar hides on DOCKLESS_SCREENS");
assert(/DOCKLESS_SCREENS\.has\(route\.name\)/.test(fs.readFileSync("src/shell/Shell.tsx", "utf8")), "useShell's dockSpace reads DOCKLESS_SCREENS");

console.log("route table: all assertions passed");
module.exports = Object.values(hrefs); // the hrefs, for a caller that resolves them with expo-router
