#!/usr/bin/env node
/**
 * WEB SCREENSHOTS FOR THE USER GUIDE at /om/brugervejledning (OSO-1719).
 *
 * One run signs in to a Theta server, walks the guide's flows in Chromium
 * and rewrites
 *   public/brugervejledning/web/<id>.webp     one cropped image per step
 *   app/om/brugervejledning/shots-web.json    size, ring, alt text and labels per image
 *
 * Run it from next-app/:
 *
 *   THETA_URL=https://<test-server> \
 *   THETA_EMAIL=… THETA_PASSWORD=… \
 *   THETA_EMAIL_2=… [THETA_PASSWORD_2=…] \
 *   node scripts/guide-screenshots.mjs [id …]
 *
 * With ids it retakes only those and keeps the other entries in the JSON.
 * `npx playwright install chromium` first if Playwright asks for a browser.
 *
 *   THETA_URL         the server; never production, the demo world lives on a test server
 *   THETA_EMAIL       persona 1, "Mette Holm": admin of both demo groups
 *   THETA_PASSWORD    her password
 *   THETA_EMAIL_2     persona 2, "Cecilie Bach": member of group A, not of group B
 *   THETA_PASSWORD_2  hers (defaults to THETA_PASSWORD)
 *
 * THE DEMO WORLD it expects, looked up by name:
 *   A "Haveklubben på Ahornvej"   public, group chat OFF, Mette admin, Cecilie
 *                                 member, a few posts, the event "Arbejdsdag i fælleshaven"
 *   B "Fællesspisning på Ahornvej" private, group chat ON, Mette admin
 *
 * NOTHING REAL MAY BE IN AN IMAGE: the repository is public. The test accounts
 * are also in other test groups and conversations, so the browser filters the
 * list reads (my groups, my events, my conversations, notifications) down to
 * the demo world, and every crop stays on the part of the page the step is
 * about. Check every image by eye before committing it.
 *
 * IT LEAVES THE SERVER AS IT FOUND IT: writes from the page are aborted
 * unless a shot needs one. Forms are filled, never sent; the group chat is
 * not switched on (the confirm is cancelled); the invitation link made for
 * group A is deleted again; the conversation made for "Ny besked" gets its
 * link switched off and is left, so it is gone from Mette's list; and the
 * sessions this run signs in with are signed out at the end.
 */
