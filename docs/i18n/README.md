# UI languages (Danish, English, Greenlandic)

Theta's UI is written in Danish; English and Greenlandic (Kalaallisut, `kl`)
are translations. **Only UI text is translated.** Posts, comments, group
names, people's names, changelog lines and anything else a person wrote stay
as written. The terms come from [glossary.md](glossary.md) (English) and
[glossary-kl.md](glossary-kl.md) (Greenlandic, with how each term was
verified).

## How a language is chosen

| where | order |
|---|---|
| web (`next-app`) | `theta_locale` cookie → Danish |
| backend (everything that reads `currentLocale()` in a request: API errors, the notification list, dates in server-written texts, the fallback language of invitation mails, the OIDC pages) | the signed-in user's `locale` → `theta_locale` cookie → Danish |
| backend (email, push) | the recipient's `users.locale` → Danish |
| native (`mobile/`) | `me.locale` → the answer given on this phone → Danish |

**The web starts in Danish** (OSO-1605). `Accept-Language` is not a guess at
the page's language any more; it only decides who is asked. A signed-out
browser with no `theta_locale` cookie, whose first `Accept-Language` entry is
not Danish, gets a small card over `/login`, `/login/opret-konto` and
`/login/forgot-password`, and over the pages a newcomer signs up on
without the login: `/invitationer/link/<token>`,
`/invitationer/personlig/<token>`, `/invitationer/messenger/<token>` and
`/opret-faellesskab`. The page is there underneath, in Danish; the card is
at the top of a phone and bottom right on a desktop, takes no focus and has
no backdrop. Dansk, or Kalaallisut for a Greenlandic browser and
English for any other (`languageToOffer` in `next-app/lib/i18n/server.ts`,
decided on the server so the card comes with the first paint;
`app/login/LanguageQuestion.tsx`). Every answer is written to the cookie, so
it is asked once: the other language reloads the same address in it, while
Dansk writes Danish and only closes the card. ✕ and Esc mean "not now in this
browser": Danish in the cookie, but no answer for the account (below). A link that signs
somebody in (`/login/opret-konto/<token>`,
`/opret-faellesskab/bekraeft/<token>`, `/u/activate-account/<token>`,
`/u/password-reset/<token>`, `/tilmelding/<token>`) gets no card,
nor do public group pages: a browser such a link signs in
before any answer is asked at its next login, as in the app. Inside the
native app's web tabs nothing is asked (the app asks for itself), and with
`THETA_I18N` off nothing is either. Earlier builds wrote their
`Accept-Language` guess into the cookie for every browser; those cookies stay
and keep speaking for their browsers.

`users.locale` is written by the setting, which writes both the cookie
and `users.locale` (`PATCH /me`), and by the answers given before a login:
the app's, and the web question's. **A guess is never stored.** The web
question marks its answer in `localStorage` (`theta_locale_answered`), because
a cookie cannot tell an answer from an earlier build's guess; `LocaleSync`
gives the page's language to the next account that signs in there with
`locale` `null`, once, and drops the mark. Signup leaves it
`null` (Danish), and a mail sent in direct answer to a request, such as the
activation mail after an open-link signup, uses that request's language
without storing it. A web client that finds `me.locale` set to something other
than the cookie adopts `me.locale`, so a choice made on one device follows
the person to the next. Inside the native app's web tabs the web writes no
cookie, so they agree with the native screens. A cookie an earlier build wrote
there stays until it expires.

The web and the backend read different first sources, so for a moment they
can disagree: a signed-in browser whose cookie says one language while
`users.locale` says another renders the page in the cookie's language but
gets API errors and notification lines in the account's — until `LocaleSync`
adopts `me.locale` and reloads. `PATCH /me {locale}` answers in the new
language; a sign-in answers in the language the request arrived with.

A few messages have a rule of their own:

| message | language |
|---|---|
| an invitation to an address with no account | the inviter's (the request's) |
| link previews: `openGraph`, og-images, `twitter` | always Danish; the tab `title` still follows the reader |
| the GDPR data-export zip, the bot's fallback reply, the operator feedback alert | always Danish |
| an admin's pre-filled feedback-reply subject | the admin's UI language |

**It's hidden until it's complete.** Without `THETA_I18N=1` in the Next.js
environment, every request is Danish and the setting isn't shown. `cookies()`
is still read, so no route is prerendered and the flag can be switched on at
runtime. The backend and the app need no flag: they only
act on a cookie or a `users.locale`, and with the flag off the web writes
neither: the language setting and the question before the login are both
hidden. The native app
cannot read the flag, so its Udseende screen shows the setting always and
writes `users.locale` directly.

## Writing UI text: the rule

**No UI text inline.** Every string a person can read goes in a messages
module: JSX text, `aria-label`, `placeholder`, `title`, `alt`, page titles,
toasts, error fallbacks, and a date or number formatted for display.

### Web

```ts
// next-app/lib/i18n/messages/groups.ts
import { defineMessages } from "../core";

export default defineMessages({
  da: {
    join: "Bliv medlem",
    members: (n: number) => (n === 1 ? "1 medlem" : `${n} medlemmer`),
  },
  en: {
    join: "Join",
    members: (n) => (n === 1 ? "1 member" : `${n} members`),
  },
  kl: {
    join: "Ilaasortanngorna",
    members: (n) => (n === 1 ? "ilaasortaq 1" : `ilaasortat ${n}`),
  },
});
```

```tsx
// a client component ("use client")
import { useT, useLocale } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groups";

const t = useT(m);
<button>{t.join}</button>
<span>{t.members(group.memberCount)}</span>

// a server component, page or generateMetadata
import { getT } from "@/lib/i18n/server";
const t = await getT(m);
```

