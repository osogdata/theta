import { afterEach, describe, expect, it } from "vitest";
import { sendExpoBadge, sendExpoData, sendExpoPush, sendExpoTraySync } from "../src/modules/notifications/expo.ts";

/**
 * The message the notification worker hands Expo, which Expo passes on to
 * FCM and APNs. Only the request is inspected: `fetch` is stubbed.
 */
const realFetch = globalThis.fetch;
let sent: unknown[] = [];

function stubFetch() {
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ data: sent.map(() => ({ status: "ok", id: "t" })) }), { status: 200 });
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  sent = [];
});

describe("sendExpoPush", () => {
  /**
   * Without it Expo sends to Android at NORMAL priority, which Android holds
   * back while the phone is idle (Doze) — a test push to an Android 9 phone
   * never showed; the same push with `priority: "high"` did at once.
   */
  it("asks for high priority, so an idle Android phone shows it at once", async () => {
    stubFetch();
    await sendExpoPush(["ExponentPushToken[test]"], { title: "T", body: "B", icon: "/i.png", badge: "/b.png", tag: "t", data: { url: "/x", notification_id: 1 } });
    expect(sent).toEqual([expect.objectContaining({ to: "ExponentPushToken[test]", priority: "high", channelId: "default" })]);
  });

  /**
   * OSO-950: a direct message stacks per conversation and lets the app's
   * notification extension draw the face. Both come from the payload — a push
   * about anything else carries neither, and a gated DM has no
   * `mutableContent` because there is no face to draw.
   */
  it("sends threadId and mutableContent only when the payload has them", async () => {
    stubFetch();
    const base = { title: "T", body: "B", icon: "/i.png", badge: "/b.png", tag: "t", data: { url: "/x", notification_id: 1 } };
    await sendExpoPush(["ExponentPushToken[a]"], base);
    expect(sent[0]).not.toHaveProperty("threadId");
    expect(sent[0]).not.toHaveProperty("mutableContent");

    await sendExpoPush(["ExponentPushToken[b]"], { ...base, threadId: "dm-7" });
    expect(sent[0]).toMatchObject({ threadId: "dm-7", channelId: "default" });
    expect(sent[0]).not.toHaveProperty("mutableContent");

    await sendExpoPush(["ExponentPushToken[c]"], { ...base, threadId: "dm-7", mutableContent: true });
    expect(sent[0]).toMatchObject({ threadId: "dm-7", mutableContent: true, channelId: "default" });
  });

  /** OSO-1442: the number alone; with a title or a sound it would show. */
  it("sends a badge-only message with nothing for iOS to show", async () => {
    stubFetch();
    const outcomes = await sendExpoBadge(["ExponentPushToken[a]"], 3);
    expect(sent).toEqual([{ to: "ExponentPushToken[a]", badge: 3 }]);
    expect(outcomes).toEqual([{ expoToken: "ExponentPushToken[a]", ok: true, unregistered: false }]);
  });

  /** OSO-1443: data only, so nothing for Expo to draw; normal, so FCM does not demote the real pushes. */
  it("sends the shade sync as a data-only, normal-priority message", async () => {
    stubFetch();
    const traySync = { v: 1 as const, asOf: 1_700_000_000_000, readNotificationIds: [7], unreadConversationIds: null };
    await sendExpoTraySync(["ExponentPushToken[a]"], traySync);
    expect(sent).toEqual([{ to: "ExponentPushToken[a]", data: { traySync }, priority: "normal" }]);
  });

  /** OSO-1655: a call's ring, data only for the app's own call UI, and high so a dozing phone wakes. */
  it("sends a call ring as a data-only, high-priority message that expires", async () => {
    stubFetch();
    await sendExpoData(["ExponentPushToken[a]"], { type: "call_cancel", call_id: 7 }, { ttlSeconds: 60 });
    expect(sent).toEqual([
      {
        to: "ExponentPushToken[a]",
        data: { type: "call_cancel", call_id: 7 },
        priority: "high",
        _contentAvailable: true,
        ttl: 60,
      },
    ]);
  });
});
