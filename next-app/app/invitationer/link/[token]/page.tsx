import type { Metadata } from "next";
import { thetaServerApi } from "@/lib/api/theta-server";
import { getT } from "@/lib/i18n/server";
import m from "@/lib/i18n/messages/invitations";
import { cookedToPlainText } from "@/lib/processCooked";
import InviteLinkClient from "./InviteLinkClient";

/**
 * THE CARD AN INVITATION LINK MAKES WHEN IT IS SHARED — OSO-456, OSO-1556
 *
 * An open invitation link is mostly pasted OFF Theta — into Messenger, into a
 * group chat, into an SMS thread — which is the whole reason it exists.
 * Without metadata of its own every one of those scrapers drew the platform's
 * generic card, naming neither the group nor the fact that it was an
 * invitation. `generateMetadata` needs a server file, which is why the screen
 * itself lives in `InviteLinkClient.tsx`.
 *
 * THE CARD IS THE GROUP'S OWN, FOR EVERY GROUP, SKJULT INCLUDED. OSO-456 drew
 * only the name over the generic picture, on the grounds that the holder may
 * be a stranger and the group secret, so its privacy level and cover were a
 * disclosure the token did not make. The product owner reversed that on
 * 2026-11-18 (OSO-1556): whoever holds the link can join at once and then sees
 * everything, so withholding the card from them protects nothing, and a bare
 * card is what the people asked to share the link would be sharing. Title,
 * the group's own description, and `opengraph-image.tsx` beside this file
 * (cover or tile, name, privacy level, the inviter's face).
 *
 * A REVOKED LINK FALLS BACK TO THE GENERIC CARD, and that is the same rule the
 * page below follows on screen: revoked and never-existed are one 404, and
 * naming the group in a preview would hand back the fact that revoking was
 * meant to take away.
 *
 * THE PICTURE IS THE SEGMENT'S OWN FILE, AND IT HAS TO BE. Declaring
 * `openGraph` here REPLACES the resolved parent object wholesale: Next re-adds
 * images only from this segment's own `opengraph-image` file, so before there
 * was one an `openGraph` without `images` dropped the root picture and
 * unfurled a title-only card. `twitter` names no images either, and so
 * inherits the same picture (`summary_large_image`).
 *
 * AND IT IS NOINDEX, because the URL is itself a live credential. The path
 * segment IS the join token: anyone who can read this address can walk into
 * the group. `public/robots.txt` is `Allow: /`, so without a directive here a
 * crawler that reached one of these links — pasted into a public social media
 * group, forwarded into an indexed forum thread — would put the working token
 * in a search index. The picture's response says the same (`X-Robots-Tag`).
 *
 * This costs the feature nothing. `robots` is a directive to INDEXERS, and the
 * scrapers this whole file exists for — `facebookexternalhit`, `Twitterbot`,
 * Signal, iMessage — fetch a pasted URL to unfurl it and draw the card
 * regardless. Noindex removes the search result, not the preview.
 */
const NOINDEX = { index: false, follow: false } as const;

/** The group's description as one line of text, cut at a word near 200 characters. */
function previewText(html: string | null): string | null {
  const text = cookedToPlainText(html ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= 200) return text || null;
  const cut = text.lastIndexOf(" ", 199);
  return `${text.slice(0, cut > 150 ? cut : 199).trimEnd()}…`;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  try {
    const { token } = await params;
    const api = await thetaServerApi();
    const { data, error } = await api.http.GET("/invite-links/token/{token}", {
      params: { path: { token } },
    });
    // A 404 arrives as `error`, not as a throw — the raw transport does not
    // unwrap. Either way the answer is the generic card. It still carries the
    // noindex: an unresolvable token is one we could not read, not one that is
    // safe to index.
    if (error || !data?.data?.groupName) return { robots: NOINDEX };

    // The tab speaks the reader's language; the card is Danish whoever asks
    // (docs/i18n/README.md, link previews).
    const t = await getT(m);
    const card = m.da.joinTitle(data.data.groupName);
    const description = previewText(data.data.groupDescriptionHtml) ?? m.da.ogDescription;
    return {
      robots: NOINDEX,
      title: { absolute: t.joinTitle(data.data.groupName) },
      description,
      openGraph: { title: card, description, siteName: "Theta", type: "website" },
      twitter: { card: "summary_large_image", title: card, description },
    };
  } catch {
    // Naming nothing else inherits the root layout's metadata, which is the
    // generic card — the right answer for a link we could not resolve.
    return { robots: NOINDEX };
  }
}

export default function InviteLinkPage() {
  return <InviteLinkClient />;
}
