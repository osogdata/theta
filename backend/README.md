# Theta backend

The Fastify service behind the app. It serves **one** surface: `/api/v1`
(spec: `theta-internal/port/api-design/20-SPEC.md`). Cursor-paginated, conditional-read
aware, generated end to end from Zod schemas, and compiled against by the
frontend through `@theta/api-client`.

**`/theta/*` is gone.** The JSON contract inherited from the Discourse-backed
frontend was frozen at the cutover and deleted once the last component moved to
the generated client. `src/routes/` holds `v1/` and one deliberate exception —
`compat-uploads.ts`, which serves the upload URLs that migrated post bodies
still point at. Sections 2 and 4-6 of [CONVENTIONS.md](CONVENTIONS.md) describe
that retired surface and are kept as the record of what its shape cost;
**§8b is the live rulebook.**

It carries the complete schema, the canonical visibility predicate and the RLS
backstop, session cookies, CSRF, password verification (argon2, with legacy
PBKDF2 hashes transparently rehashed on first sign-in), the repository
chokepoint, the markdown pipeline and the shared HTTP conventions.

**The ETL is gone.** `src/etl/` held the one-shot migration off the live
Discourse database — 100,949 users, 47,514 groups, 122,613 memberships, 7,431
posts, 144,904 stat snapshots, every count reconciled against the source and
every deliberate drop declared. The production cutover has run, so the code was
deleted along with `tools/dm-fixture/`, `tools/uploads-fixture/` and
`tools/etl-k8s/`. Recover any of it with
`git log --all --diff-filter=D -- backend/src/etl` and
`git show <sha>^:backend/src/etl/<file>`. Comments below and throughout `src/`
still cite `src/etl/...` as the origin of a rule; the rules still bind, and the
citations are accurate about the commit that wrote them.

**All eight domain modules** — auth, groups, content, reactions, events, DMs,
notifications and discovery — are merged, integrated and serving the live
product: feed, groups, search, DMs, notifications, events, uploads and the
media pipeline. The live route list is the contract itself — `backend/openapi.json`,
generated from the Zod schemas, with `src/routes/v1/index.ts` as the registry.
(`theta-internal/port/ROUTE-INVENTORY.md` is a HISTORICAL
record of the retired `/theta/*` table and says nothing about `/api/v1`.) Counts of
routes and tests are deliberately not quoted here — a number in prose is a
number nobody updates.

**Notifications now EMIT.** Sixteen producers in
`src/modules/notifications/producers.ts` are called from the write handlers
that cause them, inside those handlers' own transactions — replies,
co-comments, mentions, reactions, membership requests and approvals, accepted
invitations, the five event types, both moderation types, direct messages and
spam reports. Recipient resolution is its own repository
(`src/data/producers.ts`). See the table in
`theta-internal/port/ROUTE-INVENTORY.md`.

> The live route list: **`backend/openapi.json`** and **`src/routes/v1/index.ts`**.
> (`theta-internal/port/ROUTE-INVENTORY.md` is the historical `/theta/*` record.)

> **Working on a domain? Read [CONVENTIONS.md](CONVENTIONS.md) first**, then
> `src/routes/v1/polls.ts` and `src/data/README.md` — the two worked examples.

Stack: Node 22 · Fastify · Drizzle ORM + Postgres · zod · pg-boss · argon2 ·
markdown-it + sanitize-html · vitest.

**This package is its own pnpm workspace root.** The repository root does have
a `pnpm-workspace.yaml`, covering `next-app/` and `packages/*` — `backend/` is
deliberately outside it, with its own lockfile, and is installed on its own
(`cd backend && pnpm install`). The split is load-bearing, not an accident:
sharing one store put two major versions of vitest in the same place and broke
the frontend's types.

---

## Running it

```bash
cd backend
pnpm install
cp .env.example .env      # then edit
pnpm typecheck
```

### Create the database and apply the migrations

The dev Postgres lives in the `theta-postgres` container (Postgres 17,
`127.0.0.1:5432`). These are the exact commands, in order:

```bash
# 1. The database. NEVER touch discourse_development.
docker exec theta-postgres psql -U theta -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE DATABASE theta_stage OWNER theta;"

# 2. The unprivileged application role. Migration 0001 creates it too (it is
#    idempotent), but it must exist before you can connect as it.
docker exec theta-postgres psql -U theta -d postgres -v ON_ERROR_STOP=1 -c \
  "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='theta_app')
   THEN CREATE ROLE theta_app LOGIN PASSWORD 'theta_app'; END IF; END \$\$;"

docker exec theta-postgres psql -U theta -d theta_stage -v ON_ERROR_STOP=1 \
  -c "GRANT CONNECT ON DATABASE theta_stage TO theta_app;
      GRANT USAGE ON SCHEMA public TO theta_app;"

# 3. Apply every migration as the OWNER role.
cd backend
DATABASE_URL='postgres://theta_app:theta_app@127.0.0.1:5432/theta_stage' \
DATABASE_ADMIN_URL='postgres://theta:theta@127.0.0.1:5432/theta_stage' \
  node --experimental-strip-types src/db/migrate.ts
# -> "migrations applied"

# 4. Confirm every table is there (expect 43 + __drizzle_migrations).
docker exec theta-postgres psql -U theta -d theta_stage -X -c \
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind='r';"

# 5. Confirm RLS is on where it must be.
docker exec theta-postgres psql -U theta -d theta_stage -X -c \
  "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
   WHERE relname IN ('groups','posts','post_attachments','conversations','messages');"
```

