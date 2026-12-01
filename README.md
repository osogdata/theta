<p align="center">
  <img src="https://app.theta.dk/opengraph-image" alt="Theta — Find dit fællesskab" width="640">
</p>

# Theta

A social platform for local communities in Denmark. People join groups —
a neighbourhood, a housing association, a shared interest — and inside them
post, comment, react, run events, share files and message each other.

Groups are the unit everything hangs off. A group is public, private or secret,
it can have sub-groups, and that one fact decides what every reader is allowed
to see. Most of the hard parts of this codebase are downstream of getting that
question right in one place instead of forty.

The app is Danish-language. **[app.theta.dk](https://app.theta.dk)** is the
hosted instance, run by Os & Data FMBA; this repository is its source.

## Stack

| | |
|---|---|
| **Frontend** | Next.js (App Router), React, TypeScript, Tailwind, TanStack Query |
| **Backend** | Fastify, TypeScript on `node --experimental-strip-types` |
| **Database** | PostgreSQL, Drizzle ORM, row-level security |
| **Jobs** | pg-boss — the queue is a schema in the same database |
| **Contract** | Zod → OpenAPI → a generated, branded TypeScript client |
| **Mail / push** | nodemailer over SMTP; Web Push (VAPID) and Expo |

No Redis, no separate job runner, no ORM-level cache. One database, one service,
one frontend.

## Principles

These are not aspirations — each one is enforced by something that fails when
it is broken.

**A shape is written down once.** Every request and response body is a Zod
schema in `backend/src/schemas/`. That schema generates `openapi.json`, which
generates `@theta/api-client`, which the frontend compiles against. Rename a
field and the frontend stops building. Four CI gates keep the chain honest;
see [`scripts/ci/`](scripts/ci/).

**Visibility is a database predicate, not a habit.** Who may read what is one
SQL expression in `backend/src/db/visibility.ts`, with row-level security
underneath it as a backstop. A route that does not declare its visibility does
not compile — `defineRoute` requires it, and `tsc` rejects a route that omits
it. This exists because the old system assembled result sets from several
tables and every branch had to *remember* to filter. One of them did not.

**Rows, not encoded strings.** Attachments, polls and anonymity are columns and
tables, not tokens inside a markdown body. Nothing needs parsing back out.

**One door per concern.** One mail transport and one kill switch. One
repository barrel — `test/chokepoint.test.ts` fails if a route reaches past it
into a table. One definition of what a thread is. Where there used to be two of
something, the git history usually explains which one was silently broken.

**Nothing is named after the system we came from.** No `topic`, no
`post_number`, no `cooked`, no `raw`. `/api/v1` is written in the vocabulary of
the product.

**Comments say why.** What the code does is readable from the code. The
comments are for the ruling that was made, the alternative that was rejected,
and the failure that motivated it.

## Layout

```
backend/        Fastify service, Drizzle schema, and jobs
  src/schemas/    Zod — the source of every wire shape
  src/routes/     /api/v1 — the only surface the frontend speaks
  src/data/       the repository chokepoint; all SQL lives here
  src/db/         schema, migrations, RLS, the visibility predicate
  src/modules/    domain logic: content, groups, notifications, mail, uploads
next-app/       the Next.js app
packages/
  api-client/     generated from openapi.json — never edited by hand
scripts/ci/     the four contract gates
docs/           design, i18n and accessibility notes
```

## Getting started

```bash
docker compose up -d                 # Postgres
pnpm install                         # root workspace: next-app + packages/*
cd backend && pnpm install           # backend is its own workspace root
cp .env.example .env                 # dev keys: loopback only, see backend/README.md
pnpm db:migrate
pnpm db:seed                         # made-up people, groups and posts (local only)
pnpm dev                             # :4000
```

```bash
cd next-app && pnpm dev              # :3000
```

That is a laptop; `theta-internal/runbooks/local-laptop.md`
is the step-by-step version for a Mac and an iPhone, written for design work.
For a box of your own with a real hostname and a real
certificate — which is what the cookie, origin, push and MitID paths need in
order to behave the way they will on stage — see
`theta-internal/runbooks/dev-box.md`.

`backend/` is deliberately a separate pnpm workspace root. Sharing one store
put two major versions of vitest in the same place and broke the frontend's
types; the split is load-bearing, not an accident.

## Testing

```bash
cd backend && pnpm test              # the backend suite, against a real Postgres
cd next-app && pnpm test             # component tests
pnpm contract:check                  # the four API contract gates
```

## Issues

Work is tracked in Linear, our internal tracker, and commit messages, PR titles
and code comments cite issues by their `OSO-` number. Those numbers point into
that tracker and are not public; the comment next to a citation says what was
decided. Two things keep those numbers resolvable:

- **[`ogtal/linear-tools`](https://github.com/ogtal/linear-tools)** — a small
  CLI over the Linear API for reading an issue, triaging the queue and writing
  the result back when a PR merges:
  `python3 ~/linear-tools/linear_helpers.py get-issue-full OSO-123`.
- **`theta-internal/linear-archive/`** — every issue, dumped to
  disk. Linear's plan caps issue count, so old issues get deleted to make room
  and the trash empties itself after ~30 days. A number this repo cites but
  Linear no longer knows is looked up here.

## Internal references

Paths written as `theta-internal/…` — design specs, the port's design record,
runbooks, the Linear archive — point into our private `theta-internal`
repository. They are kept so the team can follow the trail behind a decision;
everything needed to build and run the code is in this repository.

## A note on history

This service replaced a Discourse installation with a `theta-groups` plugin.
That plugin is gone from the tree, but comments throughout the codebase cite
paths inside it — `discourse-plugin/app/...` — as the origin of a behaviour or
the reason for a decision. Those citations are historical and still accurate:

```bash
git log --all --diff-filter=D -- discourse-plugin   # find the removing commit
git show <sha>^:discourse-plugin/lib/theta/linear_client.rb
```

Behaviours that were deliberately kept, deliberately changed, or found broken
are explained at the code that embodies the decision. The quirk register that
used to catalogue them centrally is deleted — it described a system that no
longer exists — and its two standing rules are in
[`backend/CONVENTIONS.md`](backend/CONVENTIONS.md) §9.

## Licence

Copyright (C) 2026 Os & Data FMBA.

Theta is free software under the [GNU Affero General Public License](LICENSE),
version 3 or any later version (`AGPL-3.0-or-later`). If you run a modified
version as a network service, the AGPL requires you to offer its source to the
people who use it. Third-party notices are in [NOTICE](NOTICE). The Theta name
and logos are not covered by the licence; see [TRADEMARKS.md](TRADEMARKS.md).

## Contact

- Feedback and questions: [hej@theta.dk](mailto:hej@theta.dk)
- Security issues: [SECURITY.md](SECURITY.md)
- Contributing: we don't accept external contributions yet; see
  [CONTRIBUTING.md](CONTRIBUTING.md)
