# Experiment: Opkald (`calls`) — OSO-1655, OSO-1656

Voice and video calls from a direct message, and group calls in a group DM,
over LiveKit. This folder is the web side: the opt-in card, the API layer, the
call session, and the screens (1:1 call, incoming ring, group lobby and grid,
mini window), the thread's call items and the inbox's missed-call line.

- **Grant:** `calls` (`/admin`). **Opt-in:** on the server, `me.enabledExperiments`,
  switched on `/indstillinger/eksperimentelt`. Both people in a 1:1 call need it.
- **Without the active experiment:** no call buttons, no poll, no overlay.
- **Inside the Expo app's WebViews** (the root layout's `inApp`, `data-native-shell`): the same, except
  that the thread's call items keep their text (without their buttons).
- **Device id:** `web-<uuid>`, made once per browser, `localStorage` key `theta:calls:device`.
- **Backend:** `backend/src/experiments/calls/` — its README covers the routes and tables.

## What is in here

| file | what |
|---|---|
| `constants.ts` | timings, limits and geometry |
| `messages.ts` | its UI text (da + en + kl; every key on `klPending`) and `nameList` |
| `api.ts` | the `/calls` and `/conversations/{id}/calls` requests, throwing `ThetaError` |
| `deviceId.ts` | `callDeviceId()` |
| `useCallQueries.ts` | `useIncomingCall` (the poll) and `useCallDetail` (one read) |
| `session.ts` | `CallSession`: one call on a LiveKit room (permission check, ring, signals, poll fallback, hold, hang-up) and its snapshot |
| `CallProvider.tsx` | `CallProvider` and `useCalls`: the tab's one session, the incoming ring, the overlay slot |
| `useIncomingRing.ts` | where a ring comes from: poll, service worker message, `?opkald=` |
| `titleFlash.ts` | flashes the tab title while it rings in the background |
| `media.ts` | `preflight`: the mic/camera permission check before any call is made |
| `tones.ts` | ringback (plays `public/sounds/ringback.flac` with one looping buffer source; the 425 Hz beep if it cannot), busy, incoming and end beeps, with Web Audio |
| `ringbackTune.ts` | the ringback's score: notes and arrangement (intro + looped verse; `sax`, used, or `plain`) as pure lists of events. Only `next-app/scripts/render-ringback.mjs` and the tests use it |
| `ringbackFile.ts` | the ringback file's URL and loop points, written by `render-ringback.mjs` |
| `stats.ts` | `StatsSampler`: WebRTC stats every 5 s, summed up for `POST /calls/{id}/stats` |
| `CallScreen.tsx`, `IncomingScreen.tsx`, `PermissionSheet.tsx`, `CallLayer.tsx` | the 1:1 call, the ring, the blocked-permission sheet, and their full-screen dialog layer |
| `CallControls.tsx`, `TogglePill.tsx`, `LocalPip.tsx`, `VideoTile.tsx`, `icons.tsx` | control row (with the audio-output menu), toggle pill, draggable local PiP, video element, icons |
| `fling.ts`, `useEdgeDrag.ts`, `useAutoHide.ts`, `useCallPeer.ts` | PiP edge projection, the shared corner-window drag, chrome auto-hide, name and picture from the conversation |
| `MiniWindow.tsx`, `HeaderCallButtons.tsx` | the minimised 160x90 call window, the call buttons of a thread header |
| `Lobby.tsx`, `GroupGrid.tsx`, `GroupTile.tsx`, `OverflowStrip.tsx`, `JoinLeaveBanner.tsx`, `ParticipantSheet.tsx` | the group lobby, the group call (grid, strip, speaker page), one tile, join/leave banners, the participant sheet |
| `gridLayout.ts`, `useEntered.ts`, `useFlip.ts` | which tiles, in what shape, how big their pictures; the first-frame flag for mount transitions; the 300 ms slide of moved tiles |
| `CallItem.tsx`, `callItemText.ts`, `MissedCallPreview.tsx` | a call's line in the thread (with call back / Deltag), its text mapping, the inbox's missed-call line |
| `admin/` (`AdminCallsPage.tsx`, `useAdminCalls.ts`, `messages.ts`) | `/admin/opkald`: the newest calls (`GET /admin/calls`), each with its participants' stats, feedback and event log; its hook and its text |
| `__tests__/` | tests for the above |

The ringback is a four-bar intro, then the first verse of Carl Nielsen's "Jens Vejmand" (1907) looped as a bossa chiptune: Nielsen died in 1931, so the melody is public domain, and no lyrics are used.

## Touch points

- `next-app/app/indstillinger/eksperimentelt/page.tsx` — the Opkald card (shown when granted) — remove the card and its imports
- `next-app/next.config.ts` — `Permissions-Policy` opens `camera=(self)` for video calls, and `/hooks/livekit` is rewritten to the backend for a LiveKit outside the cluster — set it back to `camera=()` and drop the rewrite
- `next-app/lib/__tests__/frame-headers.test.ts` — asserts `camera=(self)` — set it back to `camera=()`
- `next-app/app/beskeder/ConversationHeader.tsx` — renders `<HeaderCallButtons>` between the info button and the menu — remove the element and its import
- `next-app/app/layout.tsx` — wraps the page tree in `<CallProvider inApp>` just inside `ChatDockProvider` — remove the wrapper and its import
- `next-app/app/beskeder/MessageBubble.tsx` — a system message with a `call` renders `<CallLine>` (the old line is its fallback) — render the old line and drop the import
- `next-app/app/beskeder/LastMessagePreview.tsx` — `call_missed` renders `<MissedCallPreview>` — return the generic line and drop the import
- `next-app/public/sw.js` — the `call_ring` branch of the `push` handler, `closeExpiredCallRings` on every push, and the click on a run-out ring dropping `?opkald=` (`callRingExpired`) — remove the branch, both functions and their calls
- `next-app/lib/__tests__/sw-call-ring.test.ts` — tests that branch — delete the file
- `next-app/lib/notice.ts` — `showNotice(text, link?, { ms })`: the full call's toast holds 8 s — drop the `opts` parameter (the default stays 5 s)
- `next-app/lib/__tests__/notice.test.ts` — tests `ms` — drop that test
- `next-app/scripts/render-ringback.mjs` — renders `ringbackTune.ts` to the ringback file and writes `ringbackFile.ts` (`cd next-app && node scripts/render-ringback.mjs`, needs ffmpeg) — delete the script
- `next-app/public/sounds/ringback.flac` — the rendered ringback, intro + one verse, 44.1 kHz mono — delete the file
- `next-app/ratchets.json` — `rawFetchAllowlist` lists `experiments/calls/tones.ts`, which fetches the ringback file (not a backend call) — drop the entry
- `next-app/app/admin/opkald/page.tsx` — re-exports `AdminCallsPage`; delete the folder
- `next-app/components/AdminSection.tsx` — the "Opkald" row in the admin menu and `AdminCallsLoading`; remove both
- `next-app/lib/i18n/messages/admin.ts` — `navCalls` (and the grant row's label, see the backend README); remove the key
- `next-app/package.json` — the `livekit-client` dependency, used by the call screens — remove the dependency

## Removing it

1. Undo every touch point above, and the backend's (its README).
2. Delete this folder, and `livekit-client` from `next-app/package.json`.
3. Readers keep one dead `localStorage` key (`theta:calls:device`); harmless.
4. `node scripts/check-experiments.mjs`, then typecheck, lint, `test:coverage`.