### Run the server

```bash
cd backend
cp .env.example .env          # then edit; THETA_MASTER_KEYS is required in production
pnpm dev                      # or: node --experimental-strip-types src/index.ts
```

The template boots on the **published development keys** (the dev
`THETA_MASTER_KEYS` ring and the dev `DM_LOCAL_KEK`). They are in this
repository, so anything signed or encrypted with them is forgeable and
readable. `config.ts` therefore accepts them only when `NODE_ENV` is set
explicitly to `development` or `test` **and** `HOST` is a loopback address;
otherwise the boot fails and names the variables to set. Anything reachable
by someone other than you — even behind a reverse proxy on loopback — should
set its own (`echo "k1:$(openssl rand -base64 32)"`, `openssl rand -base64 32`).
A container or VM you reach only from your own machine can opt in with
`THETA_ALLOW_DEV_KEYS=1`; production never honours it.

```bash
$ curl -s localhost:4000/health
{"status":"ok","database":"ok","database_latency_ms":24.48,"uptime_s":6}

$ curl -s localhost:4000/api/v1/meta
{"data":{"version":"v1","release":{"version":"0.8.0","commit":"f54aa34f",…},…},
 "meta":{"requestId":"req_…"}}            # the contract answers; no session needed

$ curl -s localhost:4000/api/v1/notifications
{"error":{"code":"unauthenticated","message":"Du skal være logget ind.",
          "fields":null,"retryAfter":null},
 "meta":{"requestId":"req_…"}}            # 401 — the auth guard ran

$ curl -s -X POST localhost:4000/api/v1/sessions \
       -H 'Content-Type: application/json' -d '{}'
{"error":{"code":"clientHeaderRequired",
          "message":"Anmodningen mangler X-Theta-Client.",…},…}
                                          # 403 — CSRF as D6 defines it: the
                                          # header a cross-site form cannot send.
                                          # There is no token and no handshake.
```

Every route now lives under `/api/v1` (plus `/health` and the one surviving
`compat-uploads` path). `/session/*`, `/theta/*` and the CSRF token endpoint are
gone — if you find a command here that calls one, it is a leftover, not a
fallback.

### Run the background worker

There are **two entrypoints against one codebase**: `src/index.ts` is the web
process, `src/worker.ts` is the background worker (push, mail, the hourly
digest, event reminders, temp-ban expiry, the member snapshot, the broadcast
fan-out — and, from slice 6, video transcoding). Same image, same handler
table, different command; there is no build step, so the entrypoint is just a
path.

```bash
pnpm start:worker             # or: pnpm dev:worker, with --watch
```

Which process consumes is `THETA_JOBS`, and it needs no other setting:

| Process | `THETA_JOBS` | declares the queues | consumes | runs the cron schedules |
| --- | --- | --- | --- | --- |
| web (`src/index.ts`) | `enqueue` | yes | no | no |
| worker (`src/worker.ts`) | `all` | yes | yes | yes |

Both declare every queue, because pg-boss refuses a `send` to a queue that does
not exist — that is what lets the web process enqueue work it never runs, and
it means boot order does not matter.

**The default is `all`.** Running a worker without setting `THETA_JOBS=enqueue`
on the web process leaves both consuming, and nothing reports it. Running one
process with the default is still correct for a single-box deployment.

N workers on one queue is safe (fetch is `FOR UPDATE SKIP LOCKED`; the cron
sweep is serialised through a row in the pgboss schema) — see
`test/worker-horizontal-scaling.test.ts` and theta-internal/port/media-pipeline.md §4.3.
Unlike the web process, the worker **exits non-zero** if the queue will not
open: it has nothing else to do, and an idle worker is invisible.

### Run the tests

```bash
cd backend
pnpm test
```

No environment needed. `vitest.config.ts` + `test/global-setup.ts` create a
throwaway `theta_test_<pid>` database on the `theta-postgres` container,
migrate it, run the suite and drop it. The name is asserted against
`/^theta_test_[a-z0-9_]+$/` before any `CREATE`/`DROP`, so the suite cannot
touch `discourse_development` or `theta_stage`. Several agents can run it at
once on the same host.

| file | proves |
|---|---|
| `harness.test.ts` | the database is disposable, migrated, RLS-forced, and the depth trigger fires |
| `rls.test.ts` | the RLS backstop: anonymous / pending / member × public / private / secret |
| `repository.test.ts` | the same rules through `withData()` + the repository, incl. shell-vs-content |
| `auth.test.ts` | the Discourse PBKDF2 golden vector, argon2, and the password CHECK constraint |
| `server.test.ts` | boot, health, CSRF as D6 defines it (`X-Theta-Client` + Origin — the token issuer is deleted), `_t` cookie, login, legacy rehash, logout, the error shape |
| `markdown.test.ts` | render + sanitize + mentions-from-rows |
| `chokepoint.test.ts` | nothing outside `src/data` imports a table |

