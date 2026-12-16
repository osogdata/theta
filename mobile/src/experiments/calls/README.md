# Experiment: Opkald (`calls`) — native app — OSO-1657

Voice and video calls in the app (iOS first, Android in OSO-1658), for a person granted `calls` on `/admin`
who switched it on. The API: `backend/src/experiments/calls/`; the web half: `next-app/experiments/calls/`.
The native side is the local Expo module `mobile/modules/theta-calls/` (CallKit, PushKit, LiveKit); its README
lists the JS surface and the rulings (R1–R15 of the iOS plan, referred to by number).

- **Gate:** two, in `available.ts`. `callsOn(me)`: `me.enabledExperiments` includes `"calls"`; the call
  items' text and the inbox's call line follow it, so they read the same on a build without the module.
  `callsAvailable(me)`: that, the module exists and its `callCapabilities()` includes `"calls"`; every button
  that starts or joins a call (the header's, the items' "Ring tilbage"/"Deltag") follows it. The Opkald switch
  shows when `calls` is granted and the module exists. With `calls` off every screen is exactly as before.
- Every RN string is in `src/i18n/messages/calls.ts`, every native one in `callsNative.ts` (R4).

## What is in here

| file | what |
|---|---|
| `available.ts` | `callsOn` and `callsAvailable`, the gate |
| `bridge.ts` | `sessionFor` (the native session copy, R1; null unless signed in with `calls` on), `voipBody` and `callRefusal` (a `startCall`/`joinCall` rejection's `alreadyInCall`), pure |
| `useCallsBridge.ts` | the shell's hook: `setSession`, the VoIP token's registration while `calls` is on (R7), `openConversation` → the thread, `useCurrentCall()` |
| `headerState.ts`, `HeaderCallButtons.tsx` | what a thread's header shows (pure) and the buttons: voice + video in a 1:1, one video button or a green "Deltag"/"Tilbage" pill in a group |
| `callItemText.ts`, `CallItem.tsx` | the web's table of a call's thread line (pure; `callPreview` is the inbox's) and the line with its "Ring tilbage"/"Deltag" button; the text shows without the module, the buttons only with it |
| `CallsSwitch.tsx`, `useCallActions.ts` | the Opkald switch under Eksperimentelt; the start/join taps with their refusal notices |
| `api.ts` | `callsCalls`, spread into `createApi`: `callDetail` (`GET /calls/:id`), whose `joined` seats name a live group call's item |
| `callHealth.ts`, `useCallHealth.ts`, `CallHealthCard.tsx` | Android's F13 (A11): `healthCardState` (pure: calls available, `callHealth` present, a problem, not snoozed 3 days), the hook that asks again when the app returns from Settings, and the inbox card; the Opkald switch shows the same problem as a line |
| `feedback.ts`, `useCallFeedback.ts`, `CallFeedbackSheet.tsx` | "Hvordan var opkaldet?" after a call that connected (1.0.14): `nextFeedbackCall` (pure: `takeEndedCall` if the build has it, once per call, 10 seconds or more) and `feedbackBody` (`POST /calls/:id/feedback`), the hook that asks on mount, on the app's return and on `callEnded`, and the sheet the shell mounts while signed in |
| `voip.ts` | the saved VoIP row (`theta.voip-subscription`), `registerVoip` (once per launch and session, behind `sessionGuard`) and `forgetVoipSubscription` for sign-out |

## Touch points

Every file outside `mobile/modules/theta-calls/` and this folder that calls changes, with what removing calls
means for it, is listed once: `## Touch points` in `mobile/modules/theta-calls/README.md`.
