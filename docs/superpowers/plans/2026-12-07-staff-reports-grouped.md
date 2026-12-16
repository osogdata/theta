# Staff reports grouped by post Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/admin/reports` shows one card per reported post or comment, with its reports, its pictures and a state filter that starts on Åbne.

**Architecture:** The backend's `GET /admin/content-reports` changes from one row per report to one item per post, filtered by a `state` query and paged by the newest report. Pictures are read past RLS by a new staff-only SECURITY DEFINER function and served as signed attachments. The page renders the items with the group queue's thumbnail and lightbox parts.

**Tech Stack:** Fastify + Drizzle + Postgres (backend), Next.js + TanStack Query (next-app), vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-staff-reports-grouped-design.md`

## Global Constraints

- Filter values and labels: `open` Åbne, `hidden` Skjult, `deleted` Slettet, `dismissed` Afvist, `all` Alle. Default `open`.
- No copy of pictures is stored anywhere. Live attachments only; none once the post is gone.
- A report about the reader's own content is never listed to them.
- An anonymous post's author is never served (OSO-1663), as today.
- No em dashes in any text written (copy, comments, PR, changelog body); the changelog format's own dash is allowed.
- Stage files explicitly; never `git add <dir>` or `-A`.
- Run `node scripts/a11y/check.mjs aa` and `node scripts/a11y/check.mjs house` before pushing; PR uses the template's a11y checklist.
- Backend tests: `TEST_PG_PORT=5437`.

## Review Focus

1. A post reported again after an earlier report was dismissed: the item is `open` and the card lists the dismissed report too.
2. A Theta-hidden or group-hidden post: staff still see its pictures.
3. A post whose group was deleted, or the post deleted: the item lists, with the text copy and no attachments, and nothing errors.
4. A video attachment or one still processing: only `ready` attachments are served; a video shows its poster thumbnail.
5. Paging with a filter: a cursor from `state=open` is refused under `state=all` (fingerprint includes the state).

Each has a test in Task 2 (1, 3, 4, 5) or Task 1 (2).

---

### Task 1: Staff-only attachment read

**Files:**
- Create: `backend/drizzle/NNNN_staff_post_attachments.sql` (NNNN = the next free number on origin/main at execution time; PR #144 takes 0183, so if it has merged use 0184, else 0183 and renumber on rebase), plus `_journal.json` entry and `pnpm db:snapshot`
- Modify: `backend/src/data/content-reports.ts` (add `staffAttachmentsFor`)
- Test: `backend/test/api-v1-staff-content-report-queue.test.ts` (new; same setup as `api-v1-staff-content-report-actions.test.ts`: staff with no seat, private group)

**Interfaces:**
- Produces: SQL `app_staff_post_attachments(p_post_ids bigint[])` returning the columns `attachmentsFor` (`data/content.ts:2204`) selects, `uploads.status = 'ready'` only, ordered by post id and position, gated on `app_is_platform_admin()`, `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `REVOKE ... FROM PUBLIC`, `GRANT EXECUTE ... TO theta_app`. Pattern: `app_staff_post_states` in `drizzle/0182`.
- Produces: `staffAttachmentsFor(ctx: DataContext, postIds: readonly number[]): Promise<Map<number, AttachmentRow[]>>`; empty map for a non-admin.

- [ ] **Step 1: Write the failing tests** in the new file:
  - `"reads a private group's pictures for staff with no seat, hidden by Theta or not"`: post with 2 uploads (`createUpload` + `attachUpload` from `groups-factories.ts`), staff-hide it via `POST /admin/content-reports/:id/hide`; `staffAttachmentsFor` as staff returns both, in position order.
  - `"reads nothing for a group admin"`: same call as the group admin returns an empty map.
- [ ] **Step 2: Run** `cd backend && TEST_PG_PORT=5437 pnpm vitest run test/api-v1-staff-content-report-queue.test.ts`. Expected: FAIL (function missing).
- [ ] **Step 3: Write the migration and `staffAttachmentsFor`**, then `pnpm db:snapshot`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** the migration, journal, snapshot, `content-reports.ts` and the test.

### Task 2: Grouped staff queue API

**Files:**
- Modify: `backend/src/data/content-reports.ts` (replace `listReportsPage` with `listReportedContentPage`)
- Modify: `backend/src/schemas/content-reports.ts` (add `AdminReportedContentSchema`, `ReportedContentStateSchema`)
- Modify: `backend/src/routes/v1/content-reports.ts` (GET route; `serialize` split so both the item and the verdict answer reuse it)
- Modify: `backend/test/api-v1-illegal-content-reports.test.ts` (the listing tests read `items[].reports[]`)
- Regenerate: `backend/openapi.json`, `packages/api-client/src/schema.d.ts`
- Test: `backend/test/api-v1-staff-content-report-queue.test.ts`

**Interfaces:**
- Consumes: `staffAttachmentsFor` (Task 1); `serializeAttachment(row, false)` from `modules/content/serialize.ts` (always signed).
- Produces: `GET /admin/content-reports?state=open|hidden|deleted|dismissed|all&cursor=&limit=`, default `open`, `collection` of `AdminReportedContent` (meta id), paged on `(lastReportedAt DESC, postId DESC)`; cursor fingerprint `cursorFingerprint("staffReportedContent:" + state, viewerId)`.
- Produces: `AdminReportedContent = { postId, kind, permalink, group: {id, name}, author: UserSummary | null, contentState (as today), snapshot (from the newest report that has one) | null, attachments: Attachment[], state: "open"|"hidden"|"deleted"|"dismissed", lastReportedAt, reports: Array<{ id, reportedBy, category, text, createdAt, status, outcome, note, handledAt }> }`, reports newest first.
- Item state rule: `open` if any report pending; else the closed report with the newest `handled_at`: its `outcome` (`hidden`/`deleted`) or `dismissed`.
- The verdict routes keep their paths and their `AdminContentReport` answer.

