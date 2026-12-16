# AGENTS.md

The conventions for changing this code, for people and coding agents alike, are
in [CONVENTIONS.md](CONVENTIONS.md). Read it before making a change.

## Accessibility rules CI enforces

`Accessibility AA` blocks merging: every WCAG 2.1 level A and AA criterion,
checked by machine (colour contrast, jsx-a11y lint, source scans, axe on
rendered parts): new code may not break what these held before. There is no
checklist to tick. `Theta accessibility rules` shows red but does not block: 7:1
text everywhere, every tappable thing outlined in Windows high contrast and Høj
kontrast, a chosen state not shown by fill alone, photos marked for Smart
Invert, colour tokens instead of raw colours. Run
`node scripts/a11y/check.mjs aa` and `node scripts/a11y/check.mjs house` before
you push. Each failure says what broke, where and how to fix it; the details,
and how to update a ratchet, are in
[CONVENTIONS.md](CONVENTIONS.md#accessibility-rules-ci-enforces).

## Ofte stillede spørgsmål: check the answers before a PR

The answers on `/om/greatest-feedback` live in the database, not in the code:
site admins edit them in Redigér, so a PR cannot change them. Before you open
or push to a PR that changes what members see, read the live answers
(`curl https://app.theta.dk/api/v1/feedback-faq`, public) and check each one
against the change: a renamed button, a moved setting, a feature added or
taken away.

- **Tell the developer in your session** which answers no longer match, why,
  and a suggested new wording for each.
- **Write it in the PR description**, under `FAQ:`, so a site admin can
  update the answers in Redigér when the PR is merged. If none are affected,
  write `FAQ: unaffected`.
