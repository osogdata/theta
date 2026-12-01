# scripts

Standalone tooling. Nothing here is imported by the running service.

| | |
|---|---|
| [`ci/`](ci/) | The four API contract gates. `pnpm contract:check` from the repository root runs all of them in order; each is also runnable alone. Read [`contract-checks.sh`](ci/contract-checks.sh) first — its header explains what each gate buys and the one honest caveat about all four. |
| [`git-hooks/`](git-hooks/) | The pre-commit hook: ratchets, and only when the commit touches `next-app/`. Advisory, not a gate. There is no installer — opt in with `ln -s ../../scripts/git-hooks/pre-commit .git/hooks/pre-commit`, once per clone. |
| [`setup-dev-box.sh`](setup-dev-box.sh) | Sets up a development box from scratch on a hostname of its own — packages, Node, Postgres, `.env`, systemd user units in watch mode, Caddy. Takes the domain that points at the box as its one required argument; see `theta-internal/runbooks/dev-box.md`. |
| [`check-publishable.sh`](check-publishable.sh) | Is the tracked tree fit to be public? Fails on internal-only docs paths or the Neureal font, and runs `gitleaks` with [`.gitleaks.toml`](../.gitleaks.toml) (secrets plus internal IPs/hosts, staff mail domains, customer names). Report-only unless `PUBLISHABLE_STRICT=1`; CI runs it as `Publishability` (`.github/workflows/ci-publishable.yml`). Needs `gitleaks` v8.30+. Accepted false positives are the `[[allowlists]]` at the bottom of the config. |
| [`fetch-private-fonts.sh`](fetch-private-fonts.sh) | Fetches Neureal (the display face; its licence keeps it out of the repo) from `osogdata/theta-internal` into `mobile/assets/fonts/` and `next-app/public/fonts/`. Needs `THETA_FONTS_TOKEN` (read on that repo); without it, it exits 0 and everything builds with Inter. Run by the theta-next Jenkins job and by EAS (`eas-build-pre-install`). Run it locally too if you want Neureal on your machine. |
| [`mint-session.sh`](mint-session.sh) | Signs in over `POST /api/v1/sessions` and prints the raw session token. |
| [`screenshot.py`](screenshot.py) | Screenshots a page — signed in, given that token — and uploads it to Linear. |

## The contract gates

```bash
pnpm contract:check
```

1. `openapi-check.sh` — the committed `openapi.json` is not stale
2. `client-check.sh` — the generated client is not stale, and compiles
3. `openapi-breaking.sh` — no breaking change against `main` (needs `oasdiff`; **skipped with a warning when it is missing**, so read the summary line rather than assuming four passed)
4. `next-app` typechecks against the generated client

The same CI job then runs `ci/semgrep-raw-sql.sh` (not part of `contract:check`; needs `semgrep`): no built text in `sql.raw()`, `.execute()` or `.unsafe()`, rules and how to mark an exception in `backend/semgrep/raw-sql.yaml`.

Every guarantee these provide degrades to a convention the day someone disables
one because a release is urgent. They are infrastructure, not a style check.

## A signed-in screenshot of stage

```bash
export THETA_SESSION_TOKEN="$(scripts/mint-session.sh)"
python3 scripts/screenshot.py capture-and-upload https://stage.theta.dk/feed
```

One `sessions` row has **two carriers** (D6): the `_t` cookie the browser uses,
and the same token in the sign-in response body, because the Expo binary has no
cookie jar. `mint-session.sh` prints the body one; `screenshot.py` plants it as
`_t`. Either revokes with `DELETE /api/v1/sessions/{id}`.

Which carrier you pick decides whether you need a header. A **mutation**
authenticated by the cookie must send `X-Theta-Client: name/version` and an
acceptable `Origin` — that is this service's whole CSRF defence
(`backend/src/http/client-header.ts`), and `POST /sessions` itself is not
exempt, which is why `mint-session.sh` sends it. Reads never need it, so a
screenshot never does. A request carrying `Authorization: Bearer <token>` is
exempt — and is then authenticated by that token *only*, never falling back to
the cookie. So a script that uploads something is simplest as bearer:

```bash
curl -X POST https://stage.theta.dk/api/v1/… \
  -H "Authorization: Bearer $THETA_SESSION_TOKEN"     # no X-Theta-Client needed
```
