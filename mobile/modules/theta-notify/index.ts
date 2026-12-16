import { requireOptionalNativeModule } from "expo";

/**
 * Message notifications with faces (OSO-951), the app's half. The faces are
 * drawn natively when a push arrives — iOS: the Notification Service
 * Extension in targets/notification-service; Android: ThetaMessagingService
 * here — and this module tidies up after them:
 *
 * - `dismissConversation(id)`: the conversation is open, its notifications go
 *   (iOS: thread "dm-<id>"; Android: tag "dm-<id>").
 * - `clearAll()`: signed out — the conversation shortcuts (Android), the
 *   donated conversations Siri suggests (iOS) and every DM notification go.
 * - `pushCapabilities`: what this build draws beyond a plain push, sent with
 *   the push token (OSO-1028), and `tray-sync`: it takes the server's
 *   data-only push and clears what was read elsewhere (OSO-1443,
 *   TraySync.kt). Android only; absent on builds before it.
 * - `installerPackage()`: the store that installed the app, for the feed's
 *   update card (OSO-1682): "com.android.vending" is Google Play, anything
 *   else the APK from theta.dk. Android only; absent on builds before it.
 *
 * Null where there is no native side: the web (`pnpm web`) and Expo Go.
 */
type ThetaNotify = {
  dismissConversation(conversationId: string): void;
  clearAll(): void;
  pushCapabilities?: string[];
  installerPackage?(): string | null;
};

export default requireOptionalNativeModule<ThetaNotify>("ThetaNotify");
