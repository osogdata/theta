# next-app

The Theta frontend: Next.js App Router, React, TypeScript, Tailwind, TanStack
Query. Danish-language throughout — user-facing strings are written in Danish
in the components, not in a translation layer.

```bash
pnpm dev          # :3000, expects the backend on :4000
pnpm test         # component tests (vitest + testing-library)
pnpm typecheck
pnpm lint
pnpm test:e2e     # playwright, needs a running stage
pnpm ratchets     # see below
```

Install from the **repository root**, not here — `next-app` is a member of the
root pnpm workspace along with `packages/*`, and that is what lets it import
`@theta/api-client` by name.

## One API, generated

The app speaks **`/api/v1`** through **`@theta/api-client`** — a TypeScript
client generated from the backend's Zod schemas. Per-domain fetchers and
TanStack Query hooks wrap it in `lib/api/`.

**One deliberate exception.** Migrated post bodies still carry
`<img src="/uploads/…">`, and `next.config.ts` proxies those to the backend's
surviving `compat-uploads` route. **That one rewrite is load-bearing for old
content** — do not prune it when tidying the proxy table.

The same table also forwards `/user_avatar/*` and `/letter_avatar_proxy/*`, and
those two are NOT load-bearing: both routes were deleted at Step 4
(`backend/src/routes/compat-uploads.ts` enumerates what went with them), so the
rules now cost a proxy hop to reach a 404. Removing them is OSO-618.

Because the client is generated, a backend schema change that breaks this app
breaks `pnpm typecheck` rather than production. That is the point of it.

**The migration is finished.** `lib/legacy-api.ts` (the `/theta/*` fetch
wrapper), `lib/types.ts` (its wire types) and `lib/api/v1-compat.ts` (which
mapped v1 shapes onto legacy ones) are all deleted, and `ratchets.json` keeps
`legacySurfaceAllowlist` empty so nothing reintroduces the old surface. Comments
across `lib/` still cite those files as the origin of a rule — those citations
are historical and still accurate. Those files are in the pre-release history,
which is not public; the team reads one in the private archive
(`osogdata/theta-app-archive`) by finding the deleting commit and taking the
file from its parent:

```bash
git log --all --diff-filter=D -- next-app/lib/legacy-api.ts
git show <sha>^:next-app/lib/legacy-api.ts
```

## Layout

```
app/              routes (App Router). Danish paths: /grupper, /opslag, /begivenheder
components/       shared UI. Check here before writing a new primitive
lib/
  api/            per-domain fetchers and TanStack Query hooks over the client
  hooks/          non-fetching hooks
  backend-url.ts  where the backend is — one constant, one default
e2e/              playwright specs
e2e-port/         playwright specs aimed at the /api/v1 stage
```

## Ratchets

`pnpm ratchets` (`scripts/check-ratchets.mjs`) pins a handful of counts and
fails when one moves the wrong way — dark-mode coverage, raw `<input>`
elements, `window.confirm`, `createPortal`, `fetch` called outside the
wrappers, and any reappearance of the retired `/theta/*` surface. It runs in CI and in the pre-commit hook.

It is not a style rule. Each count is a real inconsistency someone has to fix
eventually; the ratchet only insists that the number keeps moving the right
way. If you need to add one, the fix is usually to use the existing primitive
instead.

## Changelog

User-facing changes get a file in `app/om/changelog/{YYYY-MM-DD}-{ID}.json`,
written in plain Danish. `app/om/page.tsx` reads the directory — do not edit
that page to add an entry. See [CONVENTIONS.md](../AGENTS.md#changelog).
