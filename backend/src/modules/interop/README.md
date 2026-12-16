# `modules/interop` — connected apps, OIDC provider, external verification

Generic plumbing that lets Theta interoperate with other systems:

- **Connected apps** sign people in with Theta (Theta is their OIDC provider),
  call the App API with a client-credentials token, post into the groups they
  are installed in, attach native action cards to posts, and receive Theta's
  webhooks.
- **Verification providers** are external OIDC providers whose claims verify a
  Theta user ("member of X"). Groups can require a verification to join, and
  join people automatically when their claims match.

Nothing here knows about any one organisation. Which apps and providers exist
is configuration, written by `tools/interop-admin.ts` (below).

**All of it is behind `THETA_INTEROP=1`** (`flag.ts`, `isInteropEnabled()`).
With the flag off the interop routes are not registered and the web shows none
of the UI. The tables exist everywhere — migrations run everywhere — but
nothing reads them.

## Files

| file | what |
|---|---|
| `flag.ts` | `isInteropEnabled()` — reads `THETA_INTEROP` through `config()` |
| `signature.ts` | `signPayload`, `verifySignature`, `makeCloudEvent`: signed CloudEvents (below) |
| `secrets.ts` | `encryptSecret`/`decryptSecret` (AES-256-GCM), `hashClientSecret`/`verifyClientSecret` |
| `admin.ts` | what `interop-admin` runs: `parseInteropConfig` + `applyInteropConfig`, `disable*`/`enable*`, `remove*`, `parseAdminArgs` |
| `oidc/provider.ts` | Theta as an OIDC provider: configuration, keys, the session check, `serveOidc` |
| `oidc/adapter.ts` | oidc-provider's store (`oidc_payloads`) and its clients (`connected_apps`) |
| `oidc/account.ts` | `sub` ⇄ user id, `findAccount`, the claims |
| `oidc/interactions.ts` | `/oidc/interaction/:uid…` — login with the Theta session, consent |
| `oidc/app-token.ts` | `requireAppToken(request)` for the App API, `isAppApiPath` |
| `oidc/pages.ts` | the provider's own HTML: logout step, logged out, error |
| `verification/flow.ts` | Theta as an OIDC **client** of a verification provider: signed stateless state, PKCE, discovery, code exchange, ID-token check, `safeReturnTo` |
| `verification/rules.ts` | `applyVerificationRules(ctx, userId)`, `joinRequirementsFor`, claim paths and JSON equality |
| `verification/events.ts` | the provider's signed events (`handleProviderEvent`) |
| `verification/badges.ts` | the badge beside an author's name and on a profile |
| `verification/membership-changed.ts` | `onMembershipChanged` — called per membership change (rules and manual joins/leaves); emits the app events |
| `apps/card-schema.ts` | `CardSchema` (zod, `theta.card/v1`), the limits, `mayPress` |
| `apps/posts.ts` | `POST /app/posts`: `createAppPost` — as the app's bot or a consenting member, idempotent on `externalId` |
| `apps/cards.ts` | a card as one viewer sees it, `PUT /app/cards`, and `pressCardButton` (the synchronous card action) |
| `apps/notify.ts` | `POST /app/notifications`: `notifyFromApp` (type `appNotification`) |
| `apps/comments.ts` | `POST /app/posts/:id/comments`: `createAppComment` — the App API's checks, then the route's own `createComment` |
| `apps/reads.ts` | `GET /app/groups/:ref/posts`, `GET /app/posts/:id/comments`: reading as a consenting member (`requireAppReader`) |
| `apps/events.ts` | signed delivery to an app's webhook, the `theta.app-webhook` job and its retry ladder, `post.commented`, `group.posted`, `member_joined/left` |
| `../../routes/v1/app.ts` | the App API, `/api/v1/app/*` (bare JSON, an app token) |
| `../../routes/v1/card-actions.ts` | `POST /posts/:postId/card/actions/:actionId`, `/me/connected-apps` |
| `../../data/connected-apps.ts` | the App API's repository (`connectedAppsRepo`) |
| `drizzle/0116_app_posts.sql` | `app_posts`: the App API's idempotency key |
| `drizzle/0117_interop_disabled_at.sql` | `disabled_at` on `connected_apps` and `verification_providers` (below) |
| `../../routes/v1/verifications.ts` | `/verification-providers`, `/me/verifications…` (start, callback, list, delete) |
| `../../routes/hooks-verification.ts` | `POST /hooks/verification/:slug` |
| `../../data/verifications.ts` | the repository (`verificationsRepo`) |
| `drizzle/0114_verification_definers.sql` | the three narrow reads past `user_verifications_own` |
| `../../routes/oidc.ts` | mounts all of it under `/oidc` (only with the flag on) |
| `../../data/interop.ts` | the repository (`interopRepo`) |
| `../../db/schema/interop.ts`, `drizzle/0113_interop.sql` | the tables |

## Signed events

