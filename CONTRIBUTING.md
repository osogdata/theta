# Contributing

Thank you for your interest in Theta.

**We don't accept external contributions yet.** Only the team can open pull
requests, and issues are turned off. That will change; see below.

- **Feedback, questions, ideas:** write to [support@theta.dk](mailto:support@theta.dk).
- **Security issues:** see [SECURITY.md](SECURITY.md). Please don't report them
  in public.

## Before we open up

We want to accept contributions, in stages:

1. **Public bug reports:** issues turned on, with templates and a code of
   conduct, and someone answering them.
2. **Invited contributors:** translators, partner organisations and a few
   developers we know, sending pull requests.
3. **Open contributions:** anyone.

The first thing that has to be settled is licensing. We distribute the mobile
app through Apple's and Google's app stores, which we can do because Os & Data
holds the copyright to all of the code. Before we merge code from anyone else,
we have to settle how contributions are licensed so that stays possible.
Most likely that means a licence exception permitting app-store distribution,
with commits signed off under the
[Developer Certificate of Origin](https://developercertificate.org/). Until
that is in place we can't merge outside code, however good it is.

When this changes, this file will say so.

## Running it locally

The [README](README.md#getting-started) has the steps; they work from a fresh
clone with nothing but Node, pnpm and Docker. Project conventions are in
[CONVENTIONS.md](CONVENTIONS.md).

## Licence

Theta is licensed under the GNU Affero General Public License, version 3 or
(at your option) any later version: SPDX identifier `AGPL-3.0-or-later`. See
[LICENSE](LICENSE) and [NOTICE](NOTICE).

Source files don't carry a licence header. The repository-level licence covers
them. A file that needs a header can use:

```
// SPDX-License-Identifier: AGPL-3.0-or-later
```

The Theta name and logos are not covered by the code licence; see
[TRADEMARKS.md](TRADEMARKS.md).
