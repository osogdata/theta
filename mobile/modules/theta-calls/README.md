# theta-calls — local Expo module — OSO-1657

CallKit, PushKit and LiveKit for Theta calls. iOS above; Android (OSO-1658, `platforms: ["apple", "android"]`) has the same JS surface, see `## Android`. The experiment, its gate and its screens: `mobile/src/experiments/calls/`.

## JS surface (`index.ts`)

`setSession` (`{token, apiBase, locale, haptics, avatar}`; `avatar` is your own picture's path for Android's camera-off
self-PiP, iOS ignores it), `startCall`, `joinCall`, `minimise`, `callCapabilities`, `currentCall`, `currentVoipToken`, and the events
`callState`, `voipToken`, `openConversation`. The default export is `null` on the web, in Expo Go and on old
binaries: always go through `callsAvailable(me)`. Android adds members that are absent on iOS and in older binaries, so
guard each call: `callHealth?()`, `openCallSettings?(what)` (A11) and, in debug APKs only, `debugTools` and `debugKill?()` (A3).

## Rulings

R1–R15 of `2026-12-02-calls-ios` (session in its own keychain item, ids as numbers, generated native strings,
LiveKit through CocoaPods at exactly 2.20.1, APNs env read at run time, and so on). They are referred to by
number in the code.

## Layout

- `app.plugin.js` — `voip` and `audio` background modes, the LiveKit podspec source in the Podfile; throws when `aps-environment` is missing
- `ios/Core/` — the Swift that needs no iOS; `swift-tests/` runs it on Linux: `node scripts/check-calls-swift.cjs` (Docker, a local gate)
- `ios/Resources/` — becomes the `ThetaCallsResources` bundle: `CallStrings.json` (`scripts/gen-call-strings.cjs`),
  `Sounds/*.wav` (`scripts/gen-call-tones.cjs`, R11) and `Sounds/ringback.caf` + `ringback.json` (the web's rendered
  ringback as ALAC with its loop points, same script, Ruling D), `CallKitIcon.png` (120×120 template, the alpha of
  `mobile/assets/android-icon-monochrome.png`)
- The call screens' icons are the web's (`next-app/experiments/calls/icons.tsx`), on both platforms: `scripts/gen-call-icons.cjs`
  writes `ios/Resources/CallIcons.json` (drawn by `ios/UI/CallIcons.swift` through `ios/Core/SVGPath.swift`) and
  `android/src/main/res/drawable/ic_call_*.xml` (`--check` in `check-calls.cjs`). No SF Symbols or Material Symbols in a call
  screen; a new icon goes in the script, never by hand
- `ios/CallCenter.swift` — the main-actor hub: CallKit before PushKit at launch (`ThetaCallsAppDelegate`), the one
  `CallController`, CallKit actions and audio activation routed by UUID; `JSBridge` is what JS reads and hears
- `ios/PushRegistry.swift`, `ios/CallKitProvider.swift` — PushKit and CallKit; every VoIP push reports a call
- `ios/CallController.swift` — runs one `CallMachine` and performs its effects; `ios/LiveKitRoom.swift` turns
  LiveKit into machine events; `ios/AudioSession.swift` keeps the audio session CallKit's (LiveKit's automatic
  configuration off, its engine off until `didActivate`; the speaker and the mode mid-call); `ios/Tones.swift` (the
  ringback through `AVAudioEngine`: the intro once, the verse looped); `ios/StatsSampler.swift` (5 s samples for
  `POST /calls/{id}/stats`)
- Telemetry (iOS): `ios/CallSentry.swift` starts native Sentry from `ThetaCallsAppDelegate` before CallKit and PushKit
  (DSN: Info.plist `ThetaCallsSentryDSN`, written by `app.plugin.js` from `mobile/sentry-dsn.json`; off in debug builds);
  `ios/Core/CallLog.swift` is each controller's event log (codes only, newest 300), sent as the stats' `log` with
  `endCause` and added as breadcrumbs; a failed call is one Sentry event. A call that reached active and ended is kept
  in UserDefaults (`EndedCall`) for JS `takeEndedCall()` and announced as `callEnded` (the feedback prompt)