- [ ] **Step 1: Write the failing tests:**
  - `"groups three reports of one post into one item, newest report first"`: 3 reporters on one post, 1 on another; `?state=open` returns 2 items, the first with `reports.length === 3`.
  - `"starts on the open ones and filters by what closed them"`: one hidden, one deleted, one dismissed, one open; default returns only the open one; each `state=` returns its one; `all` returns 4.
  - `"is open again when reported after a dismissal, and keeps the dismissed report"` (Review Focus 1).
  - `"serves the pictures signed, ready ones only, and none once the post is deleted"`: one ready image, one upload with `status = 'processing'`; `attachments.length === 1` and its URL carries `sig=`; after delete, `attachments` is `[]` and `snapshot` is still there (Review Focus 3, 4).
  - `"lists a report whose group was deleted"`: delete the group with `admin` SQL; the item lists with `contentState: "gone"`.
  - `"refuses a cursor from another filter"`: page 1 of `state=all&limit=1`, its cursor under `state=open` is a 400 (Review Focus 5).
  - `"never lists the reader's own content"`: as today's test, against the new shape.
- [ ] **Step 2: Run** the queue test file. Expected: FAIL.
- [ ] **Step 3: Implement** `listReportedContentPage(ctx, { state, limit, after }): Promise<{ items: Array<{ postId: number; lastReportedAt: Date; state: ReportedContentState; reports: ContentReportRow[] }>; hasMore: boolean; last: CursorPosition | null }>`: one grouped query over `content_reports` (excluding the reader's own) for the page of post ids and their state, then one read of all reports for those post ids. Then the route and schema.
- [ ] **Step 4: Run** the queue file and `api-v1-illegal-content-reports.test.ts`, `api-v1-staff-content-report-actions.test.ts`, `api-v1.test.ts`. Expected: PASS. Then `pnpm openapi` (or the repo's dump script) and the api-client generate, and check `git diff --stat` shows only the content-report schemas changed.
- [ ] **Step 5: Commit.**

### Task 3: The page

**Files:**
- Modify: `next-app/lib/api/contentReports.ts` (`getStaffReportedContent(state, cursor)`, types `AdminReportedContent`, `ReportedContentState`)
- Modify: `next-app/app/admin/reports/page.tsx` (`ContentReports` takes the filter; drop `ContentReportHead`)
- Modify: `next-app/app/admin/reports/ContentReportVerdict.tsx` → takes `item: AdminReportedContent`; acts with the id of the newest pending report (Skjul/Slet/Afvis) or the newest report (Vis igen)
- Create: `next-app/app/admin/reports/ReportedContentCard.tsx` (preview, pictures, reports list, verdict)
- Modify: `next-app/lib/i18n/messages/staffVerdicts.ts` (filter labels, "{n} anmeldelser", Vis mere/Vis mindre, empty text per filter), `kl` pending as today
- Create: `next-app/app/om/changelog/2026-12-07-staff-reports-grouped.json`
- Test: `next-app/app/admin/reports/__tests__/page.test.tsx`

**Interfaces:**
- Consumes: Task 2's `GET /admin/content-reports`.
- Filter kept in the URL as `?fane=` (`null` for `open`), the same pattern as `ModerationQueue` (`moderationTab`); button row copied from `ModerationQueue.tsx:211-227` (`aria-pressed`, `CHOSEN_FILL`, forced-colours edge). Query key `[...STAFF_CONTENT_REPORTS_KEY, "list", state]`.
- Pictures: `readyAttachments(mediaAttachments(item.attachments))`, 64 px `LightboxThumb` buttons opening `ImageLightbox`, alt texts listed, `AttachedFiles` for files: the same parts and labels as `ModerationQueue.tsx:562-676`.
- Text: snapshot body clamped to 6 lines (`line-clamp-6`) with a "Vis mere"/"Vis mindre" button (`aria-expanded`) shown only when it overflows.
- Reports list: per report the reporter, category, `TimeAgo`, their words, and a closed chip for closed ones.
- "Suspendér eller udeluk forfatteren" from PR #144 stays on the card if that PR has merged; otherwise nothing to do.

- [ ] **Step 1: Write the failing tests** (update the MSW handlers to the new shape):
  - `"shows one card per post with every report on it"`: an item with 2 reports shows "2 anmeldelser" and both reporters.
  - `"starts on Åbne and switches to Afvist"`: first request has `state=open`; clicking Afvist requests `state=dismissed` and shows its item.
  - `"shows the pictures as buttons that open the viewer"`: an item with 2 images has buttons "Vis billede 1 af 2" etc.; clicking opens the lightbox dialog.
  - Update `"hides a reported comment as Theta's..."` and `"dismisses a report..."` to the item shape; the POST goes to the newest pending report's id.
- [ ] **Step 2: Run** `cd next-app && pnpm vitest run app/admin/reports`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same, `pnpm typecheck`, `node scripts/a11y/check.mjs aa`, `node scripts/a11y/check.mjs house`. Expected: all pass.
- [ ] **Step 5: Commit**, push, open the PR with the a11y checklist; check it in a browser against a local stack with a picture post before reporting done.
