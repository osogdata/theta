import type { Metadata } from "next";
import { thetaServerApi } from "@/lib/api/theta-server";
import { THETA_TIME_ZONE, formatFullDate, formatTime } from "@/lib/dates";
import { getLocale } from "@/lib/i18n/server";
import type { Locale } from "@/lib/i18n/core";
import fmt from "@/lib/i18n/messages/format";
import m from "@/lib/i18n/messages/events";
import about from "@/lib/i18n/messages/about";
import signup from "@/lib/i18n/messages/eventSignup";
import { loadEmojiCatalog } from "@/lib/standard-emojis";

/**
 * THE CARD AN EVENT LINK MAKES WHEN IT IS SHARED — OSO-394
 *
 * The page now offers a share button, so the first thing that button does is
 * put this URL somewhere it will be UNFURLED — a Messenger thread, an SMS, a
 * social media group. Every one of those scrapers was falling back to the root
 * layout's metadata and drawing the platform's generic card, "Theta / Find dit
 * fællesskab": a link to an event named the event nowhere.
 *
 * WHY THIS FILE EXISTS AT ALL. `generateMetadata` runs on the server and the
 * route was `"use client"` top to bottom, so there was nowhere to put it. The
 * screen is unchanged — it moved to `EventDetailClient.tsx`, keeping all of
 * its data fetching — and this is a metadata shell around it. Nothing is
 * server-fetched for the RENDER; the read below feeds the preview only. That
 * is the same split `app/invitationer/link/[token]/page.tsx` made for OSO-456.
 *
 * THE PRIVACY RULE IS THE ROUTE'S OWN 404, and nothing is re-decided here.
 * `GET /events/{id}` is VIEWER_SCOPED: an anonymous scraper is served exactly
 * the events `eventVisible(..., null)` admits and a 404 for everything else,
 * which is the same predicate `Event.isPubliclyVisible` reports. So a private
 * event's card falls back to the generic one because the API refused to
 * describe it, not because this file guessed at `isPrivate` — the hand-written
 * branch `app/grupper/[slug]/(diskussion)/page.tsx` needs only because a group's own
 * document names its privacy level and is served either way.
 *
 * THE COOKIE IS FORWARDED, as `thetaServerApi()` always does (§5.4), so a
 * MEMBER following a link to a private event still gets a real title in the
 * browser tab. A scraper carries no cookie and is therefore the anonymous
 * viewer, which is exactly the principal the fallback is for.
 *
 * WHAT THE CARD SAYS: the title, then date, time and place — the three things
 * somebody deciding whether to click actually wants. The description is NOT
 * the event's own `description` field: that is free prose, often empty, and a
 * preview that says "Kom og vær med :)" tells a reader less than a date does.
 *
 * NO `opengraph-image.tsx` for events. The picture is the event's cover —
 * served to anybody who may open the event, which is who this card is for —
 * and, with none, the root image, named explicitly because declaring
 * `openGraph` in a segment REPLACES the resolved parent object wholesale —
 * Next re-adds images only from that segment's OWN static image file — so
 * omitting `images` here would drop the root card and unfurl a title with no
 * picture at all.
 *
 * THE SIGN-UP PAGE (`/begivenheder/{id}/tilmeld`, OSO-785) is the same card
 * with "Tilmeld dig" in front of the date: it is the link an organizer passes
 * on to people who should sign up.
 */
const generic = (locale: Locale): Metadata => ({
  /**
   * AND A TAB TITLE, which the `openGraph` block below does NOT supply.
   *
   * This route used to call `useTitle("Begivenhed")` on the client, so the tab
   * said "Begivenhed | Theta" whatever happened; `generateMetadata` replaced
   * it, and a metadata object with no `title` falls through to the root
   * layout's default — "Theta" over a fully rendered event page. The SSR read
   * fails for reasons the browser's own fetch does not share (the server
   * reaches `BACKEND_URL` directly rather than through the `/api/v1` rewrite,
   * and a cold start or a blip is enough), so this is a live path, not a
   * theoretical one. A bare string, not `{ absolute }`: the root template
   * appends " | Theta", which is exactly what `useTitle` produced.
   */
  title: m[locale].eventTitle,
  openGraph: {
    title: "Theta",
    description: about.da.tagline,
    siteName: "Theta",
    type: "website",
    images: ["/opengraph-image"],
  },
  twitter: { card: "summary_large_image" },
});

/** "Fredag d. 12. september 2026 kl. 17.00 · Bibliotekssalen" */
function eventSummary(
  event: { startsAt: string; location: string | null },
  locale: Locale,
): string {
  const date = formatFullDate(event.startsAt, locale, THETA_TIME_ZONE);
  const when = fmt[locale].dateAtTime(
    `${date.charAt(0).toUpperCase()}${date.slice(1)}`,
    formatTime(event.startsAt, locale, THETA_TIME_ZONE),
  );
  return event.location ? `${when} · ${event.location}` : when;
}

export async function eventMetadata(
  params: Promise<{ id: string }>,
  { signupPage = false }: { signupPage?: boolean } = {},
): Promise<Metadata> {
  const locale = await getLocale();
  try {
    const { id } = await params;
    const api = await thetaServerApi();
    // A 404 arrives as `error`, not as a throw — the raw transport does not
    // unwrap. Either way the answer is the generic card.
    const { data, error } = await api.http.GET("/events/{id}", {
      params: { path: { id: Number(id) } },
    });
    const event = data?.data;
    if (error || !event) return generic(locale);

    // The card is Danish whoever asks (docs/i18n/README.md, link previews).
    const summary = eventSummary(event, "da");
    const description = signupPage ? `${signup.da.formHeading} · ${summary}` : summary;
    /**
     * `:tada:` → 🎉. `useTitle` ran every title through this and the tab
     * inherited it; `generateMetadata` does not get that for free, and a raw
     * `event.title` printed the shortcode literally in the tab AND on the
     * unfurled card — the surface this file exists to fix.
     *
     * A FAILED CATALOG IMPORT COSTS THE EMOJI, NOT THE CARD (OSO-754): inside
     * this `try`, a rejection threw the event's title, description and image
     * away for `GENERIC`. The raw `:tada:` is the lesser loss.
     */
    const title = await loadEmojiCatalog().then(
      (catalog) => catalog.resolveShortcodes(event.title),
      () => event.title
    );
    return {
      title,
      openGraph: {
        title,
        description,
        siteName: "Theta",
        type: "website",
        images: [event.coverUrl ?? "/opengraph-image"],
      },
      twitter: { card: "summary_large_image" },
    };
  } catch {
    return generic(locale);
  }
}

