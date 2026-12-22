# Search maintenance

Run from `backend/` after migration 0226 commits. It creates the corpus with nullable `search_documents.group_ids` arrays and installs the write triggers. Use `DATABASE_ADMIN_URL` with full source visibility, not the viewer role. The default `legacy` provider still maintains the projection. No read mode changes the triggers.

```sh
node tools/search/backfill.ts --batch 500
node tools/search/backfill.ts --audit
# Only if differences need repair:
node tools/search/backfill.ts --repair
node tools/search/backfill.ts --audit
```

Backfill stores no progress in the database. After each commit it prints a `--resume v1:kind:lastId:highId` argument. In `screen`, keep the output or use `tee` to save it. After an interruption copy the latest argument from that run, for example:

```sh
node tools/search/backfill.ts --resume v1:post:350000:900000
```

This skips earlier kinds and resumes strictly after the last committed ID up to the original high-water mark, then processes the remaining kinds. Use a cursor from the same database. Replaying an older cursor is safe; omitting it starts a full pass. Audit and repair always start from the beginning. Audit reads both directions and exits nonzero for differences. Repair re-reads current data under the same transaction locks as triggers. Use READ COMMITTED; a higher isolation level can retain a pre-lock snapshot. Rerun after interruption. Never switch reads with unexplained differences.

Site admins select `legacy`, `shadow` or `corpus` at `/admin/indstillinger`. Changes apply to the next search without restarting the backend. Backfill and audit before serving corpus results. `shadow` serves legacy, sampling 5% of first pages when the process has no comparison running. The independent corpus transaction has a 2s statement timeout. Filter structured logs on `event=search_shadow_compare`. Divide `different` by `match` + `different`; track `timeout` and `error` separately. Compare `legacyMs` and `corpusMs`, overlap, order and `hasMore` by scope and requested types. The counts measure page overlap, not total recall. Independent snapshots can differ during edits. Do not log terms or hits to diagnose mismatches; reproduce with synthetic fixtures.

Before `corpus`, check authorization, relevance, query plans, p50/p95 and trigger costs on representative data. Fuzzy matching is disabled pending those checks. Roll back reads by saving `legacy` in Site settings; leave triggers and old indexes intact. Shadow and legacy share cursors; changing ranking invalidates cursors and updated clients restart at page one.