`test/rls.test.ts` seeds three groups (public / private / secret), an active
member, a **pending** applicant and a two-person conversation, then asserts
through the *unprivileged* `theta_app` connection that:

| viewer | sees group shells | sees posts | sees the conversation |
|---|---|---|---|
| anonymous (`app.user_id` unset) | public, private | public only | no |
| pending applicant to the private group | public, private | public only | no |
| active member of all three | public, private, secret | all three | yes (if a participant) |

and that the viewer setting does **not** survive the transaction.

`test/rls-proof.sql` is the same scenario as a psql script if you want to look
at it by hand.

### Changing the schema

```bash
# 1. Edit src/db/schema/*.ts.
# 2. Write the migration — one of:
pnpm db:generate                 # drizzle-kit writes the SQL, snapshot, journal entry
pnpm db:generate:custom          # an empty file to fill in yourself
#    ...or add drizzle/00NN_name.sql and its _journal.json entry by hand.
pnpm db:snapshot                 # 3. ONLY if you hand-wrote it — re-record the state
pnpm db:migrate                  # 4. Apply it locally
pnpm test test/schema-drift      # 5. Prove the three descriptions still agree
```

#### A new table's id: `publicPk` if it ever reaches the wire

Since OSO-883 (drizzle/0076) every id a client can see is a random
fifteen-digit number, never a sequence: a sequence tells anybody how many rows
there are and lets them walk 1..N. A new table whose id appears in any
response, path or URL takes `id: publicPk("<table>")` (`timeOrderedPk` only if
clients rely on id order, as the DM thread does), and its migration gives the
column `DEFAULT gen_public_id('<table>'::regclass)`. Only an id that never
leaves the server may use `pk()`. Nothing may treat a higher id as newer —
order by `created_at`, with the id as the tiebreak.

#### Migrations are hand-written

Everything from `0003` on was written by hand, with its own `_journal.json`
entry, and that is expected to stay the normal case: most changes this schema
gets are RLS policies, triggers, views, backfills or `CREATE INDEX
CONCURRENTLY`, none of which drizzle-kit models. `0001_rls_and_invariants.sql`
is the extreme version — idempotent on purpose, because drizzle-kit does not
model policies, roles or triggers and must never try to revert them. If you add
a table that needs RLS, add its policy in a new migration; do not edit 0001.

**Never edit a migration that has run.** Drizzle's migrator advances on the
journal, so an already-applied file that is later edited is silently skipped,
not re-applied: stage and production keep the old shape while the file says
otherwise. Add the next number instead.

#### There are three descriptions of this database, and they must agree

| where | what it is | who writes it |
| --- | --- | --- |
| `drizzle/*.sql` | what production actually ran | you |
| `src/db/schema/*.ts` | what the query layer believes | you |
| `drizzle/meta/<latest>_snapshot.json` | what drizzle-kit believes it last emitted (only the newest is kept; drizzle-kit reads no other) | `db:generate` / `db:snapshot` |

`db:generate` reads neither the database nor the migrations. It diffs
`src/db/schema/*.ts` against the **last snapshot** and emits the DDL that would
turn one into the other — so a stale snapshot does not make it complain, it
makes it confidently wrong. That is what happened (OSO-475): the recorded state
stopped at `0020` while thirteen further migrations went past it, and
`db:generate` began offering to drop `users.username` a second time and to
re-create `feedback_uploads`, as perfectly ordinary-looking output.

So: **a hand-written migration is not finished until `pnpm db:snapshot` has
run.** It re-records the snapshot for the journal's last entry from
`src/db/schema/*.ts`, touches nothing else and needs no database.

`test/schema-drift.test.ts` is what stops this rotting again. It fails the
suite when the snapshot is stale, and it builds a second database from
`src/db/schema/*.ts` alone and compares it against the one the migration chain
built — tables, columns, types, nullability, defaults, constraints (names
included), indexes, enums and sequences.

What deliberately lives ONLY in the SQL, because drizzle's DSL cannot express
it or should not own it: the RLS policies on 32 tables, four triggers, the two
views, and nine expression/partial performance indexes. They are listed in
`HAND_WRITTEN_ONLY` in that test — a new one is a deliberate line there, in the
same commit as the migration. Drizzle-kit only ever emits DDL for an object it
has recorded, so an index it has never heard of is one it cannot drop.

Two consequences worth knowing:

* Constraint names on `effective_memberships`, `feedback_uploads`,
  `group_invite_links`, `group_invite_link_joins` and `idempotency_keys` are
  Postgres' defaults (`_fkey`, `_pkey`), because hand-written SQL created them.
  They are spelled out in the schema with `foreignKey({ name })` /
  `primaryKey({ name })` rather than inline `.references()`, so that the
  recorded state carries the name the database really has. Keep doing that for
  any table a hand-written migration creates.
* `.desc()` renders `DESC NULLS LAST`; a bare `DESC` in SQL means `NULLS
  FIRST`. If the migration wrote `DESC`, the schema needs `.desc().nullsFirst()`
  — see `group_invite_link_joins_link_id_idx`.