- `ios/SessionStore.swift` — the keychain copy of the session (R1) and this install's `deviceId`; `ios/HttpClient.swift`
- `ios/BackgroundTask.swift` — keeps the app running for the decline, cancel, stats and leave sent as CallKit ends a call
- `ios/UI/` — the call window and the 1:1 screen: `CallViewController` (header, status, ring or controls),
  `IncomingView`, `ControlsSheet` (with the audio-route button), `CallButton`, `TogglePill`, `MarqueeLabel`,
  `PermissionSheet` (its own window over everything, F13), `Spring` (the plan's spring(R, D)), `RemoteVideoView`
  (LiveKit's `VideoView`, so adaptive stream sees it), `LocalPipView` (your camera, drag/fling/expand, the flip
  tooltip), `MinimisedWindow` (F8: the call window shrinks to it and holds the same video views);
  `ios/Core/Geometry.swift` places them
- `ios/UI/` group calls (F9–F11): `LobbyViewController` (the lobby: preview, who is rung, notified or in, the bell,
  Start/Deltag; ambient audio), `GroupCallViewController` (the stage inside `CallViewController`: the grid and the
  speaker page, the swipe hint), `GridView`, `GroupTile` (keyed by user id: a video view is never made again),
  `OverflowStrip`, `JoinLeaveBanner`, `ParticipantSheet` (behind the controls, dragged up or the ⓘ);
  `ios/Core/GridLayout.swift` (tiles, shapes, the lobby's status, bell and button, `SheetMotion`) and
  `ios/Core/BannerQueue.swift` hold their rules. The lobby's running call is the machine's (`joinCallId`)

## Android

OSO-1658, in progress. The design is rulings A1-A24 of `2026-12-02-calls-android` (non-Telecom, a `microphone` foreground
service, the `calls` channel's own insistent ring, Compose for the call Activity, LiveKit 2.31.0 pinned, portrait, and so on);
they are referred to by number in the code. `callCapabilities` answers `["calls"]` from API 26 (A15, `Capabilities.forSdk`), so the server rings Android builds with the experiment on.

- Ringing: theta-notify's `ThetaMessagingService` hands `call_ring` and `call_cancel` to `CallPushReceiver` by explicit
  broadcast (A6), in every app state. `CallCenter` (process-wide, main thread) decides (`RingPayload.decide`, then
  `CallPush.shouldPost`: notifications off rings nothing), fetches the avatar (1 s cap, A20) and has a `CallController` post
  the ring: `CallNotifications.ring`, `CallStyle.forIncomingCall` with a full-screen intent to `ui/CallActivity`, tag
  `call-<callId>`, id `RING_ID`, `setTimeoutAfter` at `expires_at` (A7) and `FLAG_INSISTENT` on the `calls` channel's
  ringtone (A1). A screen wake lock (`theta:ring`) for the ring; the power button re-posts it silent (A21). A cancel push
  removes only the ring notification, never the ongoing call's. Afvis is `CallActionReceiver` (`goAsync`, 9 s cap, A22).
- Call health (F13, A11): `core/Health.problem` orders what keeps a ring from showing (app notifications off, then the `calls`
  channel not high, then, from API 34, no full-screen intent); `CallNotifications.health`/`openSettings` read and open the
  system pages; JS `callHealth()`/`openCallSettings(what)`. The app shows an inbox card ("Slå til" / "Ikke nu", hidden 3 days,
  SecureStore `theta.calls.healthSnooze`) and a line under the Opkald switch; `healthCardState` (`callHealth.ts`) is pure and
  says nothing where `callHealth` is absent. `debugTools` (debug APKs) adds a "Debug: dræb processen" row under the switch (`debugToolsOn`).
- The strings: `node scripts/gen-call-strings.cjs` writes one `CallStrings.json` from `callsNative.ts` to both `ios/Resources/`
  and `android/src/main/assets/` (`--check` checks both); Kotlin turns `%@` into `%s` at load (A5).
- Testing a push on an emulator: `expo-notifications` refuses to register where `Device.isDevice` is false, so a test-only
  workaround is needed there. It is never committed.
- The session copy is `SessionStore` (A4): AES/GCM under the AndroidKeyStore key `dk.theta.calls.session`, in
  `SharedPreferences("theta_calls")`; `setSession` also (re)makes the channels in the account's language (A12).
- Video and minimise (A10, A14): `ui/RemoteVideo.kt` draws tracks with LiveKit's `TextureViewRenderer`; before the room
  has the camera, `CallController` previews LiveKit's default camera track from a `Room` made early, which Connect then joins
  (one capture). The self-PiP is `ui/LocalPip.kt` on `core/PipGeometry.kt`; back, Home and auto-enter (31+) put a live call
  into the system picture-in-picture (`ui/PipScreen.kt`, shape from `core/PipAspect.kt`), and JS `minimise()` does when the
  call screen is in front. The camera joins the service's types only from the visible screen (`CallService.upgradeCamera`).
- Group calls (F9–F11): `startCall({isGroup: true})` and `joinCall` (with "Deltag" for its `callId`) open `ui/LobbyScreen.kt`
  (the preview, who is rung, notified or in, the bell, Start/Deltag, a lost connection's notice; back leaves; it neither shows
  over the lock screen nor wakes it, A8); then `ui/GroupScreen.kt`: the grid of the six latest speakers (`ui/GroupTile.kt`,
  every change 350 ms), a vertical pager to the latest speaker with a once-ever hint (`swipeHintSeen` in `theta_calls`),
  `ui/OverflowStrip.kt`, `ui/JoinLeaveBanner.kt` (10 s, A19) and "Deltagere" (`ui/ParticipantsSheet.kt`) as the controls
  sheet's Expanded state. Their rules are `core/GridLayout.kt` (+ `SheetMotion`, linear), `core/BannerQueue.kt` and
  `core/Speaking.kt` (the tiles' level bars); `LiveKitRoom` reports everyone in the room as `RemotePeer`s, and names come
  from the conversation (`GET /conversations/:id`), the lobby's people from `GET /calls/:id`.
- Telemetry (1.0.14): `SentryBoot` starts native Sentry in `Application.onCreate` (through `ThetaCallsPackage`, found by
  autolinking) with the DSN the plugin writes as meta-data `dk.theta.calls.SENTRY_DSN` (from `mobile/sentry-dsn.json`; none in
  debuggable builds or with `EXPO_PUBLIC_DM_FIXTURES=1`); `@sentry/react-native` starts it again later. Each `CallController`
  keeps a `core/CallLog` (codes only, 300 entries, each a breadcrumb) that goes out with `endCause` in the stats, which every
  call with an id sends at its OS end; a failed or lost call also sends `[calls] call failed: <cause>`. `ExitReasons` reports how
  a process with a call running died (API 30+) at the next start. A call that reached ACTIVE is kept for JS (`callEnded`,
  `takeEndedCall()`, 30 minutes) for the feedback prompt.
- `app.plugin.js` adds `CALL_PERMISSIONS` as `uses-permission` and throws on `FORBIDDEN` (`MANAGE_OWN_CALLS`,
  `FOREGROUND_SERVICE_PHONE_CALL`, `FOREGROUND_SERVICE_DATA_SYNC`) or when `android.blockedPermissions` blocks one of ours.
- `android/src/main/java/dk/theta/calls/core/` is pure Kotlin (no `android.`, `androidx.`, `io.livekit`, `kotlinx.coroutines`;
  `check-calls.cjs` checks it). Each file says which Swift file it was ported from, at which commit.
- The Kotlin gate: `node scripts/check-calls-kotlin.cjs` from `mobile/` (Docker, a local gate, not in Actions). It compiles
  `core/` in place from `kotlin-tests/` and runs its tests on the JVM, as your user, with the module mounted read-only and
  Gradle's cache in `~/.cache/theta-calls-gradle`: nothing is written into the repo.
- The Android compile gate: `node scripts/check-calls-android.cjs` from `mobile/` (Docker, local only, not in Actions). It prebuilds
  a disposable copy of `mobile/` under `~/.cache/theta-android-gate` and runs `:theta-calls:compileDebugKotlin` (and theta-notify's) against the real
  Compose BOM, compiler plugin and LiveKit, so Kotlin errors and dependency clashes show up here; it does not build the APK or run anything.
- What prebuild resolves (Expo SDK 57, from `react-native/gradle/libs.versions.toml`): Kotlin 2.1.20 (`kotlin-tests` uses the
  same), minSdk 24, targetSdk 36, compileSdk 36. The app's `android/build.gradle` already has jitpack.

## Touch points

- `mobile/app.json` — the plugin after theta-notify's; mic and camera strings of `expo-image-picker` and `expo-audio` — remove the plugin, restore the strings
- `mobile/src/push.ts` — `pushCapabilities()` adds `callCapabilities()` — remove that spread
- `mobile/scripts/check-calls.cjs`, `mobile/scripts/check-calls-swift.cjs`, `mobile/scripts/check-calls-kotlin.cjs`, `mobile/scripts/check-calls-android.cjs` (also compiles theta-notify) — the checks — delete
- `mobile/modules/theta-notify/android/src/main/java/dk/theta/notify/ThetaMessagingService.kt` — `call_ring` and `call_cancel` go to `dk.theta.calls.CallPushReceiver` by explicit broadcast, before anything else (A6) — remove `callPush` and its branch (the pushes then reach Expo, which draws nothing for data-only ones)
- `mobile/scripts/gen-call-tones.cjs` — writes `ios/Resources/Sounds` and Android's `res/raw` + `android/ringback-android.json` (the ringback split at its loop point, A23), the ringback from `next-app/public/sounds/ringback.flac` (needs ffmpeg; `--check` does not) — delete
- `mobile/src/i18n/messages/callsNative.ts`, `mobile/scripts/gen-call-strings.cjs` — the native strings (R4) and the script that writes `CallStrings.json` from them — delete with `CallStrings.json`
- `mobile/src/shell/Shell.tsx` — `useCallsBridge({ me, openPath })` in `ShellProvider` — remove the import and the call
- `mobile/src/auth/AuthProvider.tsx` — `AuthState` exported; `sessionGuard` (registerPush's logout guard, for the VoIP registration); `signOutLocally` clears the native session and the VoIP row, `logout` deletes the VoIP row before the revoke; a session the keychain refuses at launch (a VoIP push on a locked phone) stays `loading` and is read again when the app comes to the front — remove those lines and the imports (keep the locked-launch read: it is right without calls too)
- `mobile/src/auth/storedSession.ts` — `readStoredSession`: none, unreadable or found — keep (see above), or inline it back
- `.github/workflows/ci-mobile.yml` — the `check-calls.cjs` step; `next-app/public/sounds/ringback.flac` and `next-app/experiments/calls/ringbackFile.ts` in both `paths:` lists — remove them
- `mobile/src/dm/ThreadScreen.tsx` — `callRows`/`callButtons` (asked once per render); with `callButtons`, `HeaderCallButtons` before the ⋯ in `headerRight` (in a row; without, the header as before), `case "call"` rendering `CallItem`, `calls: callRows` into `buildRows` — remove those lines (the call items fall back to the system line)
- `mobile/src/dm/api.ts` — spreads `callsCalls` (`callDetail`, `GET /calls/:id`) into `createApi` — remove the import and the spread
- `mobile/src/dm/format.ts` — the `call` row kind, `buildRows`'s `calls` option, `systemLine`'s `call_missed` case and `opts` — remove them
- `mobile/src/dm/ConversationListScreen.tsx` — the inbox row passes `{ calls, mine }` to `systemLine` ("📞 Mistet opkald"); `<CallHealthCard />` in `ListHeaderComponent` after the search field, on the inbox only (Android, F13) — remove the third argument and the card
- `mobile/src/experiments/news/NewsSettings.tsx` — `ExperimentsSection` also shows `CallsSwitch` when `calls` is granted and the module exists — remove the `calls` lines
- `mobile/src/shell/Shell.tsx` — `openPath`/`openWeb`/`openOutside` call `minimiseCall()` (a full-screen call shrinks when the app navigates, §6.7); the bridge gets `openUnderCall` — remove them
- `mobile/src/i18n/messages/calls.ts` — the RN strings (the web's keys) — delete with the components
- `mobile/src/shell/OtaUpdates.tsx` — no update reload while `inCall()` (OSO-1683) — remove the import and that condition
