<p align="center">
  <img src="https://app.theta.dk/opengraph-image" alt="Theta — Find dit fællesskab" width="640">
</p>

# Theta

**A new digital home for communities and public debate.** Theta is where
associations, local groups, parent groups, patient associations and hobby
networks — the communities many people today keep in Facebook groups — can
gather around posts, messages and events.

Theta is non-profit and democratically owned. It is an initiative of
Os & Data, a cooperative that has studied social media for ten years, and is
supported by a coalition of Danish foundations working for civil society's
digital sovereignty. The aim is democratic digital infrastructure for civil
society: a place to organise, coordinate and share knowledge that isn't built
to maximise time spent. **Read more at [om.theta.dk](https://om.theta.dk)**
(Danish, with an [English version](https://om.theta.dk/en)).

The app is in Danish, English and Greenlandic.
**[app.theta.dk](https://app.theta.dk)** is the hosted instance; this
repository is its source, published under the AGPL so that the people who use
it can see how it works.

Groups are the unit everything hangs off. A group is public, private or secret,
it can have sub-groups, and that one fact decides what every reader is allowed
to see. Most of the hard parts of this codebase are downstream of getting that
question right in one place instead of forty.

> **Status.** This is the code we run in production, published for
> transparency. It builds and runs locally (below), but we don't yet support
> self-hosting, and we don't yet accept outside contributions — see
> [Contributing](#contributing).

## Stack

| | |
|---|---|
| **Frontend** | Next.js (App Router), React, TypeScript, Tailwind, TanStack Query |
| **Mobile** | Expo / React Native (iOS and Android) — native screens plus WebViews of the web app |
| **Backend** | Fastify, TypeScript on `node --experimental-strip-types` |
| **Database** | PostgreSQL, Drizzle ORM, row-level security |
| **Jobs** | pg-boss — the queue is a schema in the same database |
| **Contract** | Zod → OpenAPI → a generated, branded TypeScript client |
| **Mail / push** | nodemailer over SMTP; Web Push (VAPID) and Expo |
| **Identity** | Email + password, and MitID (via an OIDC broker) for verified profiles |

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
into a table. One definition of what a thread is.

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
mobile/         the Expo app (its own pnpm workspace)
packages/
  api-client/     generated from openapi.json — never edited by hand
scripts/        CI contract gates, the publishability check, dev tooling
docs/           design, i18n and accessibility notes
```

Each of `backend/`, `next-app/`, `mobile/` and `scripts/` has its own README.
[`AGENTS.md`](AGENTS.md) holds the project conventions — written for coding
agents, but it is the most complete guide for people too.

## Getting started

You need **Node 22+**, **pnpm 10** (`corepack enable` picks the pinned version)
and **Docker** (or Podman) for Postgres.

```bash
docker compose up -d                 # Postgres 17 on 127.0.0.1:5432
pnpm install                         # root workspace: next-app + packages/*
cd backend && pnpm install           # backend is its own workspace root
cp .env.example .env                 # works as-is locally (dev keys, loopback only)
pnpm db:migrate
pnpm db:seed                         # made-up people, groups and posts (local only)
pnpm dev                             # API on :4000
```

In a second terminal:

```bash
cd next-app && pnpm dev              # web on :3000, talks to :4000
```

Open <http://localhost:3000> and log in as `mette@theta.test` (or any other
seeded `*@theta.test` address) with the password `theta-test-1234`.

The mobile app is a separate workspace; see [`mobile/README.md`](mobile/README.md).

`backend/` is deliberately a separate pnpm workspace root. Sharing one store
put two major versions of vitest in the same place and broke the frontend's
types; the split is load-bearing, not an accident.

Mail is off by default (`THETA_EMAILS_ENABLED=0`). MitID, push notifications,
error reporting and calls need accounts with third-party services;
`backend/.env.example` documents every variable and what it is for.

## Testing

```bash
cd backend && pnpm test              # the backend suite, against a real Postgres
cd next-app && pnpm test             # component tests
pnpm contract:check                  # the four API contract gates
scripts/check-publishable.sh         # nothing internal or secret in the tracked tree
```

The backend suite needs a Postgres it may create and drop databases in; see
[`backend/README.md`](backend/README.md) for the variables.

## Contributing

**We don't accept outside contributions yet** — pull requests from outside the
team are closed unmerged, and issues are turned off. We intend to open up, and
[CONTRIBUTING.md](CONTRIBUTING.md) says what has to be in place first. Until
then, feedback, bug reports and questions are very welcome at
[hej@theta.dk](mailto:hej@theta.dk).

Security issues: please report privately — see [SECURITY.md](SECURITY.md).

## Where the code lives

The primary repository is **[github.com/osogdata/theta](https://github.com/osogdata/theta)**.

We are on GitHub for legacy reasons: it is where the code has lived since
the start, and our CI, builds and tooling are wired to it. We are actively
planning a move to a European provider, most likely
[Codeberg](https://codeberg.org) — it fits a Danish community platform better
than a US one, and it is the same reason we keep our hosting and data in
Europe.

## References you can't follow

The code is developed by a small team, and some of its context lives elsewhere:

- **`OSO-123`** in commits, PR titles and comments are issue numbers in our
  internal tracker. They are not public; the comment next to a citation says
  what was decided.
- **`theta-internal/…`** paths point into our private repository of design
  specs, runbooks and plans. They are kept so the team can follow the trail
  behind a decision; everything needed to build and run the code is here.
- **History before the public release is not public.** This repository starts
  from a single commit. Comments that cite `discourse-plugin/…`, `src/etl/…`
  or "the git history" refer to the private history behind it — Theta replaced
  a Discourse installation, and those citations record where a behaviour came
  from. The behaviour that matters is explained at the code that embodies it;
  the two standing rules from that migration are in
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