- **Each messages module covers one area** (`groups`, `composer`, `settings`,
  …) and has one owner at a time. `common` holds the words every screen uses
  (Save, Cancel, Delete, …), so use it before adding a new copy of them.
- **`en` and `kl` are typed from `da`.** A missing or extra key, or a
  function with different parameters, fails `tsc`. The test
  `lib/i18n/__tests__/messages.test.ts` also fails an English or Greenlandic
  string that still contains æ, ø or å (Greenlandic spelling has none of the
  three; a loanword is respelled, *fili*, *konto*).
- **Zod's own field errors have no Greenlandic**: a request in `kl` gets
  Zod's Danish messages (`backend/src/config.ts`). Hand-written messages are
  in all three languages.
- **An experiment may stay Danish for Greenlandic readers** by passing the
  Danish object itself as its `kl` side (`kl: da`, as
  `experiments/channels/messages.ts` does) and saying so in its own text.
  The test recognises the identical object and skips its Danish-letter check;
  a copy with Danish in it still fails.
- **Greenlandic nobody has reviewed is shown in Danish** (OSO-1646). We
  write texts faster than the translator can read them, so a module lists
  the keys whose Greenlandic is still a draft in `klPending`, and a
  Greenlandic reader gets their Danish side. **A new text, or a Danish text
  you reword, goes on the list in the same commit**, with its Greenlandic
  draft written as usual: the draft is what the translator reviews on
  oversaet.theta.dk, and the key leaves the list when she has approved it.
  The language setting tells Greenlandic readers that what is missing is in
  Danish. The test skips the Danish-letter check for a key on the list.
- **A component with no `"use client"` that is rendered from a server
  component** can't call a hook. If it has text, give it `"use client"`.
  A server component can pass it only serialisable props, so this is always
  safe. Pages and layouts that are server components use `getT`.
- **Dates and numbers:** use `INTL_TAG[locale]` and never `"da-DK"`. The
  helpers in `lib/dates.ts` take the locale as a parameter.
- **A sentence with a link or bold word in it** is one message function that
  returns JSX, in a `.tsx` messages module. Don't split it into three strings.
- **Don't build sentences from pieces.** Pass values into one message
  function instead.
- **Tests don't change.** Without a provider, `useT` renders Danish, so a
  converted component renders exactly what it did before. If a test has to
  change, the conversion changed behaviour.
- **Content stays out.** `lib/changelog.ts`, the privacy policy's legal text,
  seeded example text and anything read from the API is not UI.

### Finding what's left

```sh
cd next-app
node scripts/i18n-scan.mjs                 # per-file counts
node scripts/i18n-scan.mjs --list app/feed # every hit, file:line
```

It's a heuristic: it finds JSX text, human-readable attributes, anything with
æ/ø/å, `useTitle(…)`, `errorText(…)` and `"da-DK"`. It **misses** short
Danish strings without æ/ø/å in plain code (`setError("Fejl")`), so read the
file as well. Mark a deliberate exception with `// i18n-ignore`.
`pnpm ratchets` fails if the total ever grows (`i18nLiteralMax`).

### Backend

Same shape: `backend/src/lib/i18n.ts` has `defineMessages`, and `t(messages)`
picks the current request's locale from an `AsyncLocalStorage`, so a module
deep inside a route doesn't need the request passed in. Outside a request (mail
and push jobs), wrap the rendering in `withLocale(recipient.locale, …)`. Zod's
built-in messages follow the same locale. Messages modules live in
`backend/src/messages/<area>.ts`.

A mail built inside a request for SOMEBODY ELSE (a password reset, an
invitation, an admin's reply) would otherwise come out in the requester's
language, so wrap it in the recipient's `withLocale` too. A mail to an address
with no account is Danish.

### Native

`mobile/src/i18n/` is a copy of the web module's core (`defineMessages`,
`INTL_TAG`), with its own React half: messages modules in `mobile/src/i18n/messages/`, and
`useT(messages)`, `useLocale()` and `useIntlTag()` from `mobile/src/i18n`.
`app/_layout.tsx` sets the locale from the signed-in person's `me.locale`.
Before that, a phone whose language is not Danish is asked once, at its first
launch and before the login: Dansk, or Kalaallisut on a Greenlandic phone and
English on any other (OSO-1605, `mobile/src/i18n/phone.ts`). The answer is kept
on the phone and the login screens speak it; it is not a guess, so an account
with no `locale` is given it once (`PATCH /me`), and an account that has one
keeps it. A Danish phone is never asked, and with no answer it's Danish. Fixture mode is Danish too, unless
`localStorage.theta_fixture_locale` says `en` or `kl` on the web target. A
helper outside React
takes the locale as a parameter (`separatorLabel(iso, locale)`).
`node scripts/check-i18n.cjs` fails an English or Greenlandic string with æ, ø
or å in it, and a module with no `kl` block.

## Reviewing translations

Native speakers review the translations in a separate app that lives in the
private repo
[osogdata/theta-translation-review](https://github.com/osogdata/theta-translation-review).
It is served at https://oversaet.theta.dk, but only while a review round is
open. The app reads the messages modules and glossaries from a checkout of
this repo. It never writes code itself: a reviewer's corrections come back as
a report, and someone turns that into a PR here.

To show reviewers each text in context, the app screenshots a **capture
build**. That is a web build with `NEXT_PUBLIC_I18N_CAPTURE=1`, or a native
bundle with `EXPO_PUBLIC_I18N_CAPTURE=1`, where every message carries an
invisible marker naming its module and key
(`next-app/lib/i18n/capture.ts`, `mobile/src/i18n/capture.ts`). No other build
calls the capture code. If you change how the markers are made, change the
review app's `catalog.ts` with it.
