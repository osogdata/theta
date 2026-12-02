# From Figma to Theta, and back

How Claude Code turns a Figma frame into Theta code, and Theta screens into
Figma. Written for the agent; a designer can read it to know what to expect.
Setting up the Mac this runs on is
`theta-internal/runbooks/local-laptop.md` (our team's onboarding).

The Figma side is the official Figma MCP server (`claude plugin install
figma@claude-plugins-official`). Everything in [AGENTS.md](../../AGENTS.md)
still applies, with the exceptions under [Linear](#linear) below.

## Figma → code

1. **Read the frame, not just its picture.** For a frame link, get its design
   context, its variables and a screenshot. The context says what the frame is
   built from; the screenshot is what it must look like.
2. **Find the screen it changes**, on both clients. A web page is under
   `next-app/app/`; whether the app draws it natively or as a WebView is in
   `mobile/src/shell/routes.ts`. Change both unless the frame is clearly one
   client's (AGENTS.md → *Web and native*). If it is unclear which screen or
   state the frame means, ask before writing code.
3. **Build from what exists.** Reuse the primitives in AGENTS.md's two
   *Shared primitives* tables. A frame that looks like a `Dialog`, `Button` or
   `Card` is one, even if its Figma layers say "Rectangle 12". A new
   component is a claim that no existing one fits: say why.
4. **Colours, spacing and type go through the tokens, never the frame's raw
   values.** The web's are the CSS variables in `next-app/app/globals.css`
   (`:root`, `.dark`, `.high-contrast`, `.dark.high-contrast`), used through
   Tailwind (`bg-surface`, `text-muted-foreground`, …). The app's are
   `useTheme()` in `mobile/src/ui/theme.ts`. Figma variables are named like the
   web tokens, so a variable maps by name. **A colour with no token: stop and
   ask the designer.** Name the nearest token and the contrast of each, and do
   not add a raw hex or a new token on your own.
5. **Every look, not just the one drawn.** A frame is usually drawn light. The
   change must also work in dark, Høj kontrast (both schemes), Windows'
   forced colours (`@media (forced-colors: active)`) and without colour: a
   state shown only by colour needs a second mark (AGENTS.md → *Accessibility*).
6. **Text goes in a messages module** with Danish, English and Greenlandic
   (AGENTS.md → *Frontend*). The frame's Danish wording wins. If the frame has
   no English or Greenlandic, write them from `docs/i18n/glossary.md` and
   `glossary-kl.md`, and say which lines you wrote.
7. **Show it next to the frame before committing.** Screenshot the result at
   the frame's width on `http://localhost:3000` (signed in as a test user, see
   the runbook) and put it next to Figma's screenshot. List every difference
   you know of, and ask about any you chose. Then the designer checks it on
   the iPhone.
8. **When the frame changes, build the difference.** Read the frame again and
   change only what moved. Do not regenerate the screen.

## Code → Figma

- **Capturing what exists**: Figma's code-to-canvas capture of a running page
  on `localhost:3000` gives flat layers that look exactly like the site. Use it
  for "show me all X as they are today". Capture each state the designer asked
  for (open menu, error, empty), in light and dark.
- **Building editable designs**: write-to-canvas builds frames from the Figma
  file's own components and variables. Use it when the designer will keep
  working on the result.
- **The colour variables** live in a Figma file of their own, one collection
  with four modes: Light, Dark, Høj kontrast lys, Høj kontrast mørk. They are
  named exactly like the web tokens and carry their values. When a token
  changes in `globals.css`, offer to update the variable too.
- The app's native screens cannot be captured as layers. Use screenshots from
  the iPhone, and say so.

## Everyday sentences

A designer works in the Claude desktop app (Code tab, the `theta-app`
folder), not in Terminal. Do these when they say so, in their words or close
to them. Do the steps yourself, without asking them to type commands. Report
in one or two plain sentences, and never paste a stack trace at them. If a
step fails, say what it means and what you are doing about it.

**"Start Theta"**
1. Docker must be running: `docker info`. If it is not, ask them to open the
   Docker app from Applications and wait for "Engine running", then go on.
   If something already answers on port 3000 or 4000, it is usually Theta
   still running from earlier: check `http://localhost:3000`, and if it is
   Theta, just open it instead of starting a second copy.
2. Start the database from the repository root: `docker compose up -d`.
3. Start the two servers in `.claude/launch.json` (a local file; the team's
   copy is `theta-internal/design/claude-launch.json`: `backend` on 4000, then
   `site` on 3000) and open the site in the app's browser window. Without the
   preview, start them yourself as background processes: `pnpm dev` in
   `backend/`, and `THETA_I18N=1 pnpm dev` in `next-app/`.
4. Done when `http://localhost:3000` shows the feed. Remind them of the test
   login: `mette@theta.test`, password `theta-test-1234` (all test people are
   in `backend/tools/seed-local/data.ts`).

**"Stop Theta"** — stop both servers. Leave the database in Docker; it costs
nothing and keeps the data.

**"Update Theta"** — fetch the newest `main` and bring everything along:
1. If they are on a branch with unfinished work, ask first: commit it, or set
   it aside.
2. `git checkout main && git pull`
3. `pnpm install` in the repository root and in `backend/` (and in
   `mobile/` if it has a `node_modules` folder, i.e. the app was set up).
4. `pnpm db:migrate` in `backend/`.
5. Restart the servers if they were running.

**"Reset the test data"** — `pnpm db:seed:reset` in `backend/`. It only works
on a database the seed made, and refuses any other.

**"Start the phone app"** — start the server that sends the Theta dev app
on their iPhone its code. The app itself is already on the phone (it was
built once with `npx expo run:ios --device`); this only starts the server.
1. Theta must be running; if `http://localhost:3000` does not answer, do
   "Start Theta" first.
2. If something already answers on port 8081, it is usually this server
   still running from earlier: say so and go to step 4.
3. Start it as a background process in `mobile/`, with the Mac's own name,
   so the app reaches the Mac over wifi:
   ```sh
   APP_VARIANT=development \
   EXPO_PUBLIC_THETA_URL="http://$(scutil --get LocalHostName | tr '[:upper:]' '[:lower:]').local:3000" \
   npx expo start --dev-client --scheme theta-dev
   ```
4. Tell them: the iPhone on the same wifi as the Mac, open **Theta dev**
   (white θ on black, not the real Theta), and if it shows "Development
   servers", tap the one with the Mac's name. If none is listed, show them
   the QR code the server printed; with `--scheme theta-dev` only Theta dev
   answers it, so scanning it with the iPhone camera is safe.
5. Done when the app shows Theta's login page or the feed. Changes to the
   app's code show on the phone by themselves while the server runs.

If the app closes at once, or says a native module is missing, the app on
the phone is older than the code (an update changed its native parts): it
has to be built again, with the iPhone plugged in, by
`npx expo run:ios --device` with the same two settings in front. That build
must use Xcode 26 (`xcodebuild -version`), not Xcode 27: apps built with
Xcode 27 close at launch until the app is updated for the iOS 27 scene life
cycle.

**"Stop the phone app"** — stop that server. The app stays on the phone.

**"Make a pull request"** — branch from `main` if the work is not on a branch
yet, commit with a subject that says what changed for the member (see
[Getting it in](#getting-it-in)), push, and open the pull request with
`gh pr create --reviewer <handle>`, with the design reviewer's GitHub handle
from `theta-internal/AGENTS-ops.md` (*Design review*). If that repo is not on
this Mac, open it without `--reviewer` and ask the designer to send the link
to the design lead. Give them the link and tell them that a reviewer has to
approve it before it can go in.

**Something you cannot fix** — say so plainly, and suggest they send a
screenshot of the app to the design lead.

## Linear

Design work done this way does not go through Linear. Skip every Linear step
in AGENTS.md: no issue, no `OSO-` number in commits or PR titles, no comments
or state changes. A user-facing change still gets its changelog entry, with
`manual` as the identifier (AGENTS.md → *Changelog*).

## Getting it in

Work on a branch, never on `main`, and finish with a pull request when the
designer asks for one. A developer reviews and merges it; `main` only accepts
reviewed pull requests. Commit subjects follow the house pattern,
`<Theme>: <what this commit accomplished>`, with `Brugervenlighed` for design
and consistency, and `Tilgængelighed: … - for <impairment>` for accessibility.
Before opening the PR, run `/code-review` on the branch and fix what it finds.