**Read the generated SQL before you commit it, every time.** It is a draft
written by a tool that has never seen your database.

---

## The data model, and why it differs from Discourse's

43 tables. The full field list was derived from the plugin's 66 migrations and
its models; every entity the running system has is represented. The deliberate
departures:

**One `groups` table.** A Theta group used to be three things at once: a
`categories` row, a `theta_group_profiles` row, and a scattering of
`category_custom_fields`. Every read joined all three, and the two id spaces
(`categories.id` vs `theta_group_profiles.id`) got mixed up in the code more
than once — `theta_event_groups.group_profile_id` pointed at one while
everything else pointed at the other. There is one group id now.

**Titleless, container-scoped `posts`.** Discourse requires every post to hang
off a `topics` row, and a topic requires a title, so Theta generated a UUID for
every single one and then spent the rest of the codebase making sure no UI ever
showed it. The topic is gone. A comment is a post with a `parent_id`; a reply
to a comment is a post whose parent has a parent. `posts.title` survives as a
nullable column for the genuinely user-provided heading the composer sends and
`PostCard.tsx` renders — that one has a real call site.

**`posts.group_id` is denormalised on purpose,** copied onto every group- and
event-contained post, so "may this viewer see this post" is one predicate
against one column and never a join through the container. That is what makes
the RLS policy cheap enough to leave switched on. A `CHECK` constraint and a
`BEFORE INSERT/UPDATE` trigger enforce that it agrees with the container, so
the policy is trusting an invariant rather than a convention.

**Attachments and mentions are rows.** `post_attachments` replaces markdown
`upload://` tokens embedded in the body — the old feed serializer ran seven
successive regexes over the cooked HTML to strip them back out before it could
send `image_urls`. `post_mentions` replaces a regex over the *rendered* HTML
re-run on every serialization, which is why mention notifications and mention
rendering could disagree.

**`posts.is_anonymous` is a real boolean.** It used to be an HTML comment
smuggled into the post body *plus* a `theta_anonymous_posts` side table holding
nothing but a post id — the same fact in two places, and changing it meant
rewriting the body.

**DMs are ours.** `conversations` / `conversation_participants` / `messages`
replace core private-message topics. `conversation_participants.state` stores
all four of `pending | accepted | declined | left`; the old system stored only
accepted/declined and derived "pending" in SQL on every inbox render while
inferring "left" from a system post — three of four states recomputed per
request, none of them indexable. `messages.seq` is a per-conversation counter,
kept because the contract the frontend already speaks is expressed in
`post_number` (`highest_post_number`, `last_read_post_number`,
`reply_to_post_number`, and the paging cursors).

**Enums are Postgres enums with the contract's own labels.** Rails stored
integers and decoded them in Ruby, though the serializers always emitted the
label. The wire format is unchanged; the database is now self-describing.

