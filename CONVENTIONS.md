# Theta conventions

Conventions for everyone changing this code, people and coding agents alike.

## Layout

- `next-app/` — the Next.js frontend. It speaks `/api/v1` and nothing else,
  through the generated `@theta/api-client`. See its
  [README](next-app/README.md).
- `backend/` — the Fastify service: schema, RLS, routes and jobs.
  Its [README](backend/README.md) is long and worth reading before changing
  anything about access control.
- `mobile/` — the Expo app (iOS and Android): native screens, and the web
  pages it has not ported yet in WebViews. Its own pnpm workspace. See
  [Web and native](#web-and-native--one-product-two-clients) and its
  [README](mobile/README.md).
- `packages/api-client/` — the generated `/api/v1` client. **Never edit
  `src/schema.d.ts`**; regenerate it.
- `scripts/` — standalone tooling: `local-ci.sh` (the optional pre-push fast
  loop — see [CI](#ci)), the four contract gates,
  the git hooks, the two that get you a signed-in screenshot of stage
  (`mint-session.sh`, `screenshot.py`), and the two that build and feed a
  development box (`setup-dev-box.sh`; filling one with stage's data and
  deploying stage are team scripts in `theta-internal/scripts/` — see
  `theta-internal/runbooks/dev-box.md`).
  See [its README](scripts/README.md).
- `next-app/experiments/` and `backend/src/experiments/` — features on trial
  with a few people (granted per person on `/admin`, then switched on by that person).
  One folder per experiment, each with a README that lists every file it
  touches outside its folder and how to remove it; `scripts/check-experiments.mjs`
  (a step in both CI workflows and `scripts/local-ci.sh`) keeps that list complete. Start at
  [next-app/experiments/README.md](next-app/experiments/README.md).
- `docs/` — i18n and accessibility notes only. Decisions, runbooks, plans
  and specs live in the private `theta-internal` repo (checked out next to this
  one, `../theta-internal`); a path written `theta-internal/…` points there.
  `theta-internal/port/` is the design record for the Discourse replacement.
  **Write new specs and plans to `../theta-internal/plans/superpowers/`** (and
  commit there), never under `docs/` — this repo is going public.

**The Discourse plugin is gone.** Comments and documents throughout the tree
cite `discourse-plugin/...` paths as the origin of a behaviour. Those citations
are historical and still accurate. **The history before the public release
is not in this repository** — it starts from a single commit. The team recovers
a file from the private archive (`osogdata/theta-app-archive`) with
`git log --all --diff-filter=D -- discourse-plugin` and then
`git show <sha>^:<path>`; for everyone else the comment at the citation is the
record.

**The ETL is gone too, and the same rule applies.** `backend/src/etl/` was the
one-shot Discourse→Theta migration. **The production cutover has run**
(`app.theta.dk` serves `/api/v1`), so it was deleted — with
`backend/tools/dm-fixture/`, `backend/tools/uploads-fixture/` and
`backend/tools/etl-k8s/`, which existed only to exercise it. Comments across
the live tree still cite `src/etl/...` as *why* something has the shape it has
— that `uploads.url` is rebuilt rather than copied, that `@handle` was rewritten
to `@[id]` in `body_raw`, that `upload://` tokens were stripped from migrated
bodies. Those constraints still bind the running code and the citations are
still accurate about the commit they were written against. In the private
archive (see above):

```bash
git log --all --diff-filter=D -- backend/src/etl
git show <sha>^:backend/src/etl/transform/upload-url.ts
```

There is no other path from a Discourse database into this schema. A future
re-migration means resurrecting that code from history, not running it.

**Old PR numbers belong to the archive.** A `PR #123` or `#123` cited in a
comment or doc written before the public release (2026-12-01) is a pull request
in `osogdata/theta-app-archive`, not in this repository, whose numbering started
again at #1. When you cite a new PR, there is no ambiguity to resolve; when you
touch a comment that cites an old one, write it as `archive PR #123`.

## Making a change

**One change = one git worktree = one branch = one PR.** Changes are reviewed,
merged and — when something turns out to be wrong — reverted separately, and a
worktree per change is what makes several safe to work on in parallel.

```sh
git worktree add .worktrees/OSO-123 -b fix/short-slug origin/main
cd .worktrees/OSO-123 && pnpm install   # both workspaces, per worktree
```

**Worktrees live in `.worktrees/` inside the checkout** (gitignored), not
beside it in the parent directory, where a dozen `theta-OSO-*` siblings piled up
among unrelated repos. Nothing in the tree reaches into it by accident: every
tool runs from `next-app/`, `backend/` or `packages/`, and `rg` skips ignored
paths. `git worktree list` is still the inventory, and `git worktree remove`
the cleanup once a branch has merged.

**Anything that infers a target from the working directory now has the wrong
one.** The branch is in `.worktrees/OSO-123`; the primary checkout is still on a
clean `main`. A review tool, `gh run list`, `gh pr checks` and anything else that
defaults to "the current branch" will look at `main` from there, and a review of
the wrong diff can look entirely confident. Pass the PR or branch explicitly, or
`cd` to the worktree first, and skim the cited paths before acting on a review.

**Run `pnpm typecheck` before every push, alongside `pnpm lint` and
`pnpm test:coverage`.** `lint` does not typecheck and the test run does not
either, so a type error reaches you as a red Actions run rather than as a
local failure. It caught two things in one day (2026-09-22/23) that a fully
green `test:coverage` did not: a bare number where a branded `EntityId` was
required, and `{query.error && …}` resolving to `unknown` in a JSX child
position. One of those had already cost a billed run.

**Weigh the diff against the issue.** Before opening the PR, read your own
change as a reviewer who did not write it and ask whether it earns its
lines. Bugs and features alike — a feature is not entitled to whatever it
happened to cost.

- **Reuse beats re-implementation.** Check [Shared primitives](#shared-primitives--use-these-dont-re-copy-them)
  and grep before adding a hook, a dialog, a formatter, a query or a helper.
  Every entry in that table is there because somebody wrote it twice.
- **A new route, table, column, flag, component or dependency is a claim
  that no existing one fits.** Be able to say why in one sentence. If you
  cannot, that is the answer.
- **Delete what the change makes dead.** A diff that only ever adds is one
  nobody has finished reading.
- **Comments are lines too.** This codebase explains *why* at length and
  that is deliberate — but a comment restating the code beneath it is bloat
  in the same way a duplicated helper is.

Sometimes a feature honestly costs 500 lines, and saying so in the PR with
the reason is a fine answer. Not having asked is not.

**Open a PR, then get it reviewed** and say on the PR what the review found
(`gh pr comment <n>`): each finding with its severity and what was done about
it. A diff that touches UI is also held against the
[Accessibility](#accessibility) rules.

## Working in public

This repository is public (AGPL-3.0). Everything committed here — code,
comments, commit messages, PR titles and bodies — is readable by anyone.

- **Plans, specs, runbooks and ops notes go to the private `theta-internal`
  repo**, never under `docs/`. Cite them from code as `theta-internal/<path>`.
- **No production data** in commits or PRs: no row counts or user numbers from
  prod, no IPs, no internal hostnames, no kubeconfig or cluster details, no
  customer or member names, no personal data. Seeds and tests use
  `@example.org` addresses and made-up people.
- **Issue numbers are fine** — `OSO-123` refers to our internal tracker.

**On the Theta team?** The team workflow — Linear states and write-back, stage,
the prod deploy, running SQL on a deployed instance — is in
`theta-internal/AGENTS-ops.md`; clone `theta-internal` next to this checkout.

## Web and native — one product, two clients

A member sees Theta either in a browser (`next-app/`) or in the app
(`mobile/`). The app draws some screens natively and shows the rest as the web
page in a WebView; `mobile/src/shell/routes.ts` is the table of which is which.
Both clients speak the same `/api/v1`.

**Every change to what a member sees asks: does the other client need it too?**
Answer it before opening the PR, and say the answer in the PR body — one line
is enough ("web only: the app shows this page as a WebView", "mirrored in
`mobile/src/group/…`", "native only: OSO-123 brings it to the web").

- **Changing a web page?** Look it up in `routes.ts`. If the app shows it as a
  WebView, the change reaches the app by itself — check that it still works at
  phone width inside the shell (the `native:` Tailwind variant and
  `--native-dock-space`, `next-app/app/globals.css`). If the app has a native
  screen for it, mirror the change in `mobile/` — in the same PR when it is
  small, otherwise in a linked Linear issue labelled Native.
- **Changing a native screen?** Find its web page and ask the same question
  the other way round. The app's routes are the web's paths, so the route file
  names it: `mobile/app/(tabs)/(…)/grupper/[slug]/om.tsx` is
  `next-app/app/grupper/[slug]/om/page.tsx` (the few exceptions are commented
  in `routes.ts`).
- **Deliberately different is fine; silently different is not.** The app
  follows iOS/Android conventions where they beat parity (a sheet instead of a
  dropdown, swipe actions). A difference in *behaviour* — what a member can do,
  not how it looks — goes in the divergence list of the spec that owns the
  screen (`theta-internal/plans/superpowers/specs/2026-09-24-native-feed.md` §2 and its
  successors), so the next person can tell a decision from a gap.
- **The web ships first, and the app on a phone can be weeks old.** A web page
  may only use a new bridge message when the app announced it with a
  `data-native-caps` token (`mobile/src/bridge.ts`). An `/api/v1` change must
  keep the app that is already installed working: add fields and endpoints, do
  not rename or remove them (the Contract check's `oasdiff` gate enforces the
  wire side).
- **Copy stays in step.** Native UI text is the web's Danish wording; when you
  reword one, grep the other.

### One back arrow

Every way back — a web back link, the app's header back button, a "‹ Beskeder"
on Ny besked — is the **"‹" chevron**: the web's `BackChevron`
(`next-app/components/BackLink.tsx`), the app's `HeaderBack`
(`mobile/src/ui/HeaderBack.tsx`, Ionicons `chevron-back`). Not "←", not
Material's `arrow-back` (Android's default header button), not Lucide's
`arrow-left`. And the chevron says "back", so a back link names only where it
goes — "‹ Albumklubben", never "‹ Tilbage til Albumklubben" (the accessible
name keeps "Tilbage til …"). And the "‹" promises the browser's back, so the
web's `BackLink` draws it only when a click is one; arriving from a
notification or a shared link, the same chip is a link up, with no chevron
(OSO-1315). A post's own page has no chip at all: its card's group tab is the
way to the group.

**If a change you are making — or are about to push to `main` — draws any other
back arrow, stop and tell the developer before going on: "Theta's back arrow is
'‹' everywhere; change this one to '‹' for consistency."** Then change it.
`node scripts/check-back-arrow.mjs` fails on the common ones and runs in CI
(Frontend and Mobile), so a PR that slips one in goes red with the same message.

## The user guide

`/om/brugervejledning` ("Brugervejledning: Sådan kommer du i gang", OSO-1719)
walks a newcomer through finding and creating groups, inviting, events,
group messages, the group chat and verification, step by step, with
screenshots from the web and the app and the names of the buttons to press.
It is only right as long as the screens are.

**A PR that changes a screen the guide shows updates the guide in the same
PR** when a step or picture no longer matches: the step in
`next-app/lib/i18n/messages/userGuide.ts` and, when the picture no longer
matches, the screenshot.

- **Which screens:** `next-app/app/om/brugervejledning/sources.json`, per
  guide. A new screen in a guide goes in that list; a renamed file is renamed
  there too (its test fails on a path that is gone).
- **The check:** `CI User guide` (`scripts/check-user-guide.mjs`) goes red
  when a PR removes, from a messages module, a label the guide names in bold
  (a renamed button), and leaves a notice on any file in `sources.json` it
  touches. If the guide still holds, write `user-guide: unaffected` in the PR
  description. It is not required, so it does not block merging: red means
  "look at the guide".
- **The pictures:** web ones are taken by
  `next-app/scripts/guide-screenshots.mjs` (run it again, or only the ids
  that changed), the app's from the Android emulator and cropped by
  `next-app/scripts/guide-app-images.mjs` (the recipe is in
  `theta-internal/runbooks/guide-app-screenshots.md`). Both use a made-up
  group with made-up people on a test server, never real members. The ring
  around what to tap is drawn by the page from the shot's manifest
  (`shots-web.json`, `shots-app.json`), not into the picture.

## Accessibility

Members read Theta with screen readers, keyboards and large text. These rules
bind every UI change, web and native, and review checks them. Most come from the screen-reader audit for OSO-589,
[docs/a11y/2026-09-08-audit.md](docs/a11y/2026-09-08-audit.md), which has the
measurements.

- **An icon-only control has an accessible name** — `aria-label` on the web,
  `accessibilityLabel` in the app, from the messages module, naming the action
  and its object ("Handlinger for opslag fra Peter", not "Menu"). A nameless ⋮ is
  the most common screen-reader complaint there is, which is why
  `next-app/components/ui/ActionMenu.tsx` requires its `label`; the audit found
  the header avatar read out as "S, knap".
- **Anything clickable is a `<button>` or a link, and works from the
  keyboard.** No clickable `<div>`, no hover-only menu: the audit's user menu
  opened on `onMouseEnter` alone, so without a mouse it did not exist.
- **A menu, dropdown or suggestion list handles its keys** — arrows move,
  Enter picks, Escape closes and focus goes back to the trigger. Reach for
  `ui/ActionMenu`, `ui/Dialog` and `useEscapeLayer` before hand-rolling one;
  `useDismissable` only closes, so returning focus stays the component's job.
  The header's search suggestions are the open example of the gap (OSO-739).
- **Hidden means out of reach.** Content folded away with `max-height: 0`,
  `opacity-0` or off-screen positioning is still in the tab order: give it
  `inert`, or do not render it. OSO-720 was the first Tab on a post page
  landing in a collapsed group list (`next-app/components/GroupAdminSidebar.tsx`
  has the fix). Two deliberate exceptions: `sr-only` content meant for screen
  readers, and a hint revealed by focus itself
  (`next-app/components/SubmitShortcut.tsx`).
- **Focus is visible.** Any visible indicator will do — a ring, a border, an
  outline (`ui/Input`'s `focus-visible:ring-2`) — but never remove the outline
  without putting one of them in its place: a keyboard user loses their place.
  Draw it on `:focus-visible`, not `:focus`, so a click does not leave it behind
  (`next-app/app/__tests__/focusRings.test.ts` enforces it, OSO-1664).
- **An overlay moves focus in, keeps it in and gives it back.** Anything
  modal goes through `ui/Dialog` or, for a surface that is not a centred
  dialog, `useModalSurface` (`ImageLightbox`, the header drawer,
  `EmojiPickerSheet`); of the eight other overlays the audit drove, none did
  all three.
- **Every input has a label** — a `<label>`, `ui/Checkbox`'s `label`, or an
  `aria-label` on a composer or search field. A placeholder is not one: it is
  gone once the member types and is not reliably read out.
- **A result that arrives without a page change is announced** — search hits,
  "Sendt", an error, an unread count — through `aria-live="polite"`,
  `role="status"` or `role="alert"`. Otherwise nothing happened, as far as a
  screen reader is concerned.
- **Colour goes through the tokens** (`text-foreground`,
  `text-muted-foreground`, `bg-surface`, …), never a raw grey for text.
  `next-app/app/__tests__/contrastTokens.test.ts` holds the four text tokens to
  AA on the four surfaces, the `mutedGreyMax` ratchet counts literal
  `text-gray-400/500`, and neither can see any other raw colour. Themes for
  low vision (OSO-722: larger type, higher contrast) can only restyle what
  goes through a token.
- **Images say what they show or say nothing** — a meaningful image gets an
  `alt`; a decorative one, or one whose text sits beside it, gets `alt=""`.
- **In the app, every pressable has an `accessibilityRole`, a name and its
  state.** The name is `accessibilityLabel`, or the visible text when that is
  its only child; the state is `accessibilityState` (`selected`, `checked`,
  `expanded`). Without role and state VoiceOver and TalkBack announce a bare
  label, not a control.

**The accessibility page's tables.** `/tilgaengelighed` shows the WCAG 2.1
success criteria at level A, AA and AAA with their status (criteria Theta has
nothing for are left out), from `next-app/app/tilgaengelighed/wcagStatus.ts`.
A Tilgængelighed PR updates the status of the rows it moves (one word each)
and `UPDATED` in `page.tsx` in the same PR, in a commit "Tilgængelighed:
Opdater status for tabellerne på tilgængelighed-side.". What the PR
makes complete is `done` there, as the page ships with it (Thea,
2026-11-27); a criterion with work still open stays `part`.

### Accessibility rules CI enforces

`.github/workflows/ci-a11y.yml` runs on every PR, with no path filter, and
again when the PR's description is edited. Two checks:

- **`Accessibility AA` blocks merging, for everyone.** Theta promises WCAG 2.1
  level A and AA, so this job guards all 50 of those criteria.
  `scripts/a11y/wcag-map.mjs` says how each one is guarded, and the job's
  summary prints that table with a result per row. The machines check:
  - the contrast of the colour tokens in all four themes (Lys, Mørk, Høj
    kontrast light and dark), web (`next-app/app/globals.css`) and Native
    (`mobile/src/ui/theme.ts`). Text needs 4.5:1 on every ground it can land
    on; a control's only edge, a state mark and the focus ring need 3:1
    (1.4.3, 1.4.11);
  - jsx-a11y lint, as errors (`next-app/eslint.a11y.config.mjs`: the app's own
    config with every other rule off). It catches a picture without `alt`, a
    click with no keyboard, a field without a label, a made-up aria attribute,
    a link that only says "her" … (1.1.1, 1.3.1, 1.3.5, 2.1.1, 2.4.3, 2.4.4,
    3.1.1, 3.1.2, 3.3.2, 4.1.2);
  - the scanners in `scripts/a11y/aa-scan.mjs`. They find a focus outline
    removed with no `focus-visible:` in its place (2.4.7), a one-letter
    shortcut on the whole page (2.1.4), an action on press instead of release
    (`onPointerDown`, `onPressIn`: 2.5.2), a page without its own title (2.4.2),
    a video or sound that starts with sound (1.4.2), blocked pinch-zoom or
    Native text that does not scale (1.4.4), a Native pressable without a role
    (4.1.2), a locked orientation (1.3.4), motion sensors (2.5.4), and the skip
    link and the page's `lang` going missing (2.4.1, 3.1.1);
  - `contrastTokens.test.ts` and `focusRings.test.ts`;
  - axe-core on Theta's main parts, rendered as their own tests render them
    (`next-app/app/__tests__/axe/`: a post with comments and reactions, a
    comment, a chat with a reply and the composer, the ⋮ menu open, the side
    menu, a poll, login and sign-up, a switch), with the WCAG 2.0/2.1 A and AA
    rules. jsdom draws nothing, so contrast, target size and landmarks are
    left to the other checks. A new main part gets a file there too.

  Only machines judge: there is no checklist for the PR's author to tick.
  A criterion no machine checks yet stands in the job summary's table as
  ⚪ "No machine checks this yet" (`open` in `scripts/a11y/wcag-map.mjs`);
  a new scan or test that guards it replaces that mark.

  **To fix a failure**, read the message: it names the rule, the WCAG
  criterion, the file and line, why it matters and the fix. For a lint error,
  the rule's name is in the message; its page in the eslint-plugin-jsx-a11y docs
  explains it.
- **`Theta accessibility rules` goes red but does not block.** Theta promises
  more than AA:
  - text at 7:1 in every theme, Lys and Mørk included;
  - every tappable thing outlined in Høj kontrast (edges at 3:1) and in
    Windows high contrast: an icon-only button drawn by a fill alone needs
    `BUTTON_EDGE` (`next-app/components/ui/forcedColors.ts`) or a `border`;
  - a chosen state not shown by fill alone: `CHOSEN_FILL` (`UNCHOSEN_TAB` on
    a tab row), or a border, underline or tick as well;
  - photos marked for iPhone's Smart Invert (`mobile/scripts/check-smart-invert.cjs`);
  - colour tokens (`bg-primary`, `text-muted-foreground` …), not raw palette
    colours (`bg-violet-600`, `text-red-500`).

  Red means: fix it, or say in the PR why not. Each message names the rule,
  the file and line, why it matters and the fix — in the log, as an
  annotation on the line, and in the job's summary.

The pairs measured are listed, each with its reason, in
`scripts/a11y/tokens.mjs`; a new token that carries text goes in that list.

**Run them before you push**, from the repo root:

```sh
node scripts/a11y/check.mjs aa
node scripts/a11y/check.mjs house
node --test scripts/a11y/*.test.mjs   # the checks' own tests
(cd next-app && pnpm exec eslint --config eslint.a11y.config.mjs .)
```

**The ratchets.** What was already there when a rule came is counted per
file, so that code passes and new code does not: the AA scanners in
`scripts/a11y/aa-ratchets.json`, jsx-a11y in `next-app/eslint-suppressions.json`,
and the house rules (raw colours, the two Windows high contrast patterns) in
`scripts/a11y/ratchets.json`. Every AA count is a gap someone checked by
hand and found real; a hit checked and found NOT to break the criterion is
taught to the scanner instead, or listed with its reason in `NOT_A_BREAK`
(`scripts/a11y/aa-scan.mjs`). A count may only fall: after
cleaning a file up, run `node scripts/a11y/check.mjs aa --write-ratchets` (or
`house`, or `pnpm exec eslint --prune-suppressions` in next-app) and commit the
lower numbers. Raise one only on purpose, with the reason in the commit
message. Contrast is never ratcheted: a token under the bar is fixed in the
token.

## Frontend (`next-app/`)

- **Package manager is `pnpm`.** The deploy builds with `pnpm install --frozen-lockfile`.
  The root `pnpm-lock.yaml` is next-app's (and `packages/`') only lockfile and **the one
  the build checks**; `backend/` and `mobile/` keep their own — after any dependency change, run `pnpm install` to sync it before
  committing, or the deploy fails with `ERR_PNPM_OUTDATED_LOCKFILE`.
  Do not add deps with `npm` alone.
- Common scripts: `pnpm dev`, `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test`,
  `pnpm test:coverage`, `pnpm test:e2e`, `pnpm run ratchets` (fails if the counts in
  `next-app/ratchets.json` grow — see below).
- **UI text is never written inline**, in the web app, the native app or the
  backend's messages to people. It goes in a messages module with a Danish, an
  English and a Greenlandic side (`useT(m)` / `getT(m)` / `t(m)`). New text
  needs its English and its Greenlandic in the same commit, using the terms in
  `docs/i18n/glossary.md` and `docs/i18n/glossary-kl.md`; a side with a key
  missing fails `tsc`. **A new or reworded text also goes in the module's
  `klPending`**, so Greenlandic readers see the Danish until the translator
  has reviewed the draft. The conventions are in
  [docs/i18n/README.md](docs/i18n/README.md), and the `inline UI text` ratchet
  counts what's left.

### The data layer — TanStack Query, everywhere

**Every client-side read and write goes through TanStack Query.** There is no
other fetching pattern in the app, and `fetch()` outside the wrappers is a
ratchet.

- **The client** is `thetaApi` (`lib/api/theta.ts`) — the generated `/api/v1`
  client. `thetaApi.http.GET("/feed", …)` is typed from `openapi.json`, so a
  wrong path or query parameter is a compiler error rather than a 404 in
  production. Per-domain fetchers that need more than one call live beside it in
  `lib/api/<domain>.ts`.
- **One hook per resource, in `lib/hooks/use*.ts`** — mostly query hooks
  (`useHomeFeed`, `useComments`, `useNotifications`, `useMembers`, …), the rest
  the non-fetching ones in the table below. A
  component fetches by calling a hook, never by calling `thetaApi` directly.
  Look here first: the hook you need usually exists.
- **The provider** is `components/Providers.tsx`, mounted once in
  `app/layout.tsx`. Defaults are deliberately thin (`lib/query-client.ts`):
  `staleTime: 60_000`, `retry: 1`. Everything else is decided per hook.
- **Query keys are `["v1", <resource>, <id?>]`.** A handful of older keys predate
  the convention (`["group-documents", groupId]`); new ones take the prefix.
- **Cursor collections use `useInfiniteQuery`** with
  `getNextPageParam: (last) => last.hasMore ? last.nextCursor : undefined` —
  the shape `/api/v1` pages in. Conditional reads (`?ifChanged=`) go through
  `useIfChanged`; the three infinite feeds (`useNotifications`, `useConversations`,
  `useHomeFeed`) hand-roll it, and `useIfChanged`'s header says why.
- **Writes invalidate; they do not refetch by hand.** `useMutation` plus
  `queryClient.invalidateQueries({ queryKey: [...] })`, used throughout. If you
  find yourself re-reading after a write, you want an invalidation.

**Retries: use `lib/hooks/queryRetry.ts`, do not hand-roll the predicate.** A 4xx
on this API is a decision — 401, 403, 404, 409, 422, 429 are all still true 300ms
later, and retrying a 429 is the one thing that makes it worse. Call sites had
each spelled that out naming the single code they had thought about, and two
admin hooks were written without it, so an ordinary member following a stale
`/admin` link sent two `GET /admin/stats` requests and collected two correct 403s
before the screen settled. Read that file's header before overriding `retry`.

The sweep is done (OSO-617): the sixteen inline closures and the three private
`retryUnlessAnswered` copies are gone, and every `retry:` in the app names the
helper. Each hand-rolled version excluded only the one code its author had
thought about — `notFound`, sometimes `forbidden` — so all of them retried a
401, a 422 and a 429; the helper refuses the whole 4xx class. If you add a
`retry:` that is not `retryUnlessRefused`, say in a comment why this query is
different. Verify with `grep -rn "retry: (" next-app` — it should find nothing
outside tests.

There is no `useSuspenseQuery` anywhere, on purpose: pages mount empty and render
their own skeletons.

### Shared primitives — use these, don't re-copy them

Every entry below has been independently reimplemented at least once. If you're about
to write one of these from scratch, there's almost certainly already a shared piece —
grep for it first.

| Need | Use |
| --- | --- |
| Composing post/comment/message text (mentions, emoji, ⌘+Enter) | `components/RichTextInput.tsx` |
| Attachments (paste, reorder, remove) | `useAttachments` (`lib/hooks/useAttachments.ts`) + `AttachmentTray` (`components/AttachmentTray.tsx`) |
| Assembling a post body from text + attachments | `buildPostBody` (`lib/postRaw.ts`) |
| Rendering any Discourse cooked HTML (post/comment/DM/event) | `components/RichContent.tsx` — not `PostHtml` directly; RichContent wraps it with the full pipeline (audio, YouTube, onebox→LinkPreview, image stripping) |
| A draft that survives navigation | `useDraft` (`lib/hooks/useDraft.ts`) |
| A centered modal (backdrop + Escape-to-close built in) | `components/ui/Dialog.tsx` (`Dialog`/`DialogHeader`/`DialogTitle`/`DialogBody`/`DialogFooter`) |
| A dropdown/menu that closes on outside-click and/or Escape | `useDismissable` (`lib/hooks/useDismissable.ts`) |
| Deciding whether YOUR surface is the one Escape belongs to | `useEscapeLayer` (`lib/hooks/useEscapeLayer.ts`) — the shared stack `ui/Dialog`, `ImageLightbox` and `ChatDock` all gate on. Never decide it from mount order, and never think `preventDefault()` alone is enough: it only reaches listeners registered later. That is what OSO-434 was. Read its header before adding a layer; it says which surfaces are deliberately out and why |
| A single-line text field | `components/ui/Input.tsx` |
| A checkbox with its label, and an optional help line read out as its description | `components/ui/Checkbox.tsx` |
| A button | `components/ui/Button.tsx` (variants: primary/secondary/outline/ghost/destructive — token-based, never needs its own `dark:` pairs) |
| A raised card/panel frame (`bg-surface border border-border` + card radius) | `components/ui/Card.tsx` — it does not clip, so pass `overflow-hidden` when a cover or row hover must stop at the corners. A frame that has to be a `<section>`, `<a>` or `<article>` keeps its element and writes `rounded-card`, never `rounded-xl` (OSO-784) |
| Joining/overriding Tailwind classes | `cn()` (`components/ui/cn.ts`) — resolves conflicts by call order via `tailwind-merge`, so a caller's `className` always wins over the primitive's own defaults |
| An avatar | `components/ui/Avatar.tsx` |
| A row of overlapping faces linking to profiles, with a "+N" | `components/Facepile.tsx` — takes `UserSummary[]` plus the true `total`. Not `AvatarStack`, which is a notification's actors: no links, no names, no remainder. A conversation's face is `Conversation.avatar`, drawn by the server |
| A lightbox for images | `components/ImageLightbox.tsx` (takes an optional `sidebar` node — don't fork it for a new surface) |
| A "Kopiér" → "Kopieret!" → "Kopiér" button | `useCopyToClipboard` (`lib/hooks/useCopyToClipboard.ts`) — wraps `copyToClipboard` (`lib/clipboard.ts`) with the label state, the reset, and the unmount cleanup all four hand-rolled copies were missing. Pass a key for a list, so only the clicked row relabels |
| Resolving a `@[42]` mention to a user | `backend/src/modules/content/mentions.ts` — one form, one resolver. `mention-text.ts` is the same job for plain-text renderings (notification bodies, excerpts) |
| Reading a mention out of rendered HTML on the client (hover-card, profile link) | `next-app/components/PostHtml.tsx` — the anchor already carries `data-user-id`; it reads that rather than re-resolving. `processCooked.ts` does NOT touch mentions (it handles oneboxes, emoji, media). The composer's half — a chip back to `@[id]` — is `lib/richText/editorDom.ts` |
| Deleting a post as staff/author/moderator | `softDeletePost` (`backend/src/data/content.ts`) — soft and immediate, and every read predicate in that file already filters `deleted_at`. Read its header: Discourse's grace-period branch matched no case at all for a group moderator, and the API answered success while the post survived (OSO-305). When the deleter is the author it also erases the words and every copy of them (OSO-696) — a delete path that sets `deleted_at` itself skips that |

**In the app (`mobile/`).** The same rule, and its pieces live in `mobile/src/ui/`.
Look there before drawing anything with `Pressable` and a `StyleSheet`. Each
one names the web piece it mirrors, so a change to one side can be checked
against the other.

| Need | Use |
| --- | --- |
| Colours | `useTheme()` (`src/ui/theme.ts`): never a hex literal for anything a theme or Høj kontrast should change |
| Text, and a raw text input | `Text` / `TextInput` (`src/ui/Text.tsx`): the font, the size setting, Ekstra tydelig tekst. Never react-native's own |
| A button with words | `Button` (`src/ui/Button.tsx`): primary / secondary / outline / destructive, `size="small"` for a header row. A rounded rectangle, radius 10, never a pill |
| A button that is only an icon | `IconButton` (`src/ui/IconButton.tsx`); in a top bar `HeaderIconButton` (`src/ui/HeaderButtons.tsx`) |
| A round icon button (a login card's ‹ and ×) | `RoundIconButton` (`src/ui/RoundIconButton.tsx`) |
| A button that is only words, in the link colour | `TextButton` (`src/ui/TextButton.tsx`) |
| A form's text box | `TextField` (`src/ui/TextField.tsx`); `fieldStyle(t)` for a picker that should look like one |
| A search box | `SearchField` (`src/ui/SearchField.tsx`) |
| A settings-style list (rows with a chevron, a switch, a choice, a field) | `ListScreen`, `Section`, `NavRow`, `SwitchRow`, `ChoiceRow`, `CheckRow`, `FieldRow`, `ButtonRow` (`src/ui/List.tsx`) |
| Two to five ways to see one list | `Segmented` (`src/ui/Segmented.tsx`); a page's tabs are `TabRow` (`src/ui/TabRow.tsx`) |
| Alle / Ulæste over a list | `UnreadSwitch` (`src/ui/UnreadSwitch.tsx`): its words and its room above and below; the web's is `components/UnreadSwitch.tsx` |
| A small label (role, status, "AI") | `Chip` (`src/ui/Chip.tsx`), with a `tone` |
| A face | `Avatar`, `GroupAvatar`, `ConversationAvatar` (`src/ui/Avatar.tsx`) |
| A bottom sheet | `Sheet` (`src/ui/Sheet.tsx`); a list of actions `useActionSheet` (`src/ui/ActionSheet.tsx`) |
| Waiting, empty, failed, offline | `Loader` / `useLoadGate` (`src/ui/Loading.tsx`), `Empty` (`src/ui/Empty.tsx`, with "Prøv igen" as its `action`), `OfflineState` |
| "Are you sure?" | `useConfirm()` (`src/ui/confirm.ts`) |
| A long feed of cards (FlashList) | `FeedList` (`src/ui/FeedList.tsx`): FlashList, and FlatList while a screen reader is on, so VoiceOver/TalkBack step from card to card. `useScreenReader` (`src/ui/useScreenReader.ts`) for anything else that changes under one |

`mobile/ratchets.json`, checked by `node scripts/check-primitives.cjs` in
`mobile/` (a step of the Mobile workflow), counts raw `<TextInput>`,
`backgroundColor: t.primary` and react-native's `Text` outside `src/ui/`.
Each count may only fall.

**Ratchets** (`next-app/ratchets.json`, checked by `pnpm run ratchets`): raw `<input>`
outside `ui/Input`, hand-written `dark:` variant pairs, `window.confirm`/`prompt` usage,
a `createPortal` allowlist, raw `fetch()` in client code (go through a `lib/api/`
module or the generated client, or the call goes out without `X-Theta-Client` and
the mutation is refused — see `backend/src/http/client-header.ts`), and any reappearance of the retired `/theta/*` surface — that count is
zero and stays zero. `vitest.config.ts` carries a coverage floor in the same spirit.

On the `dark:` count (down from 1195; run `pnpm ratchets` for where it stands):
pick the token by the **role**, then
check the shift. Nearest-colour alone gets it wrong — it picks `bg-surface-2` for
a card and the muted destructive for error text — and colour-exactness alone
isn't enough either: `--border` happens to be gray-200 → gray-700, which makes
`bg-border` an exact match for a grey fill while lying about what it is.

What's left is mostly deliberate: 122 were migrated at a two-shade shift because
they were body text and the move raised contrast, but the ~30 `bg-gray-100
dark:bg-gray-950` admin page grounds stay, because `--background` is white and
those pages want a grey ground for white cards to lift off. Palette colours with
no token at all (purple, emerald) obviously stay too. These are allowed to shrink but CI fails if any grows —
lower the relevant max (or add to the allowlist) only when the growth is deliberate, not
as a way to silence the check.

Also run by a pre-commit hook (`scripts/git-hooks/pre-commit`) when a commit touches
`next-app/`. Not active on a fresh clone, and there is no installer any more —
symlink it once per checkout if you want it:

```
ln -s ../../scripts/git-hooks/pre-commit .git/hooks/pre-commit
```

One symlink rather than the `core.hooksPath` the old `install-git-hooks.sh` set,
because that setting pointed git at the whole directory: it armed every hook in
there at once, which is how the pre-push hook kept coming back after it was
removed. A symlink names the one hook you asked for. Note that a worktree shares
`.git/hooks` with the checkout it was created from, so this is per clone, not per
worktree.

That hook is advisory: it only checks ratchets, and only for `next-app/`. There
is no pre-push hook — Actions gates.

## Backend (`backend/`) — the schema

`backend` is its **own pnpm workspace**, with its own lockfile: a root
`pnpm install` does not install it, so run `pnpm install` in `backend/` too.

**Migrations here are hand-written.** Everything from `drizzle/0003` on was
written by hand, with its own `meta/_journal.json` entry, because most changes
this schema gets are RLS policies, triggers, views or backfills that
drizzle-kit cannot model. Five rules follow, and
[backend/README.md → "Changing the schema"](backend/README.md#changing-the-schema)
is the long version:

1. **Never edit a migration that has run.** Drizzle's migrator advances on the
   journal, so an edited file is silently skipped, not re-applied — stage and
   prod keep the old shape while the file says otherwise. Add the next number.
2. **A hand-written migration is not finished until `pnpm db:snapshot` has
   run.** `pnpm db:generate` reads neither the database nor the migrations: it
   diffs `src/db/schema/*.ts` against the last snapshot in `drizzle/meta/`. A
   stale snapshot does not make it complain, it makes it confidently wrong —
   OSO-475, where it offered to drop a column a migration had already dropped.
3. **Read generated SQL line by line before committing it.** It is a draft
   written by a tool that has never seen your database.
4. **Expand, then contract — prod rolls, it no longer restarts.** Since
   2026-09-16 `theta-backend` runs two replicas behind a rolling update and the
   migration runs as a Job *before* them, so for the length of a deploy the
   PREVIOUS build is serving traffic against your migrated schema. A rename or a
   drop in the same migration as the code that stops using the old shape is an
   outage for that window. Add the new shape, backfill, ship the code that reads
   it — and drop the old shape in a LATER deploy. `drizzle/0055` is the worked
   example: it adds `document_folders` and `documents.folder_id`, backfills from
   `documents.folder`, and deliberately leaves that column for a later migration
   to drop.
5. **Build an index on a live table `CONCURRENTLY`, in a `.no-tx` migration.**
   A plain `CREATE INDEX` holds the table's write lock for the whole build, and
   CONCURRENTLY refuses to run in a transaction, which drizzle's migrator always
   opens. Name the file `NNNN_name.no-tx.sql` (the journal tag too):
   `src/db/migrator.ts` runs it outside a transaction, one
   `--> statement-breakpoint` chunk at a time. One statement per chunk, and make
   it safe to run twice: `DROP INDEX CONCURRENTLY IF EXISTS` before the
   `CREATE INDEX CONCURRENTLY`, because a failed build leaves an INVALID index
   that `IF NOT EXISTS` would keep. `drizzle/0232` is the worked example.

`backend/test/schema-drift.test.ts` enforces 2 as part of the suite, and also
builds a database from `src/db/schema/*.ts` alone and compares it against the
one the migration chain builds.

## CI

`.github/workflows/ci-frontend.yml`, `ci-backend.yml` and `ci-contract.yml` run
on every PR and every push to `main`. They are the authority.

**They are split by path, and that is the whole cost story.** Actions bills each
job separately and rounds each **up to the minute**, so one workflow running all
three jobs cost ~12.5 billed minutes for ~6 minutes of work — on every push,
whatever the change touched. Measured across 45 PRs on 2026-08-26: **20 touched
only the frontend, 17 only the backend, 6 both.** Filtering by path halves the
bill and removes no coverage.

| Workflow | Runs when | Cost |
| --- | --- | --- |
| **CI Frontend** | `next-app/**`, `packages/api-client/**`, the root lockfile and `pnpm-workspace.yaml` | typecheck, lint, `test:coverage` (coverage-gated, not a bare `test`), ratchets, build — ~5 billed min |
| **CI Backend** | `backend/**` | typecheck + the full vitest suite against real Postgres — ~6 billed min |
| **CI Contract** | `backend/**`, `packages/api-client/**`, `scripts/ci/**` | the four contract gates, then `scripts/ci/semgrep-raw-sql.sh` (no built text in `sql.raw()`, `.execute()` or `.unsafe()`; rules in `backend/semgrep/raw-sql.yaml`) — ~1 billed min |
| **CI Accessibility** | every PR, no path filter | `Accessibility AA` (blocking: every WCAG 2.1 A/AA criterion, by scans, jsx-a11y lint, axe on rendered parts and two source tests) and `Theta accessibility rules` (red, not blocking) — see [Accessibility rules CI enforces](#accessibility-rules-ci-enforces); ~3 billed min |
| **CI User guide** | `next-app/**`, `mobile/**`, `scripts/check-user-guide*` | red, not required, when a PR renames a label the user guide names and neither updates the guide nor says `user-guide: unaffected`; a notice on screens it shows; see [The user guide](#the-user-guide); ~1 billed min |

Lint gates on **errors only**; warnings print but do not fail.

**`Frontend gate` and `Backend gate` are required checks on `main`** (since
2026-10-27), and they are the only gate: the Jenkins image builds no longer
typecheck or test. So CI Frontend and CI Backend run on every PR, and the path
filter is a `changes` job inside each (`scripts/ci/paths-changed.sh`), not a
trigger-level `paths:` — a required check whose workflow a path filter skipped
never reports, and GitHub blocks the PR forever. On a PR outside a workflow's
paths, its work is skipped and its gate passes, for two one-minute jobs. Add a
path to the regex in the `changes` job, not to `on:`. CI Contract and CI Mobile
are still path-filtered and advisory.

### Optional, before you push: `./scripts/local-ci.sh`

The same three jobs, on your machine, choosing which apply from what your branch
changes. **It is not a gate — Actions is.** No hook runs it; you do, when it
pays: on an idle machine with **five or more cores** it finishes before Actions
would, and **a branch that was only ever going to fail never spends billed
minutes**. On fewer cores, or with other lanes building and testing on the same
machine, it is slower than Actions and its locks make you queue — push and let
Actions judge it instead. (It was the only gate for one night in August 2026
while Actions was off; the paranoia in its header dates from then.)

Three things it needs that the hosted runner did for free:

1. **Install both workspaces even for a backend-only change.** The contract
   gates generate the client, so they need `next-app/` and
   `packages/api-client/` from the root install.
2. **The build and the backend suite each take an exclusive `flock`.** Two Next
   builds exhaust memory; one vitest run used to climb to 30–45 Postgres
   connections against a `max_connections` of 100, because every test file
   leaked its pools. Since OSO-772 it peaks around 5 and
   `backend/test/setup-file.ts` fails the file after any new leak. A run that
   sits for minutes is queueing.
3. **A green is only worth what produced it.** Re-run after any edit — to the
   code, to the script, or to your base. "It was only a comment" is how a stale
   green gets trusted.

## Changelog

Before each commit, add a changelog entry for each user-facing change by creating
a new file:

```
next-app/app/om/changelog/{YYYY-MM-DD}-{IDENTIFIER}.json
```

Use today's date and the Linear issue identifier (e.g. `2026-05-04-OSO-250.json`).
If there is no issue, use `manual` as the identifier.

File format — **the lines go under the category they belong to**, and every
line **leads with a bold header**:

```json
{"date": "2026-05-04", "tilfoejet": ["**Kort overskrift** — resten af sætningen."]}
```

The three categories, and the question each answers:

| key | shown as | for |
|---|---|---|
| `tilfoejet` | **Tilføjet** | something that was not possible before |
| `aendret` | **Ændret** | something that already worked and now works differently |
| `fikset` | **Fikset** | something that was wrong |

They are ASCII in the JSON on purpose — a key with `ø` in it is a key somebody
eventually mistypes — and carry their Danish names only where a reader sees them.

Rules:

- Use plain, non-technical Danish
- Skip internal refactors, build fixes, and developer tooling that users don't see
- **At least one category, and no empty ones.** An entry with no category is one
  that vanishes from the tally on `/om/nyheder/changelog` and from the feed's card;
  `app/om/__tests__/changelog-entries.test.ts` fails on both.
- A file may carry SEVERAL categories when one issue genuinely produced more
  than one kind of change — a new button plus the bug found while adding it. Most
  don't; one issue is usually one kind, the way a Linear issue carries exactly
  one type label.
- Multiple lines of the same kind from one issue go in that category's array
- Do NOT edit `next-app/app/om/nyheder/changelog/page.tsx` — it reads these files automatically

The counts are read twice: `/om/nyheder/changelog` ("Alle ændringer", under the
blog "Nyheder fra Theta" at `/om/nyheder` since OSO-2326) heads each day with "3
ting tilføjet, 2 ting ændret og 4 ting fikset" and groups the lines under
headings, and the feed's right-hand column shows the last three days as those
tallies, each linking to that day (`/om/nyheder/changelog#2026-05-04`). Three is
`RECENT_DAYS` in `lib/changelog.ts`, and the changelog shows the same three days
unfolded, with every older day under "Vis ældre ændringer". An old
`/om/nyheder#2026-05-04` link is forwarded there by the blog.

### The bold lead

Every line is `**Kort overskrift** — resten.` and nothing else. The header is
what the reader scans; the clause after the em-dash is what they get if they
stop. `app/om/__tests__/changelog-entries.test.ts` fails on a line without one.

- **Write the header as the thing itself**, not as a category: "**Mapper i
  gruppens dokumenter**", not "**Ny funktion**". Under 70 characters, no
  trailing period on the header.
- **One clause after the dash**, and end it with a period. Say what the user
  gets or what was wrong — not how it was built, and not the whole ticket. A
  long line is a line nobody reads past the header of.
- `**` appears **exactly twice** per line, at the start. The page bolds
  everything between the pair, so a third marker bolds the rest of the sentence;
  a line that needs to SHOW the characters has to say it another way.

This replaced a per-day summary file in `app/om/summaries/`, which read well and
cost twice: somebody wrote each busy day twice, and everything that was not in
the summary sat one click away under "Alle N ændringer". The lead does the same
job inside the line that is already being written.
