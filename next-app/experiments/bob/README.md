# Experiment: Bob, the group's feta (`bob`)

A little pixelated cube of feta who lives on a group page: he stands on the
group's tab row, under its card, and hops (sometimes inches, shuffles or tips
over) back and forth. You can poke him (four quick pokes make him grumpy and he
moves away), pick him up and drop or throw him within the card, and his eyes
follow your pointer. Left alone he looks around, blinks, stretches and naps. No
games, nothing to feed, nothing he needs. He is silent.

- **Grant:** per GROUP, `bob` (`/admin` → a group's experiments). Staff only.
- **Switch:** the grant reveals a switch for the group's admins on the group's
  Indstillinger page, under "Eksperimenter". It starts OFF; Bob shows only once
  an admin turns it on (`GET`/`PUT /groups/{ref}/bob`, table `group_bob`).
- **Who sees him:** everyone who may see the group's content, signed in or not.
- **Nothing about him is stored.** Each viewer's Bob lives in their browser; no
  position, pokes or counts reach the server. "Læg Bob i seng" (right-click or
  long-press him) tucks him away in that browser, per group
  (`localStorage` `theta:bob:asleep:<groupId>`); the "zzz" in the card's
  corner wakes him.
- **Covers a tab:** he stands in front of the tab row, so the tab he stands on
  is his to click until he moves or someone drags him off. Accepted.
- **Reduced motion:** he stays put, still blinks, watches and squishes (less).
- **Web only.** The app shows no Bob.
- Design sheet with the four looks that were considered (Crumbly won):
  https://claude.ai/artifact/FNz5sUzUS6aT9JuffvU3U7

## What is in here

| file | what |
|---|---|
| `engine.ts` | Bob himself: drawing (a 24×24 sprite at 3×), squash and stretch, gaits, gravity, pokes, drag and throw, eyes, naps. No React |
| `Bob.tsx` | `BobStage`, the box around the card and tabs he lives in; his canvas, his button and his menu; the "zzz" |
| `BobSetting.tsx` | the group admins' switch on Indstillinger |
| `useBob.ts` | `GET`/`PUT /groups/{ref}/bob`, and the per-browser "asleep" |
| `messages.ts` | its UI text (kl is Danish until reviewed) |
| `__tests__/` | tests for the above |

## Touch points

- `next-app/components/GroupHeader.tsx` — `<BobStage>` wraps the card and the tab row — remove the wrapper and its import, leaving `<Card>` and the `TabRow` block as they were
- `next-app/components/__tests__/GroupHeader.test.tsx` — mocks `BobStage` as a bare wrapper — remove the mock
- `next-app/components/__tests__/GroupHeader.en.test.tsx` — the same mock — remove it
- `next-app/app/grupper/[slug]/admin/indstillinger/SettingsBody.tsx` — `<BobSetting group={group} />` after the rules section — remove it and its import
- `next-app/app/grupper/[slug]/admin/indstillinger/__tests__/SettingsBody.test.tsx` — mocks `BobSetting` away — remove the mock
- `next-app/app/grupper/[slug]/admin/indstillinger/__tests__/SettingsSaveBar.test.tsx` — the same mock — remove it
- `next-app/app/admin/experiments/page.tsx` — the `bob` entry in `GROUP_FEATURE_TEXT` — remove the entry
- `next-app/lib/i18n/messages/admin.ts` — `bobFeature`, `bobFeatureIntro` — remove
- `backend/` — see `backend/src/experiments/bob/README.md`

## Removing it

1. Undo every touch point above, and the backend's (its README).
2. Delete this folder.
3. Viewers keep a dead `localStorage` key per group they put him to bed in
   (`theta:bob:asleep:<id>`); harmless, nothing reads it.
4. `node scripts/check-experiments.mjs`, then typecheck, lint, `test:coverage`.
