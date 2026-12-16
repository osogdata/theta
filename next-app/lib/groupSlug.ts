/**
 * The group a path is ABOUT, or null.
 *
 * The sidebars answered this per row with
 * ``pathname.includes(`/grupper/${slug}`)``, which substring-matches: on
 * `/grupper/laesekredsen-vesterbro` the row for `laesekredsen` matched too and both lit up as
 * the current group (OSO-553). The first segment after `/grupper/` is the whole
 * answer, so it is taken once and compared for equality.
 *
 * RESERVED SEGMENTS ARE NOT GROUPS. `/grupper/opret` and `/grupper/mine` are
 * the two sibling routes of `[slug]`, and `app/grupper/layout.tsx` hands
 * whatever comes back here to `useV1Group`, which is `enabled` for any
 * non-empty string — so "opret" was fetched, and 404'd by construction, on
 * every visit to the create-group page. Nothing broke visibly, which is why it
 * survived: the sidebar simply had no group. It is excluded here because this
 * is now the one place that decides what a group slug in a path is.
 */
export const RESERVED_SEGMENTS: ReadonlySet<string> = new Set(["opret", "mine"]);

export function activeGroupSlug(pathname: string): string | null {
  const segment = pathname.match(/^\/grupper\/([^/]+)/)?.[1];
  return segment && !RESERVED_SEGMENTS.has(segment) ? segment : null;
}

/**
 * THE COMPOSER ROUTES (native-feed spec §3.4): `/grupper/{slug}/skriv` and
 * `/grupper/{slug}/opslag/{id}/rediger` render one form and nothing else — the
 * app opens them in a full-screen native frame, so the site header, the group
 * sidebar and the group header are left out, in a browser too. The layouts
 * and the header ask this rather than each spelling the paths.
 *
 * The share view, `/grupper/{slug}/inviter` (OSO-1555), is one of them for the
 * same reason: one task on one phone screen, signed in (the middleware sends
 * a signed-out visitor to log in).
 */
export function isComposerRoute(pathname: string): boolean {
  return /^\/grupper\/[^/]+\/(skriv|inviter|opslag\/[^/]+\/rediger)\/?$/.test(pathname);
}

/**
 * A group's SHARE VIEW (OSO-1555): its card, its open link and the ways to
 * pass it on. Where the launch page lands every new group, and what the
 * group page's "Inviter folk" card opens.
 */
export function shareViewPath(slug: string): string {
  return `/grupper/${slug}/inviter`;
}
