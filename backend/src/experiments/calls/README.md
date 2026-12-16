# Experiment: calls (`calls`) — backend — OSO-1655

Audio/video calls in DMs over LiveKit, behind the per-person experiment `calls`.

Spec: `theta-internal/plans/superpowers/specs/2026-11-27-calls-ringing-design.md`

## Touch points

- `backend/drizzle/0167_calls.sql` — the tables, `app_callable_others` behind `can.call`, and `app_call_seats` (who a call seats)
- `backend/drizzle/0172_call_feedback.sql` — `call_participants.feedback` / `feedback_at`, and the site admin's read policies behind `GET /admin/calls`
- `backend/src/data/calls.ts` — the calls repository, incl. `activeCallsFor`, `callableOthersFor`, `callSeats`, `callsOnForJob` and the sweep's `staleRingingCallsForJob` / `staleActiveCallsForJob` / `answeredGroupCallsStillRingingForJob`
- `backend/src/data/user-features.ts` — `"calls"` in `USER_FEATURES`; `isFeatureOn`
- `backend/src/db/feature-flags.ts` — `featureOnSql`, the "is the experiment on" SQL predicate
- `backend/src/data/dms.ts` — `conversationViewsV1` reads `callsEnabled`, `callableOthers`, `activeCall`; `inboxFingerprint` marks live calls; `call_missed` in `NEWS_SYSTEM_CODES`, `appendCallItem` / `callItemExists`, `messagesRange` reads each item's call (`callsForMessages`), and `conversationMessagesFingerprint`'s `callsMark`
- `backend/src/routes/v1/conversations.ts` — the inbox poll token carries the live-call mark; the thread poll token carries `callsMark`
- `backend/src/modules/dms/capabilities.ts` — `can.call` and `canCall`
- `backend/src/modules/dms/serialize.ts` — `viewerOf`, `Conversation.activeCall`, `Message.call`, and `call_missed` as the inbox row's `actionCode`
- `backend/src/schemas/dms.ts` — `ConversationCapabilities.call`, `ActiveCall`, `Conversation.activeCall`, `MessageCall` / `Message.call`, `call_missed` in `ConversationLastMessage.actionCode`
- `backend/src/schemas/notifications.ts` — the `voip` arm of `CreatePushSubscriptionBody`; `voip` in `PUSH_KINDS` and the subscription id
- `backend/src/routes/v1/notifications.ts` — `POST /me/push-subscriptions` registers a VoIP token through `callsRepo.upsertVoipToken`
- `backend/src/data/notifications.ts` — the push-subscription list and delete cover `apns_voip_tokens`
- `backend/src/modules/notifications/serialize.ts` — `voip_<id>` and its `deviceToken`
- `next-app/app/admin/experiments/page.tsx` — the "Opkald" grant row
- `next-app/lib/i18n/messages/admin.ts` — its label and intro (da/en/kl)
- `backend/src/modules/notifications/call-ring.ts` — the ring fan-out (`ringCall` and its halves `planRing` + sends, `cancelRing`, `notifyCallStarted` and its job wrapper, `failCallForRoomError`): `CALL_RING_SECONDS`, `settle`, and the busy signal and room delete
- `backend/src/routes/v1/index.ts` — registers `callRoutes`
- `backend/src/http/problems.ts` — `alreadyInCall`, `callAlreadyAnswered`, `callEnded`, `callFull`, and `callInProgress`'s `error.callId`
- `backend/src/messages/problems.ts` — their sentences (da/en/kl)
- `backend/test/api-v1.test.ts` — the route inventory lists the eight call paths and `/admin/calls`
- `backend/src/routes/webhooks/livekit.ts` — `POST /hooks/livekit`: verifies LiveKit's signed events (`receiveWebhook`) and hands `call_<id>` room events on
- `backend/src/modules/notifications/call-events.ts` — `applyCallEvent`: joined, left and room finished drive the call's state; ends close the room and write the item; `endLockedCall`, shared with the sweep
- `backend/src/modules/notifications/call-sweep.ts` — `runCallSweep`: ends unanswered direct calls, stops a group call's ringing, answered or not (the call stays open), and ends ringing group and active calls whose LiveKit room is gone (`listRoomNames`)
- `backend/src/modules/notifications/queue.ts` — `QUEUES.callSweep` (`theta.call-sweep`)
- `backend/src/modules/notifications/jobs.ts` — the call sweep's handler and its every-minute schedule
- `backend/src/server.ts` — registers the LiveKit webhook next to the Bunny one
- `backend/src/auth/plugin.ts` — exempts `/hooks/livekit` from `X-Theta-Client` (LiveKit signs its events)
- `backend/test/verification-required.test.ts` — lists `POST /hooks/livekit` among the signed webhooks
- `backend/src/http/rate-limit.ts` — `/hooks/livekit` in `UNLIMITED_PATHS`: every event comes from one LiveKit pod
- `backend/test/rate-limit.test.ts` — the LiveKit webhook is never throttled
- `backend/src/modules/notifications/call-items.ts` — `writeCallItem`: a 1:1 call's item when it ends, and the missed-call push
- `backend/src/modules/notifications/producers.ts` — `notifyMissedCall`
- `backend/src/modules/notifications/dm-push.ts` — the "started a call" and missed-call push lines (`membershipLine`)
- `backend/src/modules/notifications/render.ts` — the "started a call" and missed-call sentences, so neither reads as a written message
- `backend/src/messages/notifications.ts` — `callStarted`, `callRinging`, `callAudio`, `callVideo`, `callMissed`, `callMissedFrom` (da/en/kl, kl on `klPending`)
- `backend/test/dm-push.test.ts` — the "started a call" and missed-call push lines
- `backend/test/notification-policy.test.ts` — the missed-call sentence
