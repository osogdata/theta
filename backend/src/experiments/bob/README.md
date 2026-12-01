# Experiment: Bob, the group's feta (`bob`) — backend

The whole picture is in `next-app/experiments/bob/README.md`. Bob lives in the
browser; the backend holds only the switch behind him.

- `GET /groups/{ref}/bob` — `{ granted, enabled }`, for anyone who may see the
  group's content. 200 with `granted: false` for a group without the
  experiment: every group page asks.
- `PUT /groups/{ref}/bob` — `{ enabled }`, the group's admins only, 404 unless
  granted.

## Touch points

- `backend/src/data/group-features.ts` — `"bob"` in `GROUP_FEATURES` (the staff grant) — remove it, and `DELETE FROM group_features WHERE feature = 'bob'`
- `backend/src/db/schema/bob.ts` + `backend/src/db/schema/index.ts` — the `group_bob` table and its re-export — delete / remove the line
- `backend/src/data/bob.ts` + `backend/src/data/index.ts` — its repository and export — delete / remove the line
- `backend/drizzle/0166_group_bob.sql` — the table and its RLS (read like group content, written by the group's admins) — leave it; a NEW migration drops `group_bob`
- `backend/src/routes/v1/index.ts` — registers `bobRoutes` — remove
- `backend/test/experiments/bob/` — its tests — delete
- `backend/openapi.json`, `packages/api-client/src/schema.d.ts` — `GroupBob`, `SetGroupBobBody` and the two routes — regenerate