**No `upload_references`.** Discourse decided an upload was orphaned by
scanning a polymorphic reference table that every feature had to remember to
write — and Theta forgot it for profile and event cover images, so the reaper
deleted live files (PR #108). Here every reference is a real foreign key
(`RESTRICT` for content attachments, `SET NULL` for avatars and covers), so
"orphaned" is a question the database answers.

**Timestamps are `timestamptz`.** Rails stored naive `timestamp` and relied on
`Time.zone`, which is how an event's `starts_at` could shift across a DST
boundary.

**Dropped:** `theta_moderation_rules` and `theta_moderation_log` (created, never
modelled, never read, never written), `theta_anonymous_posts`,
`theta_dm_decisions`, `theta_broadcast_topics`, `theta_reaction_counts`,
`reaction_type`, `about_text`, and the dead `parent_group_id` column. Each is
explained, with its evidence, at the table that replaced it in
`src/db/schema/`.

**Added beyond the brief:** `polls` / `poll_options` / `poll_votes` and
`bookmarks`. Both are in the live contract — `FeedItem.polls` and
`FeedItem.is_bookmarked` are fields the frontend reads, and `PUT /polls/vote` is
a call site in `next-app/lib/api/posts.ts` — but they lived in Discourse core
and the discourse-poll plugin, so the brief's entity list did not name them.

---

## Access control

### The visibility rule

Written once, in **`src/db/visibility.ts`**, and nowhere else. Nothing in the
codebase may re-derive it.

> A viewer may see a group's **content** — posts, attachments, documents,
> members — iff the group is **public**, or the viewer has a membership row on
> it with `status = 'active'`.
>
> A viewer may see that a group **exists** — its row in `groups`: name, slug,
> description, "request to join" — iff the group is **not secret**, or the
> viewer has an active membership.
>
> A viewer may see a **conversation** and its messages iff they have a
> participant row on it.

**People are login-only on top of that (OSO-695).** An anonymous caller may
read a public group's posts, with each author's name and avatar — that is the
content — but never a list of people: the member roster, a profile, who is
going to an event, who reacted, a bot transcript that quotes the roster. The
route-level half is a declaration — `group:people` (the content rule plus a
session, checked before the group is resolved so anonymous gets one 401
whatever the ref) or `authenticated` — and the embedded half is applied where
the rows are read: `eventsRepo.goingAvatars` returns nothing for an anonymous
viewer, and a poll's voters were already member-only. Counts stay public; a
count is not a person. It is not an RLS rule, because most of the tables it
covers (`event_rsvps`, `reactions`, `poll_votes`) also feed reads that are
rightly anonymous — the RSVP, reaction and vote tallies.

Why two group rules rather than the one the brief states: applied literally, a
single rule would hide every private group from every non-member, making
private groups undiscoverable and unjoinable — and joining them is the product
(`requires_approval`, `application_questions`). The plugin already runs two:
`GET /theta/groups` excludes only *secret* groups and `by_slug` 404s only for
secret ones. `private` and `secret` therefore differ in exactly one thing —
whether a non-member sees the shell — and in nothing else: neither may see a
single post. Both rules are derived from the same `activeMembership` primitive.

Only `active` counts. `pending`, `invited`, `banned` and `expelled` grant
nothing — a pending applicant reading the group while awaiting approval is a
leak, not a feature, and `test/rls.test.ts` asserts it.

A **suspended** member is `active` (OSO-1105, drizzle/0107): they read, are
listed and keep the group in their menu, and `memberships.suspended_until`
withdraws taking part — posting, commenting, reacting, voting — until it
passes. That is decided in one place, `canParticipate` in
`src/modules/groups/access.ts`; no read path needs to know about it.

`null` is a real viewer. Every read in the repository layer takes the viewer as
a **required** argument; raw table access is not exported outside `src/db`.

### The RLS contract

Row-level security is enabled and `FORCE`d on `groups`, `posts`,
`post_attachments`, `conversations` and `messages`, keyed on one setting:
`app.user_id`.

**A request must set it with `SET LOCAL` semantics, inside the transaction, as
the first statement:**

```sql
BEGIN;
SELECT set_config('app.user_id', '4711', true);   -- or: SET LOCAL app.user_id = '4711'
... queries ...
COMMIT;
```

In TypeScript that is `withViewer()` in `src/db/rls.ts`:

```ts
const posts = await withViewer(viewerId, async (tx) => tx.select()...);
```

The `true` argument is what makes it transaction-local, and it is not a style
choice: under PgBouncer in **transaction pooling** mode a server connection is
handed to whoever asks next, so a session-scoped `SET` would leak one user's
identity into the next user's request. `set_config(key, value, true)` is the
parameterisable form of `SET LOCAL` and is rolled back at `COMMIT`.

An **anonymous** request leaves it unset (or sets `''`); both read back as NULL
and the policies admit public groups only.

**Two roles.**

| role | privileges | used by |
|---|---|---|
| `theta_app` | `SELECT/INSERT/UPDATE/DELETE`, no `BYPASSRLS`, not the owner | every request handler (`DATABASE_URL`) |
| owner (`theta` in dev) | owns the tables, `BYPASSRLS` | migrations, pg-boss, admin tooling (`DATABASE_ADMIN_URL`) |

Never hand the admin connection to a request handler: nothing it reads is
filtered.

`theta_app` has one foothold in pg-boss's schema, granted by the queue's boot
(`grantEnqueueToRequestRole` in `src/modules/notifications/worker.ts`), which
is what `enqueueInTx` needs to put a job in a request's own transaction. It may
insert a NEW job, with any payload, on any existing queue, read the queues'
settings and list job ids. It may not read a job's payload, change or delete a
job, or write one that is already started or finished. So this is a real
widening: SQL injected into a request could make a worker act on a forged job
(with a retry limit of its choosing), or take a singleton or debounce slot so
that the real send for that key is silently dropped.

**RLS is a backstop, not the mechanism.** Reads still go through the repository
layer and still apply `visibility.ts` — that is what makes a query use the
right index and what the planner can push down. RLS is what makes a repository
that *forgets* return zero rows instead of everything. That failure mode is not
hypothetical: the old system enforced privacy only inside plugin controllers,
and the stock Discourse endpoints proxied alongside them did not, so anonymous
requests could read private and secret group posts on production (PR #107).

Read policies are the ones that matter. Write policies are deliberately coarse
— they stop a write crossing a privacy boundary; they do not decide authorship
or moderation rights, which stay in the service layer where they can produce a
403 with a message.

**Production note.** The helper predicates (`app_is_active_member`,
`app_can_see_group_content`, `app_is_group_admin`, `app_is_participant`) are
`SECURITY DEFINER` with a pinned `search_path`, so a policy on `groups` that
needs to read `groups` does not recurse. In dev the owner is a superuser; in
production the owner should be a dedicated non-superuser role holding
`BYPASSRLS`, so `FORCE ROW LEVEL SECURITY` still means something.

### Mandatory verification (OSO-1577)

Separate from the visibility rule, and about WRITES only: from
`THETA_VERIFICATION_REQUIRED_FROM` (a date; unset, nothing changes; in the
future, the clients announce it) an account that is not verified is read-only.
Verified means MitID (`user_profiles.verified_at`), a live "Verificeret af
Theta" grant (`theta_verifications`), or a bot: one SQL expression,
`src/db/verified.ts`.

- **The gate is in `defineRoute`, and it is deny by default.** Every route
  whose method is not GET/HEAD answers `403 identityVerificationRequired` to a
  signed-in unverified caller unless it declares `unverified: "allowed"`.
  `test/verification-required.test.ts` lists
  every route that does, so a new write route is closed until somebody opens
  it on purpose. Staff are not excepted. What an unverified person may SEE is
  unchanged: an existing member still reads their private groups.
- **Under every join path there is a backstop.** The repository functions
  that make somebody a member or an applicant (`authRepo.createMembership`
  and its siblings, `groupsRepo.insertMembership`) throw `HeldBackError` for
  an unverified person, so a join path that forgot to keep the join refuses
  instead of admitting. Writes that `defineRoute` does not register (TUS, the
  App API, the OIDC provider) are on an explicit list in the same test.
- **Joins are kept, not refused.** A join (the button, an open link, an
  e-mail invitation, an open-link signup's activation) or a launch-page group
  asked for while unverified is stored (`held_joins`,
  `held_group_creations`) and run through the ordinary path once the person
  is verified: `src/routes/v1/verification-completion.ts`. A sweep job
  (`theta.complete-held`, every ten minutes) finishes a completion that was
  interrupted after its verification committed.
- **"Verificeret af Theta"** is the fallback for people without MitID and for
  accounts with no CPR (test and App Store review accounts): a site admin's
  grant, `PUT /admin/users/{id}/theta-verification`, with an HMAC of the CPR
  number under `THETA_VERIFICATION_CPR_HMAC_SECRET` or a written note. The
  number is never stored or logged. See `src/routes/v1/identity-verification.ts`.

---

## Uploads

Two directions, one domain (`src/routes/v1/uploads.ts`, `src/data/uploads.ts`,
`src/modules/uploads/`).

### Storage is a driver, chosen by config

**Stage and production do not agree, and never will.** Stage runs
`enable_s3_uploads = false` — Discourse's local file store. Production runs
SeaweedFS behind the S3 API with path-style addressing and a CDN in front; the
three patches the plugin carried for exactly that are the reason the storage
driver is swappable here. (`discourse-plugin/` is deleted — recover the file
with `git log --all --diff-filter=D -- discourse-plugin` and then
`git show <sha>^:<path>`.) Anything hardcoded to one is broken on the other.

```
UPLOADS_DRIVER=local            a directory tree under UPLOADS_LOCAL_ROOT
UPLOADS_DRIVER=s3               an S3-compatible object store
```

`uploads.url` holds a **site-relative path** (`/uploads/default/original/1X/
<sha1>.<ext>`) under *both*, and the storage key is that path minus
`/uploads/`. Discourse instead baked the absolute CDN URL into the column when
S3 was on, which is why moving a Discourse instance between stores needs
`rake uploads:migrate_to_s3` to rewrite every row. Here it is an environment
variable and a file copy — no row changes (quirk U9).

`UPLOADS_PUBLIC_BASE_URL` is the CDN origin. When it is set, `uploadUrl()`
rewrites every serialized upload URL to it and the browser fetches the bytes
directly; when it is empty (stage, dev, test) this service streams them. That
is the swap `FileStore::S3Store#url_for` is patched to make, moved into the one
function that already produced every upload URL.

### `uploads.url` holds ONE shape, and it is never a copy of a store path

**This is the rule the migration had to obey, and it still governs every writer
today.** A row's `url` is the canonical site-relative reference built from
(sha1, extension) — `/uploads/default/original/1X/<sha1>.<ext>` — and nothing
else. Never the store's own path, never an absolute URL, never a host.

Discourse did the opposite: it wrote the store into the column.
`enable_s3_uploads = false` (the old stage) gave
`/uploads/default/original/1X/<sha1>.<ext>`; production's SeaweedFS gave
`//theta-seaweedfs-filer:8333/theta/original/1X/<sha1>.png`, and a CDN, a
bucket folder, a multisite prefix or a shard depth past `1X` each changed it
again. `keyForUrl()` reduces none of those, so a row carrying one 404s: no
image, no attachment, no avatar, and no thumbnail either.

The migration therefore parsed whatever it found down to (sha1, extension) and
stored the canonical reference built from those — byte-for-byte what
`src/routes/v1/uploads.ts` writes for an upload created today. A row that would not
reduce **stopped the migration**; it was never skipped and never copied through.

That code is deleted (see the top of this file), but the invariant is not
optional and is asserted from several directions: `test/media.test.ts` pins
`parseMediaUrl`, `test/uploads-store.test.ts` pins `keyForUrl`/`originalKey`,
and `test/media-matrix.test.ts` drives `GET /uploads/*` — the compatibility
address that only works because every row holds that one shape. If you add a
writer to `uploads.url`, it builds the reference; it does not copy a path.

`src/modules/uploads/store.ts` and `src/modules/media/url.ts` carry the same
statement next to the code. Their `src/etl/...` citations are historical —
`git log --all --diff-filter=D -- backend/src/etl` recovers the shape table.

### Checking a whole corpus resolves

`tools/verify-migrated-uploads.mjs` boots the HTTP surface read-only against a
database and asks for every upload through every URL shape that addresses it.
It was written for the migrated corpus and still runs against any Theta
database:

```bash
UPLOADS_LOCAL_ROOT=/path/to/uploads \
DATABASE_URL=postgres://theta_app:…@127.0.0.1:5432/theta \
node --experimental-strip-types tools/verify-migrated-uploads.mjs
```

It exits non-zero on anything that does not resolve, **and on anything it did
not check**: a URL that reduces to no key is a failure rather than a `continue`
(that skip is how it once reported 70/70 green over a 76-row table), an empty
corpus is a failure, and the number of rows it fetched is asserted against the
number of rows there are.

Note that the store root has to be **writable**: thumbnails are derived on the
first request and cached, so pointing the verifier at a read-only copy of
`public/uploads` fails every thumbnail with a 500.

### The URL shapes, and who emits them

| shape | emitted by |
|---|---|
| `/uploads/default/original/1X/<sha1>.<ext>` | `uploads.url` — the ONLY shape it holds, whatever store the row came from |
| `/uploads/short-url/<base62>.<ext>` | `next-app/lib/postRaw.ts#imagePreviewUrl`, from an `upload://` token |
| `/uploads/default/optimized/1X/<sha1>_<size>.<ext>` | thumbnails; generated on first request and cached |
| `/user_avatar/{size}/<id>.png` | `src/http/serialize.ts#avatarTemplate` |
| `/letter_avatar_proxy/v4/letter/<x>/{size}.png` | ditto, for members with no picture — **generated here**, not proxied (quirk U8) |

`next-app/next.config.ts` already proxies all of them, so the frontend needs no
change.

### Validation and hygiene

Discourse's `UploadCreator` did this and none of it came across with the data.
Every limit's default started as the value read off the **live instance**, and
every one is configuration:

| what | default | source |
|---|---|---|
| extension allowlist | the plugin's exact string | `plugin.rb:70` |
| image size | 10 MB | `max_image_size_kb` |
| attachment size | 100 MB | `max_attachment_size_kb` was 10 MB; raised by OSO-700 |
| megapixel guard | 40 MP | `max_image_megapixels` |
| longest edge | off | no Discourse equivalent |

The megapixel guard reads the header's *declared* dimensions and refuses before
anything allocates a framebuffer — that is the decompression-bomb defence, and
it is why a 2 KB PNG claiming 100000×100000 costs a header parse rather than
40 GB of RSS.

EXIF (GPS included), IPTC and XMP are stripped by re-encoding through sharp,
**only when the image actually carries them** — a clean image is stored
byte-identical, because a re-encode is lossy and changes the sha1. `.rotate()`
bakes the orientation in first, so stripping the tag does not turn portrait
photos sideways. HEIC/HEIF become JPEG (no browser renders HEIC — quirk U4).

SVG is never handed to sharp. It is defended at serve time instead: every
upload response this process writes carries `X-Content-Type-Options: nosniff`
and `Content-Security-Policy: sandbox; default-src 'none'` (quirk U3).

**Which is why an SVG is never redirected.** Those headers only bind the
response they are on, and a 302 is not the response that carries the bytes —
the browser follows it to the CDN or to a presigned store URL, which answers
`image/svg+xml` with neither header, and an SVG opened as a top-level document
runs its own `<script>`. `deliverMedia` therefore streams active content
(`servesActiveContent` in `src/modules/media/serve.ts`) on both redirect arms:
public tier with `UPLOADS_PUBLIC_BASE_URL` set, and protected tier under
`MEDIA_PROTECTED_DELIVERY=presign`. Everything else still takes the redirect —
the guard is about active content, not about turning the CDN off (OSO-464).

### Access control: there is none, on purpose

Reading a file needs no session, and an upload in a secret group is served to
anyone holding its URL. That is exactly what the system does today
(`secure_uploads = false`), and changing it in the same deploy that swaps the
database would break every already-shared link and every emailed avatar. Quirk
U2 records what a signed-URL model would cost.

---

## Layout

```
src/
  config.ts          every env var, validated once with zod
  index.ts           process entry point
  server.ts          the Fastify app factory (buildServer)
  lib/
    markdown.ts      body_raw -> body_html, once, at write time
    mime.ts          extension -> content type; the image/raster sets
    short-url.ts     the `upload://<base62>.<ext>` scheme, ONE implementation
  modules/uploads/
    store.ts         the storage abstraction: local + s3 drivers, keys, ranges
    hygiene.ts       validation, EXIF stripping, the megapixel guard, variants
    letter-avatar.ts generated initials, so nothing is proxied to a third party
  auth/
    password.ts      argon2 + Discourse PBKDF2, with the golden vector documented
    tokens.ts        mint/hash opaque bearer tokens (the raw token never hits the DB)
    session.ts       the `_t` cookie: start, end, resolve
    plugin.ts        request.viewer / requireUser / optionalUser / data()
    rate-limit.ts    the per-principal limiter the auth routes lean on
    trust-proxy.ts   which forwarded-for hops are believed, and why
  http/
    errors.ts        THE one error shape + the status table
    pagination.ts    the two paging schemes the frontend already speaks
    serialize.ts     iso(), serializeUser(), avatarTemplate()
  data/              THE REPOSITORY CHOKEPOINT — read data/README.md
    context.ts       DataContext, Viewer, withData()
    users.ts         identity reads + the password rehash
    sessions.ts      session create / lookup / revoke
    groups.ts        the worked example
    health.ts        the health endpoint's probe
    index.ts         the barrel
  lib/
    markdown.ts      body_raw -> body_html; mentions from rows, not regex
  routes/
    v1/              ONE FILE PER RESOURCE, and the whole HTTP surface:
                     posts, comments, groups, memberships, events, messages,
                     notifications, documents, uploads, media, search, admin, …
    v1/index.ts      registers them, and is the list — `ls src/routes/v1/`
    compat-uploads.ts the one surviving pre-`/api/v1` path, kept because
                     migrated post bodies still carry `<img src="/uploads/…">`
    v1/              the /api/v1 routes, declared with defineRoute
src/db/
  schema/
    _shared.ts       pk/fk/timestamp column helpers
    enums.ts         every pg enum, labelled as the contract emits
    uploads.ts       uploads
    users.ts         users, sessions, email_tokens, user_profiles,
                     emoji frequencies, push subs, feedbacks
    groups.ts        groups, memberships, invites, documents,
                     custom_emojis, group_stat_snapshots
    posts.ts         posts, attachments, mentions, reactions, bookmarks, polls
    events.ts        events, event_groups, event_rsvps
    conversations.ts conversations, participants, messages, attachments,
                     reactions, dm_blocks, dm_reports
    moderation.ts    moderation_words, moderation_flags
    notifications.ts notifications, preferences, group overrides, pending emails
    fediverse.ts     accounts, subscriptions, items
    broadcasts.ts    broadcasts
    index.ts         re-exports; the only thing drizzle.config.ts reads
  visibility.ts      THE visibility predicate. Read this first.
  rls.ts             withViewer() — the RLS contract in code
  client.ts          app + admin connections
  migrate.ts         migration runner
drizzle/
  0000_initial_schema.sql       generated
  0001_rls_and_invariants.sql   hand-written: policies, roles, triggers
test/
  global-setup.ts    creates/migrates/drops the throwaway database
  factories.ts       seed helpers (admin connection, so fixtures are unfiltered)
  *.test.ts          see the table above
  rls-proof.sql      the RLS scenario by hand, as a psql script
```

## Mail

**There is one mail path.** Everything the service sends — invitation,
invitation to an existing account, activation, password reset, the bundled
notification mail and the daily digest — goes:

```
build*Email()          pure; subject + text + html          src/modules/mail/templates.ts
  -> sendEmail()       enqueues on `theta.mail`             src/modules/mail/outbox.ts
  -> runMailJob()      the job handler                      src/modules/mail/outbox.ts
  -> deliverEmail()    kill switch + From/Reply-To          src/modules/mail/transport.ts
  -> EmailTransport    SmtpTransport | LoggingTransport     src/modules/mail/transport.ts
```

`deliverEmail()` is the **only** function that hands a message to a transport
and the **only** reader of `THETA_EMAILS_ENABLED`. `test/mail.test.ts` greps
`src/` to keep it that way, because the bug this replaced was not a wrong value
— it was a second, invisible path (`src/modules/auth/mail.ts`) that wrote to a
sink, passed every test, and could never have delivered anything.

The notification job calls `deliverEmail()` directly rather than re-queueing:
that job IS the deferral.

| Variable | Default | Notes |
| --- | --- | --- |
| `THETA_EMAILS_ENABLED` | `0` | The kill switch. One switch, not the plugin's two. |
| `THETA_MAIL_TRANSPORT` | `auto` | `auto` \| `smtp` \| `log`. |
| `SMTP_HOST` | *(unset)* | Set it and `auto` picks SMTP. |
| `SMTP_PORT` / `SMTP_SECURE` / `SMTP_REQUIRE_TLS` | `587` / `0` / `1` | 587 + STARTTLS is what the platform already uses. |
| `SMTP_USER` / `SMTP_PASSWORD` | *(unset)* | Resend: user `resend`, password = the API key. |
| `THETA_EMAIL_FROM` | `Theta <noreply@theta.dk>` | The plugin's constant, now configuration. |
| `THETA_EMAIL_REPLY_TO` | `hej@theta.dk` | Defaulted only when the sender has not chosen one. |
| `FRONTEND_URL` | `https://app.theta.dk` | The one origin every emailed link resolves against. |

**In production, `THETA_EMAILS_ENABLED=1` with no `SMTP_HOST` is a boot
failure** unless you set `THETA_MAIL_TRANSPORT=log`. Mail that silently goes
nowhere is the failure this module exists to make impossible.

Preview every template:

```bash
node --experimental-strip-types tools/render-emails.ts --out /tmp/theta-email-preview
```

## The standing rules

Never write a workaround reproducing old-backend behaviour you cannot explain,
and never add a pass-through proxy to a service that does not know Theta's
privacy rules. Both, with the three buckets and the reasoning, are in
[CONVENTIONS.md](CONVENTIONS.md) §9.

Judgement calls made while building this are explained at the code that
embodies them. They used to be catalogued centrally in a quirk register; that
file drifted out of date faster than the code did and was deleted once the
port finished.
