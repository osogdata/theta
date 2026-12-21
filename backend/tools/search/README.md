# Search maintenance

Run from `backend/` after migration 0226 commits. It converts the old scope rows into nullable `search_documents.group_ids` arrays and preserves checkpoints. Finish the migration before starting maintenance; the old tool reads a table that no longer exists. Use `DATABASE_ADMIN_URL` with full source visibility, not the viewer role. The default `THETA_SEARCH_PROVIDER=legacy` still maintains the projection. No read mode changes the triggers.

```sh
node tools/search/backfill.ts --batch 500
node tools/search/backfill.ts --audit
# Only if differences need repair:
node tools/search/backfill.ts --repair
node tools/search/backfill.ts --audit
```

Backfill resumes from the last committed ID per kind/version; a finished version is a no-op. Audit ignores checkpoints, reads both directions and exits nonzero for differences. Repair re-reads current data under the same transaction locks as triggers. Use READ COMMITTED; a higher isolation level can retain a pre-lock snapshot. Rerun after interruption. Never switch reads with unexplained differences.

Provider changes require restarting or rolling the backend. `shadow` serves legacy, sampling 5% of first pages when the process has no comparison running. The independent corpus transaction has a 2s statement timeout. Filter structured logs on `event=search_shadow_compare`. Divide `different` by `match` + `different`; track `timeout` and `error` separately. Compare `legacyMs` and `corpusMs`, overlap, order and `hasMore` by scope and requested types. The counts measure page overlap, not total recall. Independent snapshots can differ during edits. Do not log terms or hits to diagnose mismatches; reproduce with synthetic fixtures.

Before `corpus`, check authorization, relevance, query plans, p50/p95 and trigger costs on representative data. Fuzzy matching is disabled pending those checks. Roll back reads with `legacy` and restart; leave triggers, checkpoints and old indexes intact. Shadow and legacy share cursors; changing ranking invalidates cursors and updated clients restart at page one.