import { chromium } from "@playwright/test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = (process.env.THETA_URL || "").replace(/\/+$/, "");
const PERSONA_1 = { login: process.env.THETA_EMAIL, password: process.env.THETA_PASSWORD };
const PERSONA_2 = {
  login: process.env.THETA_EMAIL_2,
  password: process.env.THETA_PASSWORD_2 || process.env.THETA_PASSWORD,
};
if (!BASE || !PERSONA_1.login || !PERSONA_1.password) {
  console.error("Set THETA_URL, THETA_EMAIL and THETA_PASSWORD (and THETA_EMAIL_2). See the header of this file.");
  process.exit(1);
}
if (/app\.theta\.dk/.test(BASE)) {
  console.error("Not against production: the demo world lives on a test server.");
  process.exit(1);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMAGE_DIR = path.join(ROOT, "public/brugervejledning/web");
const JSON_FILE = path.join(ROOT, "app/om/brugervejledning/shots-web.json");

const GROUP_A = "Haveklubben på Ahornvej";
const GROUP_B = "Fællesspisning på Ahornvej";
const PEOPLE = ["Mette Holm", "Cecilie Bach"];
const DEMO_GROUPS = [GROUP_A, GROUP_B];

const VIEWPORT = { width: 1280, height: 800 };
const DPR = 2;
const MAX_WIDTH = 1400; // stored pixels
const RING_PAD = 6; // css px around the element to tap
const WEBP_QUALITY = 0.82;

/* ---------------------------------------------------------------- API */

async function api(method, url, { token, body } = {}) {
  const res = await fetch(`${BASE}/api/v1${url}`, {
    method,
    headers: {
      // Identifies a script, and lets it sign in without a browser Origin.
      "x-theta-client": "claude-cli/1.0",
      ...(body ? { "content-type": "application/json" } : {}),
      ...(token ? { cookie: `_t=${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function signIn({ login, password }) {
  const { data } = await api("POST", "/sessions", { body: { login, password } });
  return { token: data.token, user: data.user };
}

/* ------------------------------------------------- the demo-world filter */

const isDemoGroup = (g) => !!g && DEMO_GROUPS.includes(g.name);

/**
 * Lists of things the test accounts have outside the demo world, cut down to
 * it. Group lists only when they are the viewer's own or a search: the
 * recommended grid of /grupper stays as it is (and outside every crop), as
 * emptying it makes the page fetch page after page.
 */
function demoOnly(url, json) {
  if (!Array.isArray(json?.data)) return json;
  const p = url.pathname.replace(/^\/api\/v1/, "");
  const q = url.searchParams;
  if (p === "/groups" && (q.has("member") || q.has("q") || q.has("search"))) json.data = json.data.filter(isDemoGroup);
  else if (p === "/events") json.data = json.data.filter((e) => isDemoGroup(e.hostGroup) || (e.groups || []).some(isDemoGroup));
  else if (p === "/conversations")
    json.data = json.data.filter((c) =>
      c.group ? isDemoGroup(c.group) : (c.participants || []).every((x) => PEOPLE.includes(x.name)),
    );
  else if (p === "/notifications") json.data = [];
  else if (/^\/(users|search)/.test(p)) json.data = json.data.filter((x) => !x.name || PEOPLE.includes(x.name) || DEMO_GROUPS.includes(x.name));
  return json;
}

/**
 * A browser context signed in as `session` (or signed out), Danish, light,
 * with the list reads filtered and writes aborted unless `allowWrites`.
 *
 * `unverified`: Mette is verified on the demo server, and the guide's last
 * step shows the page as somebody who is not. The page reads that from
 * `GET /me` (`verification`) and from her profile (`GET /users/{id}`:
 * `mitIdVerifiedAt`, `thetaVerifiedAt`), so both answers are rewritten.
 */
async function newContext(browser, session, { allowWrites = false, unverified = false } = {}) {
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: DPR,
    colorScheme: "light",
    locale: "da-DK",
    timezoneId: "Europe/Copenhagen",
    reducedMotion: "reduce",
  });
  const host = new URL(BASE).hostname;
  const cookies = [{ name: "theta_locale", value: "da", domain: host, path: "/" }];
  if (session) cookies.push({ name: "_t", value: session.token, domain: host, path: "/" });
  await ctx.addCookies(cookies);
  // "Opret link" copies the new link at once; without the permission the dialog shows "Kunne ikke kopiere linket".
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });

  await ctx.route(`${BASE}/api/v1/**`, (route) =>
    rewrite(route).catch((e) => {
      // A request still in flight when the shot's context closes.
      if (!/closed|disposed/i.test(e.message)) console.warn(`  route: ${e.message.split("\n")[0]}`);
    }),
  );
  return ctx;

  async function rewrite(route) {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() !== "GET") {
      if (allowWrites) return route.fallback();
      console.log(`  (aborted ${req.method()} ${url.pathname})`);
      return route.abort();
    }
    const p = url.pathname;
    const isMe = p === "/api/v1/me";
    const isMyProfile = session && p === `/api/v1/users/${session.user.id}`;
    const isList = /^\/api\/v1\/(groups|events|conversations|notifications|users|search)$/.test(p);
    if (!isMe && !isMyProfile && !isList) return route.fallback();
    const res = await route.fetch();
    let json;
    try {
      json = await res.json();
    } catch {
      return route.fulfill({ response: res });
    }
    if (isMe && json?.data) {
      // The account's own language and theme would win over the browser's.
      json.data.locale = "da";
      json.data.theme = "light";
      if (json.data.badges) json.data.badges.unreadNotificationCount = 0;
      if (unverified && json.data.verification) {
        json.data.verification.isVerified = false;
        json.data.verification.method = null;
      }
    } else if (isMyProfile && json?.data) {
      if (unverified) {
        json.data.mitIdVerifiedAt = null;
        json.data.thetaVerifiedAt = null;
      }
    } else {
      demoOnly(url, json);
    }
    return route.fulfill({ response: res, json });
  }
}

/* ------------------------------------------------------------ geometry */

async function boxOf(target) {
  const box = await target.boundingBox();
  if (!box) throw new Error(`no box for ${target}`);
  return box;
}

/** The smallest box around all the given boxes/locators, grown by `pad` (css px; number or [top, right, bottom, left]). */
async function around(targets, pad = 0) {
  const boxes = await Promise.all(targets.map((t) => ("x" in t && "width" in t ? t : boxOf(t))));
  const [top, right, bottom, left] = Array.isArray(pad) ? pad : [pad, pad, pad, pad];
  const x0 = Math.min(...boxes.map((b) => b.x)) - left;
  const y0 = Math.min(...boxes.map((b) => b.y)) - top;
  const x1 = Math.max(...boxes.map((b) => b.x + b.width)) + right;
  const y1 = Math.max(...boxes.map((b) => b.y + b.height)) + bottom;
  const x = Math.max(0, Math.round(x0));
  const y = Math.max(0, Math.round(y0));
  return {
    x,
    y,
    width: Math.min(VIEWPORT.width, Math.round(x1)) - x,
    height: Math.min(VIEWPORT.height, Math.round(y1)) - y,
  };
}

/* ------------------------------------------------------------- capture */

/**
 * Blur every invitation link and QR code on the page. The picture is
 * published, and a link from the test server is a way into its group or
 * conversation (and names its host) even after the script switches it off.
 */
async function blurInvitations(page) {
  await page.evaluate(() => {
    const hit = (text) => /\/invitationer\//.test(text ?? "");
    const found = [];
    for (const el of document.querySelectorAll("input, textarea")) if (hit(el.value)) found.push(el);
    for (const el of document.querySelectorAll("[role=dialog] *")) {
      if (el.children.length === 0 && hit(el.textContent)) found.push(el);
      // A QR code: the only large picture these dialogs have.
      if (/^(svg|canvas|img)$/i.test(el.tagName) && el.getBoundingClientRect().width >= 100) found.push(el);
    }
    for (const el of found) el.style.filter = "blur(7px)";
  });
}

let converter; // a blank page that turns PNGs into WebP: there is no sharp here
const results = {};

/**
 * Crop to `clip` (css px), downscale to at most MAX_WIDTH, store as WebP, and
 * note where `ring` (the one element to tap; an array for one box around a
 * list of choices) lands in the stored image.
 */
async function capture(page, id, { clip, ring = null, alt, labels, hideLinks = false }) {
  await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2); // no hover state on what was just clicked
  if (hideLinks) await blurInvitations(page);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  const png = await page.screenshot({ clip, animations: "disabled", caret: "hide" });
  const scale = Math.min(1, MAX_WIDTH / (clip.width * DPR));
  const w = Math.round(clip.width * DPR * scale);
  const h = Math.round(clip.height * DPR * scale);
  const dataUrl = await converter.evaluate(
    async ({ src, w, h, q }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext("2d");
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      g.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL("image/webp", q);
    },
    { src: `data:image/png;base64,${png.toString("base64")}`, w, h, q: WEBP_QUALITY },
  );
  if (!dataUrl.startsWith("data:image/webp")) throw new Error("this Chromium cannot encode WebP");
  await fs.writeFile(path.join(IMAGE_DIR, `${id}.webp`), Buffer.from(dataUrl.split(",")[1], "base64"));

  let ringBox = null;
  if (ring) {
    const b = await around(Array.isArray(ring) ? ring : [ring]);
    const k = DPR * scale;
    const x0 = Math.max(b.x - RING_PAD, clip.x);
    const y0 = Math.max(b.y - RING_PAD, clip.y);
    const x1 = Math.min(b.x + b.width + RING_PAD, clip.x + clip.width);
    const y1 = Math.min(b.y + b.height + RING_PAD, clip.y + clip.height);
    ringBox = [x0 - clip.x, y0 - clip.y, x1 - x0, y1 - y0].map((v) => Math.round(v * k));
  }
  results[id] = { w, h, ring: ringBox, alt, labels };
  console.log(`  ${id}.webp ${w}x${h} ring ${JSON.stringify(ringBox)}`);
}

/* ------------------------------------------------------------- helpers */

async function go(page, url) {
  await page.goto(`${BASE}${url}`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
}

// The side menu; it sits inside <main>, so "in the page" locators skip it with :not(nav *).
const sidebar = (page) => page.getByRole("navigation", { name: "Hovedmenu" });
// Visible only: some controls are drawn twice, once for phones and once for computers.
const button = (scope, name) => scope.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
const heading = (scope, name) => scope.getByRole("heading", { name, exact: true }).filter({ visible: true }).first();
const link = (scope, name) => scope.getByRole("link", { name, exact: true }).filter({ visible: true }).first();

/* --------------------------------------------------------------- shots */

/**
 * Every shot: `as` is the persona (1, 2, or 0 for signed out), `run` drives
 * the page and calls `capture`. Ids are fixed: the guide page refers to them.
 */
const SHOTS = [
  /* 1. Find grupper */
  {
    id: "find-1",
    run: async ({ page }) => {
      await go(page, "/feed");
      const nav = sidebar(page);
      const target = link(nav, "Udforsk grupper");
      await capture(page, "find-1", {
        clip: await around([page.locator("header").first(), link(nav, "Udforsk begivenheder")], [0, 0, 12, 0]).then((c) => ({ ...c, x: 0, width: 320 })),
        ring: target,
        alt: "Menuen i venstre side med punktet Udforsk grupper under dine grupper.",
        labels: ["Grupper", "Udforsk grupper", "Begivenheder", "Udforsk begivenheder"],
      });
    },
  },
  {
    id: "find-2",
    run: async ({ page, groups }) => {
      await go(page, "/grupper");
      const search = page.getByPlaceholder("Søg efter grupper...");
      // "på Ahornvej" finds just the two demo groups; "Ahornvej" alone also finds a stranger's.
      await search.fill("på Ahornvej");
      const card = page.locator(`a[href="/grupper/${groups.a.slug}"]:not(nav *)`).first();
      await card.waitFor();
      await page.waitForLoadState("networkidle");
      const header = heading(page, "Udforsk grupper");
      await capture(page, "find-2", {
        clip: await around([header, card], [41, 0, 16, 0]).then((c) => ({ ...c, x: 320, width: 932 })),
        ring: search,
        alt: "Udforsk grupper med på Ahornvej skrevet i søgefeltet og de to grupper på Ahornvej som resultater.",
        labels: ["Udforsk grupper", "Søg efter grupper...", "Opret gruppe", GROUP_A, GROUP_B],
      });
    },
  },
  {
    // Both personas are members of group A, so the button to join is shown
    // as it really is to Cecilie on group B, which she is not in.
    id: "find-3",
    as: 2,
    run: async ({ page, groups }) => {
      await go(page, `/grupper/${groups.b.slug}`);
      const join = button(page, "Anmod om adgang");
      const title = heading(page, GROUP_B);
      await capture(page, "find-3", {
        clip: await around([title, join], [70, 0, 42, 0]).then((c) => ({ ...c, x: 320, width: 932 })),
        ring: join,
        alt: "Siden for en privat gruppe, Fællesspisning på Ahornvej, med knappen Anmod om adgang.",
        labels: [GROUP_B, "Privat", "Anmod om adgang"],
      });
    },
  },

  /* 2. Opret en gruppe */
  {
    id: "opret-0",
    run: async ({ page }) => {
      await go(page, "/feed");
      const nav = sidebar(page);
      await capture(page, "opret-0", {
        clip: await around([page.locator("header").first(), link(nav, "Udforsk grupper")], [0, 0, 12, 0]).then((c) => ({ ...c, x: 0, width: 320 })),
        ring: link(nav, "Opret gruppe"), // the + beside Grupper
        alt: "Menuen i venstre side med plusset ud for Grupper.",
        labels: ["Grupper", "+"],
      });
    },
  },
  {
    id: "opret-1",
    run: async ({ page }) => {
      await go(page, "/grupper");
      const create = page.locator("a:not(nav *)").filter({ hasText: "Opret gruppe" }).first(); // the side menu's + has the same name
      const header = heading(page, "Udforsk grupper");
      await capture(page, "opret-1", {
        clip: await around([header, page.getByPlaceholder("Søg efter grupper..."), create], [24, 24, 72, 24]),
        ring: create,
        alt: "Toppen af Udforsk grupper med knappen Opret gruppe øverst til højre.",
        labels: ["Udforsk grupper", "Opret gruppe"],
      });
    },
  },
  {
    id: "opret-2",
    run: async ({ page }) => {
      await go(page, "/grupper/opret");
      const step = page.locator("label").filter({ hasText: "Trin for trin" });
      const title = heading(page, "Opret ny gruppe");
      await capture(page, "opret-2", {
        clip: await around([title, page.getByText("Leder du efter en gruppe")], [16, 24, 24, 24]).then(widen(page, 620)),
        ring: step,
        alt: "Opret ny gruppe: spørgsmålet Hvordan vil du starte? med valgene Hurtig oprettelse og Trin for trin.",
        labels: ["Opret ny gruppe", "Hvordan vil du starte?", "Hurtig oprettelse", "Trin for trin"],
      });
    },
  },
  {
    id: "opret-3",
    run: async ({ page }) => {
      await wizardTo(page, 2);
      await page.getByRole("textbox", { name: /Gruppenavn/ }).fill("Loppemarked på Ahornvej");
      const next = button(page, "Næste");
      await capture(page, "opret-3", {
        clip: await wizardClip(page),
        ring: next,
        alt: "Trin 2 af 8, Navn og billede, med navnet Loppemarked på Ahornvej skrevet ind.",
        labels: ["Navn og billede", "Næste"],
      });
    },
  },
  {
    id: "opret-4",
    run: async ({ page }) => {
      await wizardTo(page, 2);
      await page.getByRole("textbox", { name: /Gruppenavn/ }).fill("Loppemarked på Ahornvej");
      await button(page, "Næste").click();
      await page.getByText("Trin 3 af 8").waitFor();
      const option = (name) => page.locator("label").filter({ has: page.locator("input[type=radio]") }).filter({ hasText: name }).first();
      const choices = [option("Offentlig"), option("Skjult")];
      await capture(page, "opret-4", {
        clip: await wizardClip(page),
        ring: choices,
        alt: "Trin 3 af 8, Synlighed, med valgene Offentlig, Privat og Skjult.",
        labels: ["Synlighed", "Offentlig", "Privat", "Skjult", "Næste"],
      });
    },
  },

  /* 3. Inviter folk. Since 2026-12-12 through Del gruppen: the guide's steps
     carry no pictures until these are taken again (guides.ts), and the app's
     by the runbook. Not yet run against the new menu. */
  {
    id: "inviter-1",
    run: async ({ page, groups }) => {
      await go(page, `/grupper/${groups.a.slug}`);
      const share = button(page, "Del gruppen");
      await capture(page, "inviter-1", {
        clip: await around([heading(page, GROUP_A), share], [24, 0, 70, 0]).then((c) => ({ ...c, x: 320, width: 932 })),
        ring: share,
        alt: "Toppen af gruppen Haveklubben på Ahornvej med knappen Del.",
        labels: [GROUP_A, "Del"],
      });
    },
  },
  {
    id: "inviter-2",
    run: async ({ page, groups }) => {
      await go(page, `/grupper/${groups.a.slug}`);
      await button(page, "Del gruppen").click();
      await page.getByRole("menuitem", { name: "Inviter til gruppen" }).click();
      const dialog = page.getByRole("dialog");
      const make = button(dialog, "Opret link");
      await make.waitFor();
      await capture(page, "inviter-2", {
        clip: await around([dialog], 0),
        ring: make,
        alt: "Vinduet Inviter til gruppen med knappen Opret link under Åbent invitationslink.",
        labels: ["Inviter til gruppen", "Åbent invitationslink", "Opret link"],
      });
    },
  },
  {
    id: "inviter-3",
    allowWrites: true,
    run: async ({ page, groups, session }) => {
      await go(page, `/grupper/${groups.a.slug}`);
      await button(page, "Del gruppen").click();
      await page.getByRole("menuitem", { name: "Inviter til gruppen" }).click();
      const dialog = page.getByRole("dialog");
      // A link that was there before the run is somebody's: leave it, and stop (the shot needs "Opret link").
      const before = await api("GET", `/groups/${groups.a.slug}/invite-link`, { token: session.token });
      if (before?.data) throw new Error(`"${groups.a.name}" already has an invitation link: delete it first, or retake inviter-3 later`);
      try {
        await button(dialog, "Opret link").click();
        const copy = button(dialog, "Kopiér");
        await copy.waitFor();
        // "Opret link" copies at once and the button says "Kopieret!" for a moment: shoot it as it stays.
        await dialog.getByText("Kopiér", { exact: true }).waitFor();
        await capture(page, "inviter-3", {
          clip: await around([dialog], 0),
          ring: copy,
          alt: "Vinduet Inviter til gruppen, efter linket er oprettet, med knapperne Kopiér og QR-kode.",
          hideLinks: true,
          labels: ["Inviter til gruppen", "Åbent invitationslink", "Kopiér", "QR-kode"],
        });
      } finally {
        await deleteGroupInviteLink(groups.a, session);
      }
    },
  },

  /* 4. Opret en begivenhed */
  {
    id: "begivenhed-0",
    run: async ({ page }) => {
      await go(page, "/feed");
      const nav = sidebar(page);
      await capture(page, "begivenhed-0", {
        clip: await around([page.locator("header").first(), link(nav, "Udforsk begivenheder")], [0, 0, 12, 0]).then((c) => ({ ...c, x: 0, width: 320 })),
        ring: link(nav, "Opret begivenhed"), // the + beside Begivenheder
        alt: "Menuen i venstre side med plusset ud for Begivenheder.",
        labels: ["Begivenheder", "+"],
      });
    },
  },
  {
    id: "begivenhed-2",
    run: async ({ page }) => {
      await go(page, "/begivenheder");
      const create = page.locator("a:not(nav *)").filter({ hasText: "Opret begivenhed" }).first(); // not the side menu's +
      await capture(page, "begivenhed-2", {
        clip: await around([heading(page, "Udforsk begivenheder"), create, page.getByText("Tidligere", { exact: true })], [41, 0, 24, 0]).then((c) => ({ ...c, x: 320, width: 932 })),
        ring: create,
        alt: "Toppen af Udforsk begivenheder med knappen Opret begivenhed øverst til højre.",
        labels: ["Udforsk begivenheder", "Opret begivenhed", "Kommende", "Tidligere"],
      });
    },
  },
  {
    id: "begivenhed-3",
    run: async ({ page, groups }) => {
      await go(page, `/grupper/${groups.a.slug}/begivenheder`);
      const create = link(page, "Opret");
      await capture(page, "begivenhed-3", {
        clip: await around([heading(page, GROUP_A), create], [24, 0, 20, 0]).then((c) => ({ ...c, x: 320, width: 932 })),
        ring: create,
        alt: "Fanen Begivenheder i gruppen Haveklubben på Ahornvej med knappen Opret.",
        labels: [GROUP_A, "Begivenheder", "Opret"],
      });
    },
  },
  {
    id: "begivenhed-4",
    run: async ({ page, groups }) => {
      await go(page, `/grupper/${groups.a.slug}/begivenheder`);
      await link(page, "Opret").click();
      await page.waitForLoadState("networkidle");
      const name = page.getByPlaceholder("Hvad hedder begivenheden?");
      await name.fill("Fællesspisning i haven");
      const type = page.getByText("Begivenhedstype").locator("xpath=..").locator("xpath=following-sibling::*[1]");
      await capture(page, "begivenhed-4", {
        clip: await around([heading(page, "Opret begivenhed"), type, page.getByText(/^Arrangør/).filter({ visible: true }).first()], [16, 0, 50, 0]).then((c) => ({ ...c, x: 440, width: 692 })),
        ring: type,
        alt: "Formularen Opret begivenhed med navnet Fællesspisning i haven og valget Begivenhedstype: Personlig eller Gruppebegivenhed.",
        labels: ["Opret begivenhed", "Navn", "Begivenhedstype", "Personlig", "Gruppebegivenhed"],
      });
    },
  },
  {
    id: "begivenhed-5",
    run: async ({ page, groups }) => {
      await go(page, `/grupper/${groups.a.slug}/begivenheder`);
      await link(page, "Opret").click();
      await page.waitForLoadState("networkidle");
      await page.getByPlaceholder("Hvad hedder begivenheden?").fill("Fællesspisning i haven");
      const submit = page.locator("main").getByRole("button", { name: "Opret begivenhed", exact: true });
      await submit.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy(0, 200));
      await capture(page, "begivenhed-5", {
        clip: await around([submit], [260, 0, 24, 0]).then((c) => ({ ...c, x: 440, width: 692 })),
        ring: submit,
        alt: "Bunden af formularen Opret begivenhed med knappen Opret begivenhed.",
        labels: ["Opret begivenhed"],
      });
    },
  },

  /* 5. Start en gruppebesked */
  {
    id: "besked-1",
    run: async ({ page }) => {
      await go(page, "/beskeder");
      const add = link(page, "Ny besked");
      await capture(page, "besked-1", {
        // The list holds only the demo world's conversations (see demoOnly), so its first row may show.
        clip: { x: 0, y: 56, width: 417, height: 230 },
        ring: add,
        alt: "Toppen af Beskeder med Ny besked øverst til højre.",
        labels: ["Beskeder", "Ny besked", "Søg i beskeder", "Alle", "Ulæste"],
      });
    },
  },
  {
    id: "besked-2",
    run: async ({ page }) => {
      await go(page, "/beskeder/ny");
      const to = page.getByPlaceholder("Søg efter en person…");
      await to.fill("Cecilie Bach");
      // The suggestions name the groups Mette shares with her, test groups among them: never shot.
      await page.getByRole("option").filter({ hasText: "Cecilie Bach" }).first().click();
      await page.waitForTimeout(800);
      // Picking somebody you have written with opens that thread under Til: kept out of the crop.
      // The field: the bordered box around the "Cecilie Bach" chip (the input itself is gone once somebody is picked).
      const chip = page.locator("span.rounded-full").filter({ hasText: "Cecilie Bach" }).first();
      const field = chip.locator("xpath=ancestor::div[contains(@class,'border')][1]");
      await capture(page, "besked-2", {
        clip: { x: 417, y: 56, width: 851, height: 106 },
        ring: field,
        alt: "Ny besked med Cecilie Bach valgt i feltet Til.",
        labels: ["Til", "Cecilie Bach"],
      });
    },
  },
  {
    id: "besked-3",
    run: async ({ page }) => {
      await go(page, "/beskeder/ny");
      await page.getByPlaceholder("Samtalens navn (valgfrit)").fill("Loppemarked");
      const create = button(page, "Opret og inviter");
      await capture(page, "besked-3", {
        clip: await around([create], [0, 0, 18, 0]).then((c) => ({ x: 417, y: 56, width: 851, height: c.y + c.height - 56 })),
        ring: create,
        alt: "Ny besked uden modtager, med kortet Vil du skrive med nogen der ikke er på Theta endnu? og navnet Loppemarked skrevet ind.",
        labels: ["Til", "Vil du skrive med nogen der ikke er på Theta endnu?", "Samtalens navn (valgfrit)", "Opret og inviter"],
      });
    },
  },
  {
    // Makes one conversation (the real flow), then switches its link off and
    // leaves it, so it is gone from Mette's list afterwards.
    id: "besked-4",
    allowWrites: true,
    run: async ({ page, session }) => {
      // Every conversation this shot makes, from the API's own answers: the
      // dialog opens over /beskeder/ny, so the address does not say which.
      const made = [];
      page.on("response", async (res) => {
        if (res.request().method() === "POST" && new URL(res.url()).pathname === "/api/v1/conversations" && res.ok()) {
          made.push((await res.json()).data.id);
        }
      });
      try {
        await go(page, "/beskeder/ny");
        await page.getByPlaceholder("Samtalens navn (valgfrit)").fill("Loppemarked");
        await button(page, "Opret og inviter").click();
        const dialog = page.getByRole("dialog").filter({ hasText: "Del et link" });
        const copy = button(dialog, "Kopiér");
        await copy.waitFor();
        await dialog.getByText("Hent QR-kode").waitFor(); // under the QR code, so the dialog has its full height
        await page.waitForTimeout(600); // and has finished opening
        await capture(page, "besked-4", {
          // The dialog's own box is only its scrolling part: frame its heading down to "Gå til samtalen".
          clip: await around([page.getByText("Tilføj deltagere", { exact: true }).filter({ visible: true }).first(), button(dialog, "Gå til samtalen")], [34, 30, 24, 30]),
          ring: copy,
          alt: "Vinduet Tilføj deltagere med Del et link: linket til samtalen, Kopiér, Del linket og QR-koden.",
          hideLinks: true,
          labels: ["Tilføj deltagere", "Del et link", "Kopiér", "Del linket", "Hent QR-kode", "Gå til samtalen"],
        });
        await page.keyboard.press("Escape");
      } finally {
        await page.waitForTimeout(500);
        for (const id of made) {
          await api("DELETE", `/conversations/${id}/invite-link`, { token: session.token }).catch((e) => console.warn(`  ${e.message}`));
          await api("POST", `/conversations/${id}/leave`, { token: session.token }).catch((e) => console.warn(`  ${e.message}`));
        }
        console.log(`  made and left conversation(s) ${made.join(", ") || "none"}`);
      }
    },
  },

  /* 6. Start gruppens chat */
  {
    id: "chat-1",
    run: async ({ page, groups }) => {
      await go(page, `/grupper/${groups.a.slug}`);
      const admin = link(page.getByRole("navigation", { name: "Gruppens sider" }), "Admin");
      await capture(page, "chat-1", {
        clip: await around([heading(page, GROUP_A), admin], [24, 25, 16, 25]).then((c) => ({ ...c, x: 320, width: 932 })),
        ring: admin,
        alt: "Toppen af gruppen Haveklubben på Ahornvej med fanen Admin yderst til højre i fanerne.",
        labels: [GROUP_A, "Opslag", "Om", "Begivenheder", "Medlemmer", "Admin"],
      });
    },
  },
  {
    id: "chat-2",
    run: async ({ page, groups }) => {
      await go(page, `/grupper/${groups.a.slug}/admin/gruppechat`);
      const toggle = page.getByRole("switch").first();
      await capture(page, "chat-2", {
        // The admin menu down to its own "Gruppechat", and the page with the switch.
        clip: { x: 16, y: 56, width: 1236, height: 560 },
        ring: toggle,
        alt: "Gruppens administration, siden Gruppechat, med kontakten til at slå gruppechatten til.",
        labels: ["Administration", "Gruppechat"],
      });
    },
  },
  {
    id: "chat-3",
    run: async ({ page, groups }) => {
      await go(page, `/grupper/${groups.a.slug}/admin/gruppechat`);
      await page.getByRole("switch").first().click();
      const dialog = page.getByRole("dialog");
      const yes = button(dialog, "Slå til");
      await yes.waitFor();
      await capture(page, "chat-3", {
        clip: await around([dialog], 0),
        ring: yes,
        alt: "Spørgsmålet Slå gruppechat til? med knappen Slå til.",
        labels: ["Slå gruppechat til?", "Slå til"],
      });
      // Cancel (the dialog has only ✕): the chat stays off, and the write would be aborted anyway.
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    },
  },
  {
    id: "chat-4",
    run: async ({ page, groups }) => {
      await go(page, `/grupper/${groups.b.slug}/admin/gruppechat`);
      const last = page.getByRole("switch").last();
      await capture(page, "chat-4", {
        clip: await around([last], [0, 0, 32, 0]).then((c) => ({ x: 16, y: 56, width: 1236, height: Math.max(560, c.y + c.height - 56) })),
        ring: null,
        alt: "Siden Gruppechat for Fællesspisning på Ahornvej med chatten slået til og de to kontakter for deling af opslag og begivenheder.",
        labels: ["Gruppechat", "Opslag og begivenheder i gruppechatten", "Del alle nye opslag i gruppechatten", "Del alle nye begivenheder i gruppechatten"],
      });
    },
  },

  /* 7. Sådan bliver du verificeret */
  {
    id: "verificer-1",
    unverified: true,
    run: async ({ page }) => {
      await go(page, "/indstillinger/konto");
      const nav = page.getByRole("navigation").filter({ hasText: "Verificering" }).first();
      const item = link(nav, "Verificering");
      await capture(page, "verificer-1", {
        clip: await around([nav], [16, 16, 16, 16]),
        ring: item,
        alt: "Menuen Indstillinger med punktet Verificering.",
        labels: ["Indstillinger", "Konto", "Verificering"],
      });
    },
  },
  {
    id: "verificer-2",
    unverified: true,
    run: async ({ page }) => {
      await go(page, "/indstillinger/verificering");
      const mitid = page.locator("main :is(a, button):not(nav *)").filter({ hasText: "Verificér" }).first();
      await mitid.waitFor();
      const title = heading(page, "Verificering");
      await capture(page, "verificer-2", {
        clip: await around([title, mitid], [16, 0, 40, 0]).then((c) => ({ ...c, x: 336, width: 800 })),
        ring: mitid,
        alt: "Siden Verificering for en bruger, der ikke er verificeret endnu, med knappen til MitID.",
        labels: ["Verificering", "MitID-identitetsverificering", "Ikke verificeret endnu", "Verificér"],
      });
    },
  },
];

/** A clip at least `min` css px wide, kept on the page. */
function widen(page, min) {
  return (c) => {
    if (c.width >= min) return c;
    const x = Math.max(0, Math.min(VIEWPORT.width - min, Math.round(c.x - (min - c.width) / 2)));
    return { ...c, x, width: min };
  };
}

/** The step-by-step group wizard, on to step `n` (2: Navn og billede). Nothing is sent. */
async function wizardTo(page, n) {
  await go(page, "/grupper/opret");
  await page.locator("label").filter({ hasText: "Trin for trin" }).click();
  await page.getByText("Hvad beskriver bedst den gruppe").waitFor();
  await page.locator("label").filter({ hasText: "Et lokalfællesskab" }).click();
  await button(page, "Næste").click();
  await page.getByText(`Trin ${n} af 8`).waitFor();
}

/**
 * The wizard's card, from "Trin n af 8" down to Næste. A step can be taller
 * than the window, so the page is scrolled to put the card's top under the
 * sticky header first.
 */
async function wizardClip(page) {
  const top = page.getByText(/^Trin \d af 8$/);
  const y = (await boxOf(top)).y;
  await page.evaluate((dy) => window.scrollBy(0, dy), y - 80);
  await page.waitForTimeout(300);
  return around([top, button(page, "Næste")], [21, 0, 22, 0]).then((c) => ({ ...c, x: 342, width: 888 }));
}

/**
 * Delete group A's open invitation link again, as "Slet" on Administration ›
 * Invitationer does (`DELETE /invite-links/{id}`), and check that none is left.
 */
async function deleteGroupInviteLink(group, session) {
  const token = session.token;
  const current = await api("GET", `/groups/${group.slug}/invite-link`, { token });
  if (current?.data) await api("DELETE", `/invite-links/${current.data.id}`, { token });
  const left = await api("GET", `/groups/${group.slug}/invite-link`, { token });
  if (left?.data) throw new Error(`"${group.name}" still has an invitation link (id ${left.data.id}): delete it by hand`);
}

/* ---------------------------------------------------------------- main */

const wanted = process.argv.slice(2);
const shots = wanted.length ? SHOTS.filter((s) => wanted.includes(s.id)) : SHOTS;
const unknown = wanted.filter((id) => !SHOTS.some((s) => s.id === id));
if (unknown.length) {
  console.error(`Unknown ids: ${unknown.join(", ")}. Known: ${SHOTS.map((s) => s.id).join(", ")}`);
  process.exit(1);
}

await fs.mkdir(IMAGE_DIR, { recursive: true });
await fs.mkdir(path.dirname(JSON_FILE), { recursive: true });

const sessions = { 1: await signIn(PERSONA_1) };
if (shots.some((s) => s.as === 2)) {
  if (!PERSONA_2.login) throw new Error("THETA_EMAIL_2 is needed for find-3");
  sessions[2] = await signIn(PERSONA_2);
}

const browser = await chromium.launch();
let failed = 0;
try {
  const mine = await api("GET", "/groups?member=me&limit=100", { token: sessions[1].token });
  const byName = (name) => {
    const g = mine.data.find((x) => x.name === name);
    if (!g) throw new Error(`${PERSONA_1.login} is not in a group called "${name}": set up the demo world first`);
    return g;
  };
  const groups = { a: byName(GROUP_A), b: byName(GROUP_B) };
  converter = await (await browser.newContext()).newPage();

  for (const shot of shots) {
    console.log(shot.id);
    const session = shot.as === 0 ? null : sessions[shot.as ?? 1];
    const ctx = await newContext(browser, session, shot);
    const page = await ctx.newPage();
    try {
      await shot.run({ page, groups, session });
    } catch (e) {
      failed++;
      console.error(`  FAILED: ${e.message.split("\n")[0]}`);
      const where = path.join(os.tmpdir(), `guide-${shot.id}.failed.png`);
      await page.screenshot({ path: where }).catch(() => {});
      console.error(`  the page as it was: ${where}`);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  // Sign out again: each run would otherwise leave two sessions behind.
  for (const s of Object.values(sessions)) await api("DELETE", "/sessions/current", { token: s.token }).catch(() => {});
}

// Keep the entries of shots not retaken; write in the order of SHOTS.
const before = await fs.readFile(JSON_FILE, "utf8").then(JSON.parse).catch(() => ({}));
const merged = {};
for (const { id } of SHOTS) if (results[id] || before[id]) merged[id] = results[id] || before[id];
await fs.writeFile(JSON_FILE, `${JSON.stringify(merged, null, 2)}\n`);
console.log(`${Object.keys(results).length} shots, ${failed} failed → ${path.relative(ROOT, JSON_FILE)}`);
process.exit(failed ? 1 : 0);