Every webhook in either direction is an HTTP `POST` of a CloudEvents 1.0 body
(structured mode) with

```
X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
```

`verifySignature(secret, rawBody, header, now?)` returns `{ ok: true }` or
`{ ok: false, reason }` with reason `missing | malformed | bad_signature |
expired`, never throws, compares in constant time, and checks the MAC before
the clock (±300 s). Verify against the **raw body bytes** and dedupe on the
event `id` in `processed_events`. The format is the shared contract with the
other side's implementation, and both are tested against the same vectors
(`test/fixtures/interop-vectors.json`).

`makeCloudEvent({ type, subject?, data })` stamps a fresh uuid, the time, and
`source = FRONTEND_URL`.

## Theta as an OIDC provider (`oidc/`)

Contracts §3. [`oidc-provider`](https://github.com/panva/node-oidc-provider)
9.x, a Koa app, mounted under `/oidc` by `src/routes/oidc.ts` and reached from
the browser through Next's `/oidc/:path*` rewrite. Issuer: `FRONTEND_URL/oidc`
(`https://demo.theta.dk/oidc` on the demo); discovery at
`/oidc/.well-known/openid-configuration`.

**Clients are `connected_apps` rows**, read through the adapter's `Client`
model (nothing is written there; `interop-admin` owns the registry). Every app
gets `authorization_code` and `client_credentials`, `response_types: [code]`,
PKCE (S256) required, `client_secret_basic`, RS256 ID tokens, and scopes
`openid profile email verifications groups feed posts app`.

**The client secret.** oidc-provider will not take a `client_secret_basic`
client without a non-empty `client_secret` in its metadata, and compares the
presented secret against it — but we store only a verifier
(`client_secret_hash`). So the metadata carries a per-process random
placeholder (`CLIENT_SECRET_PLACEHOLDER`, never sent anywhere, matches nothing),
and `provider.ts#useStoredSecretVerifier` replaces
`Client.prototype.compareClientSecret` (lib/models/client.js in 9.x) on this
provider's Client class with a lookup of the app and `verifyClientSecret`. If an
oidc-provider upgrade renames that method, client authentication fails closed
(every secret refused, `invalid_client`) — `test/interop-oidc.test.ts` catches
it. HS256 ID tokens and encrypted responses, which a client secret would key,
are not offered.

**People log in with their Theta session.** The interaction URL is
`/oidc/interaction/:uid` (our route, not the provider's):

- no `_t` session → `303 /login?redirect=/forbind/:uid`; the consent page sends
  a not-yet-logged-in interaction back to `/oidc/interaction/:uid`;
- a login step → finished at once with the session's account, back to the provider;
- a consent step → the Next page `/forbind/[uid]`, which reads
  `GET /oidc/interaction/:uid/details` and posts `…/confirm` ("Tillad") or
  `…/abort` ("Afvis", the app gets `error=access_denied`). Both POSTs are
  cookie-authenticated mutations and keep the `X-Theta-Client` rule.

**Nothing here may be framed.** Every `/oidc/*` response carries
`Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`
(src/routes/oidc.ts), and Next sends the same two on `/forbind/*`
(next-app/next.config.ts): the pages where a person says yes to an app must
not sit under another site's.

The provider keeps its own session cookie, but a policy check
(`theta_session_changed`) asks for a fresh login whenever it and the `_t`
session disagree — another account signed in on the same browser, or a Theta
logout — so nobody is signed in to an app silently as someone else.

**The `groups` scope** releases the `groups` claim (userinfo only, like the
others): `[{ id, slug, name, role }]` for the groups the asking app is installed
in where the person is an active member (a suspended member counts; pending,
invited, banned and expelled do not). `slug` is the legacy slug, else the id.
An app installed nowhere gets `[]`. The claim is true when userinfo is called;
apps keep it current with `member_joined`/`member_left` and re-check at their
own session renewal. Consent line: "Se om du er medlem af de grupper, <app> er
knyttet til".

**The `feed` scope** is an ability, not data: it lets the app read posts and
comments from its groups as the person. Consent line: "Vise dig opslag og
kommentarer fra de grupper, <app> er knyttet til".

**The `posts` scope** is an ability, not data: it releases no claim. The
consent page lists it as "Skrive opslag og kommentarer i dit navn i grupper, du
er medlem af (vises som 'via <app>')", and the App API's `author.type = "user"`
requires it in the person's stored consent (`apps/posts.ts`). Signing in with an
app is not, by itself, leave to write as the person.

**Consent is remembered per (user, app)** in `connected_app_consents`
(`loadExistingGrant`): a live row becomes a grant of its scopes; a revoked or
missing one, or a request for more scopes, opens the consent page again.

**Claims** (`account.ts`): `sub` is the user id as a string (`users.id` is
already the public id — O-22), `name` + `picture` (absolute avatar URL, the
letter avatar when there is no upload) for `profile`, `email` +
`email_verified` (`users.active`) for `email`, and `verifications` —
`{ <provider slug>: { verified_at, claims } }`, live rows only — for
`verifications`. They are served by **userinfo only**
(`conformIdTokenClaims: true`): the ID token keeps the standard claims (`sub`,
`nonce`, `iss`, `aud`, …), so another provider's claims about the person are
not copied into a token the app keeps. `preferred_username` is not issued:
Theta has no handle.

**Client authentication** is `client_secret_basic` only (`clientAuthMethods`),
for both the code flow and client credentials: a secret in the form body is
`invalid_client`.

**App tokens.** `client_credentials` with scope `app` gives an opaque token
(TTL 3600 s) for `/api/v1/app/*`. `requireAppToken(request)` →
`{ appId }` or 401 `unauthenticated`; it accepts only a live
`ClientCredentials` token with the `app` scope whose client is still registered
(a person's access token is refused). The auth plugin does not resolve a session
on `/api/v1/app/*` at all (`isAppApiPath`), so an app token is never looked up
as a session there and a session authenticates nothing there; on every other
route an app token is just an unknown bearer — anonymous.

**Logout.** RP-initiated logout (`/oidc/session/end`) checks the app's
`post_logout_redirect_uris`. The confirmation page submits itself — the person
already chose "Log ud" in the app — and ending the provider session does not
end the `_t` session (Theta's own logout does that).

**Keys.**
- Signing: an RS256 private JWKS in the file `THETA_OIDC_JWKS_FILE`, generated
  (0600, `wx`) on first boot when missing and read from then on, so ID tokens
  (and an app's `id_token_hint` at logout) survive restarts. Production refuses
  to boot the provider without it; elsewhere an unset path means a throwaway
  key per process. Keep the file outside the checkout, on persistent storage.
  Rotation: add a second key to the file (the first signs, all verify).
- Cookies (oidc-provider's `_session`, `_interaction`, `_interaction_resume`):
  Keygrip keys derived from the key ring, `purposeKey("oidc-cookie", kid)` for
  every kid, active first — they rotate with the ring and need no secret of
  their own.

**Behind the proxy.** `provider.proxy = true`, and `pinIssuerOrigin` overwrites
`X-Forwarded-Host`/`-Proto` with the issuer's own origin before the provider
reads them: Next forwards the browser's Host as `x-forwarded-host`, but the
issuer is configuration, so no URL the provider prints depends on a header.

**CSRF.** The root `X-Theta-Client` rule exempts `/oidc/*` except
`/oidc/interaction/*`: the provider's POST endpoints are called by apps with a
client secret or token, or (logout confirm) carry the provider's own xsrf
token, and none of them acts on the `_t` session.

## Secrets at rest

The key ring (`src/crypto/keys.ts`) only offers MACs, so `secrets.ts` adds the
cipher, keyed by a purpose-derived key from the same ring:

- **Secrets Theta must send** — a provider's client secret, webhook secrets —
  are `encryptSecret`ed: AES-256-GCM under `purposeKey("interop-secret-enc",
  kid)`, stored as `<kid>.<base64url(iv ‖ tag ‖ ciphertext)>`. Rotation is the
  ring's: old rows decrypt under the kid they name.
- **A connected app's client secret** is only ever checked, so only
  `hashClientSecret(secret)` (HMAC under `"interop-client-secret"`, `<kid>.<mac>`)
  is stored. `verifyClientSecret(app, presented)` is the synchronous,
  constant-time check the OIDC provider uses. HMAC rather than argon2: the
  secret is machine-generated with full entropy, so a slow hash buys nothing.

## The tables, and the RLS decision for each

Request-scoped code reaches the database as `theta_app` with the viewer pinned
(`request.data()`); tools and jobs use the owner connection, which bypasses
RLS. For each table:

| table | id | RLS | why |
|---|---|---|---|
| `connected_apps` | `publicPk` | read: everyone · write: platform admins | Registry/config. Read by flows with no viewer (OIDC client lookup, App API token) or any viewer ("via <app>", consent page). Its secrets are a verifier and ciphertext; keeping them out of responses is the serializer's job (the `user_profiles` column-secrecy argument in `src/data/README.md`). |
| `connected_app_groups` | — | read: everyone · write: platform admins | Same: configuration, nothing personal. |
| `verification_providers` | `publicPk` | read: everyone · write: platform admins | Same: a group's join requirement is shown on its page, also to anonymous viewers. |
| `group_verification_rules` | `publicPk` | read: everyone · write: platform admins | Same. |
| `connected_app_consents` | — | own rows (all commands) **+** the app's bot account may `SELECT` consents granted to its app | A person grants and revokes their own. The App API acts as the app's bot user, and `author.type = "user"` must check consent before posting as somebody. |
| `user_verifications` | — | own rows only | Carries an external provider's claims (member number, e-mail, positions held). See "Left for later" below. |
| `app_cards` | `publicPk` | as `polls`: `app_can_see_post(post_id)` for everything, plus `SELECT` on public posts (`app_is_public_post`) | A card is part of its post. |
| `oidc_payloads` | text, `(type, id)` | **none** | The oidc-provider adapter's store, reached before there is any viewer (token and introspection requests) and keyed by values nobody can guess — the shape of `sessions`. |
| `processed_events` | text, `(source, event_id)` | **none** | Inbound webhook dedupe; reached with no viewer; holds no personal data. |
| `app_posts` | `(app_id, external_id)` | **none** | The App API's idempotency key → the post it made (drizzle/0116). Reached only by the App API, as the app, before the post is found — and it must still find a post that has since been hidden or deleted, which the post's own policy would not show. Ids only. |
| `posts.via_app_id`, `memberships.source` | — | the existing `posts` / `memberships` policies | Columns on tables that already have RLS. |

**Past the own-rows policy, narrowly (drizzle/0114).** `user_verifications`
is own-rows only, which covers the verification callback, `GET/DELETE
/me/verifications` and the rules run (all with the person as viewer), and the
OIDC `verifications` claim (resolved for the signed-in user). Three flows need
more, and each has a `SECURITY DEFINER` function returning exactly what it
needs instead of a wider policy:

- **An inbound provider event** has no viewer, and as `theta_app` with no
  viewer the own-rows policy returns nothing — so "look the user up, then
  `withData({ id })`" cannot even do the lookup. `app_verification_user_for_sub
  (provider, sub)` answers with the user id of the LIVE verification; the event
  is then handled AS that user (`withData({ id, isStaff: false })`): their own
  verification row and their own memberships, under the ordinary policies.
- **A verification callback** must not be blocked by somebody else's REVOKED
  row still holding the subject (UNIQUE (provider_id, external_sub)).
  `app_claim_verification_sub(provider, sub)` frees such rows for the current
  viewer, or answers false when another user's LIVE row holds it.
- **A badge shown to other viewers**: `app_verification_badges(user_ids)`
  returns the `badge_claim` value of live verifications and no other claim.

## External verification (contracts §6)

**The flow** (`verification/flow.ts`, routes in `routes/v1/verifications.ts`)
is MitID's app flow made generic — authorization code + PKCE S256, with nothing
stored: the `state` is `base64url(JSON {user, provider, returnTo, signup,
issued-at, nonce})` + `.kid.` + an HMAC under `purposeKey("verification-flow")`;
the PKCE verifier and the OIDC nonce are HMACs of the same payload. The state is
signed (MitID's is not) because it carries the return path. It lives 15
minutes, and the callback also requires that the signed-in user is the one who
started it.

- `GET /api/v1/me/verifications/:slug/start?returnTo=&signup=1` → 302 to the
  provider (signup adds `screen_hint=signup`); signed out → `/login?redirect=`.
- `GET /api/v1/me/verifications/:slug/callback` — the redirect URI registered
  with the provider (`FRONTEND_URL/api/v1/…`, through Next's `/api/v1`
  rewrite). Exchanges the code (`client_secret_basic`), verifies the ID token
  (RS256 against the provider's JWKS from discovery; iss, aud, exp, nonce), checks
  RFC 9207's `iss` when sent, stores the claims minus the protocol's own, runs
  the rules, and 302s to `returnTo?verificeret=<slug>[&meldtInd=<group ids>]`.
  Failures the person can act on go back with `?verificeringsfejl=` —
  `afbrudt` (cancelled at the provider), `optaget` (linked to another Theta
  account), `mislykkedes` (anything else, logged). A state that is not ours is
  a 400.
- `returnTo` (`safeReturnTo`) is resolved against `FRONTEND_URL` and kept only
  when it stays on that origin and does not start with `//` or `/\`; else `/`.
- `GET /api/v1/me/verifications`, `DELETE /api/v1/me/verifications/:slug`
  (revoke + rules), `GET /api/v1/verification-providers` (public face only).

**The rules** (`verification/rules.ts`). `applyVerificationRules(ctx, userId)
→ { joined: string[]; left: string[] }` (group ids) runs AS the person and
brings their `source = 'verification'` memberships in line: joined where an
`auto_join` rule holds and every `require` rule holds, removed — through
`modules/groups/leave.ts`, the same code as "Forlad gruppen" — where that stops
being true. It never touches a manual membership, a ban, an expulsion or an
invitation; it admits a pending application it now matches. Each change goes to
`onMembershipChanged(ctx, { groupId, userId, change, source })`, inside the
transaction (enqueue with `afterCommit`). Two runs for one person at once
(the callback and the provider's event for the same sign-up) are safe: the
insert is `ON CONFLICT DO NOTHING` and only the run that wrote the row reports
it. `require` gates `PUT /groups/{ref}/membership` with `403
verificationRequired` (the error body's `provider` carries slug, name and the
two labels), and `Group.joinRequirement` says what a group requires and
whether the viewer meets it.

**Every join path, and the one deliberate exception.** The check also sits in
`modules/groups/join.ts#joinGroup`, the one door for a first join — so an event
RSVP's "bliv medlem" (`PUT /events/{id}/rsvp {joinGroup}`) and an open
sign-up's redemption cannot make an unverified member (the RSVP is recorded;
the group is not joined). **Invitations are not gated**, by decision:
redeeming a personal e-mail invite or a group invite link
(`authRepo.createMembership` from `routes/v1/invites.ts`, `invite-links.ts`,
`registrations.ts`) is the admin's own choice to let this person in, and a
rule does not overrule the admin. Such a membership is manual and the rules
never remove it.

**Events** (`verification/events.ts`). `POST /hooks/verification/:slug`:
provider + webhook secret (404) → signature over the raw body (401) → a
CloudEvent with id and source (400) → subject → user via the definer (none:
recorded, 200) → as the user, one transaction: `processed_events` keyed
`("verification:<slug>", id)` — the provider whose secret signed it, not the
body's self-declared `source` (a repeat is 200 and nothing else) — the new
claims, the rules. **Out of order:** `user_verifications.claims_at`
(drizzle/0115) is when the stored claims were true — the applied event's
`time`, or the callback's moment — and an older event is recorded and changes
nothing (`outcome: "stale"`), so a retried `member.updated` cannot undo a later
`member.deleted`. Any type ending
`.created`/`.updated`/`.deleted` carries the full claims; others are recorded
and ignored.

**Badges** (`verification/badges.ts`): `PostCard.authorBadge`,
`PostComment.authorBadge` (in groups with a rule over the provider) and
`UserProfile.verificationBadges`, from `app_verification_badges`.

`memberships.source` is `'verification'` for a membership an `auto_join` rule
made, NULL otherwise (CHECK `memberships_source_check`). Only such rows are
ever removed by the rules.

## Connected apps at work (contracts §4–§5)

**The App API** (`routes/v1/app.ts`, `/api/v1/app/*`) answers bare JSON —
the shapes in docs/contracts.md, not `/api/v1`'s envelope — and keeps the
surface's error shape (`{ error: { code, message, fields } }`). Every route is
registered by `appRoute`, which declares the `app` visibility kind
(`http/define-route.ts`; `defineRoute` refuses that kind at boot) and runs
`requireAppToken` first. The routes are hidden from `openapi.json`. An invalid
body is `400 badRequest` with one `fields` entry per problem; a group the app
is not installed in is `404`.

- `GET /groups` → `{ groups: [{ id, slug, name, parentId, baseLocation }] }`.
  Ids are strings; `slug` is the legacy slug, else the id.
- `POST /posts` → `201 { id, url }` / `200` on a repeat. `author: {type:"app"}`
  writes as the bot; `{type:"user", sub}` writes as the person and needs a live
  consent **that includes the `posts` scope** AND an active, unsuspended
  membership, else `403 userNotEligible` and nothing is written in their name
  (the app may then post as itself — its choice, not Theta's). The consent
  is checked BEFORE the group is looked up as the person (OSO-1208), so a sub
  that never consented gets the same `403` whether or not they belong to a
  members-only group; a repeat `externalId` answers `200` before both.
  Either way `posts.via_app_id` is set. A person's post goes through the
  group's moderation (approval mode holds and flags it, the word list flags
  it); the app's own posts are trusted. A `[poll]` block in `body` → `400`.
  Idempotency key: `post:<externalId>`, else `card:<card's externalId>` (two
  namespaces, so neither can answer with the other's post), locked per
  (app, key) for the transaction and recorded in `app_posts`. A card's
  `externalId` already on another post → `409`.
- `GET /groups/:ref/posts?viewer=<sub>&cursor=&limit=` →
  `{ posts: [...], nextCursor }` and `GET /posts/:id/comments?viewer=<sub>&cursor=&limit=`
  → `{ comments: [...], nextCursor }` (`apps/reads.ts`): READING AS A PERSON.
  `limit` 1..50, default 20; a cursor is one group's (or one thread's), else
  `400 cursorMismatch`. Posts come in the group page's order (pinned first,
  then newest); a thread depth-first, as the web's, each comment with
  `parentId` (null on the post itself) and `depth`. One shape for both:
  `{ id, url, parentId?, depth?, author: { sub, name, picture } | null, title,
  text, createdAt, editedAt, commentCount? (posts), attachmentCount, viaApp:
  { name, postedAsApp } | null }`. `text` is the body as plain text (mentions
  as names, links as their text, emoji as `:shortcode:`), its paragraphs kept
  as blank lines and a line break as `\n`; `author` is null when anonymous, and no
  anonymous ref is sent.
  **Who may be read as**, in this order: the app is installed in the group (the
  post's group); `viewer` is a live user with a live consent to the app that
  includes `feed`; `viewer` is an ACTIVE member of the group, suspended or not.
  Not a non-member of a public group, nor an inherited parent-group admin, who
  both read on the web: the app is for the group's members, and this makes the
  read the membership check too. **Every refusal is the same `404 notFound`**:
  a distinct answer would tell the app which subs exist, which consented, and
  which groups it is not in.
  The read then runs AS the person, through the web's own reads
  (`groupFeedPage` + `assembleCards`, `threadPage` + `assembleThread`), with
  one difference: **held and hidden rows are left out for everyone**
  (`visibleOnly`), the author and moderators included, who see them on the web
  (OSO-582); so is the person's own still-transcoding post. An app may cache
  one person's read and show it to others, so unapproved content never leaves
  Theta this way. A held post's thread is a `404`, and `commentCount` counts
  only what every member sees. Group posts only: an event post's thread is a
  `404` (the group feed holds no event posts), and so is a comment's id — the
  read is a post's whole thread. A deleted comment kept for its replies comes
  back with `author: null` and empty `text`.
- `POST /posts/:id/comments` → `201 { id, url }` / `200` on a repeat
  (`apps/comments.ts`), with `{ author, body, externalId? }` and the same two
  authors as `POST /posts`. `:id` is a root post or a comment (a reply), as on
  `POST /api/v1/posts/{id}/comments`; `url` is the root post's page with
  `#kommentar-<id>`. Checked in this order: a repeat `externalId` → `200`
  with the earlier comment, before anything else (the key is the app's, so its
  URL is read as the app's bot, the same whichever author the retry names);
  for a person, a live consent that includes `posts` (`requireAppConsent`),
  else `403 userNotEligible`, BEFORE anything is read as them: the parent is
  read under their RLS, so reading it first would tell a member of a private
  group (403) from a non-member (404) without their consent. Then, read AS
  the author: the parent's group is installed and it is a group post (not an
  event's), else `404`; the thread is readable by the author
  (`requireReadableThread`), else `404`; for a person, an active, unsuspended
  membership (`requireAppMember`), else `403 userNotEligible` (readability
  before membership, as in the route). Nothing is written on a refusal. A
  `[poll]` block → `400`; an empty body → `422 bodyEmpty`. Then the web
  route's own `createComment` writes it (moderation, notifications, mentions,
  `publishPost`, read mark), with `posts.via_app_id` set and never anonymous.
  Moderation as on `POST /posts`: a person's comment goes through the group's
  (approval mode holds and flags it, the word list flags it); the app's own
  comment, by its bot, is trusted (`createComment`'s `moderate: false`).
  Idempotency key: `comment:<externalId>`, its own namespace in `app_posts`.
- `PUT /cards/:externalId` → `{ id }` (the `app_cards` id); the version moves
  on by one. Unknown (or another app's) → `404`; a body naming another
  `externalId` → `400`.
- `POST /notifications` → `{ delivered }`. Only the app's own people — a live
  consent to the app, or an active membership in a group it is installed in;
  everybody else (and deleted or bot accounts) is skipped and not counted. Type `appNotification` (1027): `data` keeps the app's name, logo,
  text (≤ 200) and href (absolute https or a `/path`, not `//`); the bell
  shows "<app>: <text>" with the app's logo (`Notification.app`). Governed by
  "Aktivitet", never mailed (`pushOnly`).

**On Theta's own wire.** `PostCard.viaApp` (`{name, logoUrl, postedAsApp}`)
and `PostCard.appCard` (the card with only the buttons the viewer may press,
and no audience lists), from one batched read in `assembleCards`
(`connectedAppsRepo.appExtrasFor`, skipped with the flag off). A stored card is
re-checked against `CardSchema` when it is read; one that fails renders as no
card.

**The card action** (`POST /api/v1/posts/:postId/card/actions/:actionId`, a
cookie-session mutation): the card and the action are read as the viewer (the
post's policy decides whether they may see it — 404 otherwise), the audience is
enforced (403), then one signed `dk.theta.card.action` goes to the app with a
5 s timeout, OUTSIDE any transaction. `200 {card, message?}` → checked
(CardSchema, same `externalId`) and stored; a 400/403/404/409/422 with
`{message}` → `appRefused` with that status and sentence, card unchanged;
anything else (timeout, 5xx, 401, an invalid card) → `502 appUnavailable`,
"<app> svarede ikke. Prøv igen."

**Events to apps** (`apps/events.ts`), built inside the transaction that caused
them and enqueued on `theta.app-webhook` after it commits:
`dk.theta.post.commented` (from `publishPost`, for any visible comment in a
thread whose root has `via_app_id`; `commentCount` is the root's
`reply_count`, the excerpt ≤ 140 plain characters, an anonymous comment's
author is "Anonym") and `dk.theta.group.member_joined` / `member_left` (from
`onMembershipChanged`: the verification rules with `source: "verification"`,
and `joinGroup`, the join route's re-admissions and the leave route with
`source: "manual"`; a pending application is neither) and `dk.theta.group.posted`
(from `publishPost`, a post or comment visible and not held in an installed
group's own feed, one event per app with a webhook: `subject: groups/<id>`,
`data: {group: {id, slug}, postId, rootId, url}`, ids only, `url` the root's
page with `#kommentar-<id>` for a comment; none for an event discussion, for
a comment on a root that is held, hidden or unpublished, for approving or
un-hiding, or for the app's own write (`via_app_id`), and
`post.commented` is unaffected). The job POSTs the event
signed per attempt (fresh `t`), and on a non-2xx or a timeout enqueues the next
attempt itself after 10 s, 1 min, 5 min, 30 min — five attempts at most, the
same event id each time (`retryLimit: 0` on every send: pg-boss's own backoff
cannot express the contract's ladder).

## `interop-admin` — the registry from a file

```sh
cd backend
pnpm interop:admin path/to/interop.json       # apply a file (the default form)

pnpm interop:admin disable app <slug>         # | disable provider <slug>
pnpm interop:admin enable  app <slug>         # | enable  provider <slug>

pnpm interop:admin remove  app <slug>                         [--yes]
pnpm interop:admin remove  provider <slug>                    [--yes]
pnpm interop:admin remove  install <app-slug> <group-ref>     [--yes]
pnpm interop:admin remove  rule <group-ref> <provider-slug> <require|auto_join> <claimPath> [--yes]
```

Every command runs on the owner connection (`DATABASE_ADMIN_URL`), in **one
transaction**: an unknown slug, group, rule or provider, or an unset `env:`
secret, rolls everything back and exits 1 with a one-line message. A command
line that is none of the above prints the usage and exits 1. The logic is in
`admin.ts` (`applyInteropConfig`, `disableApp`, `removeApp(ctx, slug, {
dryRun })`, …, each returning a summary); the tool only parses argv
(`parseAdminArgs`) and prints.

**Idempotent and additive.** Apps and providers upsert by `slug`, rules by
(group, provider, kind, claimPath), installations by (app, group). Running the
same file twice leaves the same rows (ciphertexts too: a stored secret that
still decrypts to the configured value is kept). Nothing the file does not
mention is deleted — removing is its own command (below). And an apply never
switches anything on or off: `disabled_at` is not in the format, and when the
file names an app or provider that is disabled, the apply prints one warning
line per item and leaves it disabled.

For every app it also ensures the app's **bot account**: an `is_bot` user named
after the app (`first_name` = app name, e-mail `app-<slug>@bots.theta.invalid`,
no password — the shape of a group bot), linked as `connected_apps.bot_user_id`
and made an active member of every group the app is installed in, because
posting "as the app" is posting as that account. An existing membership row of
the bot's is left as it is.

### Format

```jsonc
{
  "apps": [
    {
      "slug": "my-app",                         // [a-z0-9-], the upsert key
      "name": "My App",                         // shown as "via My App"; the bot's name
      "description": "…",                       // optional
      "logoUrl": "https://…/logo.svg",          // optional
      "clientId": "my-app",                     // OIDC client_id, unique
      "clientSecret": "env:MY_APP_CLIENT_SECRET",          // stored as a verifier only
      "redirectUris": ["https://my-app.example/auth/callback"],
      "postLogoutRedirectUris": ["https://my-app.example/"],   // optional, default []
      "webhookUrl": "https://my-app.example/api/hooks/theta",   // optional
      "webhookSecret": "env:THETA_TO_MY_APP_SECRET",            // optional, encrypted
      "installInGroups": ["some-group", "123456789012345"]      // group refs, optional
    }
  ],
  "providers": [
    {
      "slug": "idp",                            // the upsert key; in URLs /me/verifications/idp
      "name": "Some Association",
      "shortName": "SA",
      "issuer": "https://idp.example/oidc",
      "clientId": "theta",
      "clientSecret": "env:IDP_CLIENT_SECRET",  // encrypted (Theta must send it)
      "scopes": "openid profile email membership",   // string, or an array that is joined
      "badgeClaim": "theta_badge",              // optional
      "verifyLabel": "Bekræft medlemskab",
      "signupLabel": "Bliv medlem",             // optional
      "webhookSecret": "env:IDP_TO_THETA_SECRET"     // optional, encrypted
    }
  ],
  "rules": [
    { "group": "some-group", "provider": "idp", "kind": "require",   "claimPath": "member", "equals": true },
    { "group": "some-group", "provider": "idp", "kind": "auto_join", "claimPath": "chapter.code", "equals": "north" }
  ]
}
```

- Every top-level key is optional; unknown top-level keys are refused.
- **Secrets** (`clientSecret`, `webhookSecret`) are a literal or `"env:NAME"`,
  read from the environment when the tool runs. Prefer `env:` — the file then
  holds no secret and can be committed.
- **Group refs** (`installInGroups`, `rules[].group`): an all-digit ref is a
  group id; anything else is the group's `legacy_slug`, matched
  case-insensitively, as a `/groups/:ref` path matches it. Deleted groups do not
  resolve.
- `rules[].provider` is a provider slug, from this file or already stored.
- `kind` is `require` or `auto_join`; `claimPath` is a dot path into the
  provider's claims; `equals` is any JSON value, compared for JSON equality.

### Disabled and removed

**Disable: a disabled app or provider stops talking to the world, and Theta
keeps everything it knows.** `disable app|provider <slug>` sets `disabled_at`
(drizzle/0117; NULL is enabled), `enable` clears it. Both are idempotent and
print the new state; they need no `--yes`, since they are reversible. Nothing
is deleted, so enabling again restores everything as it was — the same
consents, tokens, grants, cards, verifications and memberships.

A disabled **app**:

- is an unknown OIDC client. The adapter's `Client` lookup answers nothing for
  it, and oidc-provider asks the adapter on every request that names a client
  (it caches a built Client only by a hash of the metadata): authorize fails,
  the token endpoint says `invalid_client`, and its people's access tokens stop
  working at userinfo (`invalid_token`, from the token's client lookup);
- gets 401 `unauthenticated` on the App API (`requireAppToken`), as an
  unregistered client does;
- keeps its cards, `via` chip and logo, but the cards are drawn without
  buttons (`appExtrasFor` → `cardForViewer`), and a press that comes anyway is
  `502 appUnavailable` — "<app> er slået fra lige nu." — without asking the app;
- hears nothing: no webhook event is enqueued for it, and a delivery already
  queued ends unsent and is not retried (`runAppWebhookJob` →
  `skipped`, `reason: appDisabled` in its log line). Enabling it does not
  replay what happened meanwhile;
- stays in Indstillinger → Forbundne apps, marked "Deaktiveret"
  (`ConnectedAppSummary.disabled`), so a person can still withdraw their
  consent.

A disabled **provider**:

- is left out of `GET /verification-providers`;
- starts no verification: `/me/verifications/:slug/start` and `…/callback`
  send the person back to `returnTo?verificeringsfejl=mislykkedes` (the notice
  takes names only from the API, and the API no longer lists the provider, so
  it cannot say "Bekræftelse via <navn> er lukket");
- is not heard from: `POST /hooks/verification/:slug` answers 404, as for an
  unknown provider;
- **freezes what Theta knows through it.** Its verifications, badges, rules
  and memberships stay exactly as they are, and its `require` rules keep
  gating joins (`joinRequirementsFor` still reads disabled providers). A group
  that requires a disabled provider is therefore closed to new members until
  the provider is enabled again or the rule removed — the safe direction. A
  person can still remove their own verification (`DELETE
  /me/verifications/:slug`).

**Remove: removing configuration never removes a person from a group.**

- **Without `--yes`, `remove` is a dry run**: it prints the row counts per
  table it would delete or change, and the memberships per group that would
  become manual, changes nothing, says "dry run — pass --yes to apply" and
  exits 0. It is the real removal run inside a savepoint that is rolled back
  (`interopRepo.withDryRun`), so the counts are the ones `--yes` will produce.
- `remove app` deletes the `connected_apps` row (installations, consents,
  cards and `app_posts` cascade; its posts stay and lose `via_app_id`), every
  `oidc_payloads` row for its client (tokens, codes and grants carry
  `clientId`, an interaction `params.client_id`; a person's session only loses
  the app's entry in `authorizations`), and its bot's memberships, so the dead
  bot leaves the member lists. The bot account itself stays — it authored
  posts — and so does a membership row a moderator BANNED it with. Queued
  webhook deliveries end unsent (`skipped`, `appRemoved`); the dry run counts
  those not yet started (`created`, `retry`) in pg-boss's table.
- `remove install` deletes the installation and the bot's membership in that
  group. The App API then 404s the group; existing posts and cards stay.
- `remove rule` deletes the rule. Then each ACTIVE membership the rules made in
  the group (`source = 'verification'`) is judged against the rules that REMAIN,
  with the person's live verifications and the rules run's own test
  (`rulesAdmit` in `verification/rules.ts`: an `auto_join` rule holds and every
  `require` rule holds). One that would no longer hold becomes manual
  (`source = NULL`): nobody is removed, now or by a later rules run, which
  never touches a manual membership. One that still holds stays the rules' to
  manage. A group left with no `auto_join` rule therefore turns all of them
  manual. A banned or pending rule-made row is left as it is — the rules run
  never removes one either. No member_left/joined event is sent: nobody left.
- `remove provider` deletes the provider (its `user_verifications` and rules
  cascade) and settles every group that had one of its rules the same way —
  judged without the provider's verifications, which went with it.

**An apply recreates what `remove` deleted** if the file still lists it — with
a new id (for an app, the same bot account, found by its address). Take it out
of the file too, or remove it again.
