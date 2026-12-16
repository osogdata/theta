# /admin/reports: illegal-content reports grouped by post, with pictures and a filter

Short design, 2026-12-07. Agreed with Niels in chat.

## Why

Theta's staff work through the posts and comments reported as illegal content
on `/admin/reports`. Today the list is one row per report: a post three people
reported is three rows, the copy of what was reported is text only (pictures
are in `post_attachments`, not in the copy), and closed reports stay mixed in
with the open ones. Staff should see one card per post or comment, see what
was posted including its pictures, and start on what is still open.

## Goals

- One card per reported post or comment, with every report on it inside the card.
- The preview shows the title and text, with "Vis mere" when the text is long,
  and the pictures and videos as thumbnails that open the existing lightbox,
  with their descriptions (alt text).
- A filter: Åbne, Skjult, Slettet, Afvist, Alle. It starts on Åbne.
- Skjul, Slet, Afvis, Vis igen and "Suspendér eller udeluk forfatteren" act on
  the card.

## Non-goals and anti-goals

- No copy of pictures is kept. Pictures show while the post exists; once it is
  deleted, the card shows the text copy as today and no pictures. Theta never
  stores its own copy of material that may be illegal (child sexual material
  must not be kept; it goes to the police).
- The DM reports and group reports sections on the same page are unchanged.
- No count in the admin menu.
- Nothing for the mobile app (the admin pages are web only).

## Constraints

- A site admin holds no seat in a private group, so the pictures are read past
  RLS by a new SECURITY DEFINER function for site admins only, as
  `app_staff_post_states` (drizzle/0182) does for the post's state. Media URLs
  are signed by the existing attachment serializer
  (`modules/content/serialize.ts` `serializeAttachment`).
- A report about the reader's own content is never shown to them (as today).
- The verdict routes already act on the content, not on one report: hide and
  delete close every pending report it covers, dismiss closes the reports on
  that content. They keep taking a report id; the card sends any of its reports'
  ids.

## Approaches

1. **Group on the server (chosen).** `GET /admin/content-reports` returns one
   item per post or comment, filtered by state and paged by the newest report
   on it. Paging and the filter are correct, and the pictures come with the item.
2. Group in the browser from today's flat list. Rejected: a post's reports can
   fall on two pages, and filtering by state would have to load everything.

## The design

- **API.** `GET /admin/content-reports?state=open|hidden|deleted|dismissed|all`
  (default `open`), replacing the flat list (only `/admin/reports` reads it).
  Each item: the post id, kind, group, permalink, author, the content's state
  now, the copy (from its newest report), the live attachments (signed, empty
  once the post is gone), the item's state, and its reports newest first (id,
  reporter, category, text, created at, status, outcome, note, handled at).
  Paged on (newest report DESC, post id DESC).
- **The item's state.** `open` while any report on it is pending. Otherwise it
  takes the newest closed report: `hidden` or `deleted` by its outcome,
  `dismissed` when it was dismissed. (Builder's call, mine.)
- **Page.** The filter is the same row of buttons as the group admins' queue
  (`ModerationQueue`), kept in the URL. The card reuses the thumbnail and
  lightbox parts of the group queue's card. Text over about six lines is cut
  with "Vis mere"/"Vis mindre".
- **Privacy policy.** Unchanged: no new data is stored.
- **Changelog.** An entry for the staff page.

## Left to the builder

Names, file layout, the exact text cut-off, and whether the verdict routes
answer with the grouped item or keep answering with the report (the page
refetches either way).
