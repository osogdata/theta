import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The `call_ring` branch of the push handler in `public/sw.js` (OSO-1656). */
const SOURCE = readFileSync(join(__dirname, "..", "..", "public", "sw.js"), "utf8");

type Windows = Array<{ focused: boolean; visibilityState: string; postMessage: ReturnType<typeof vi.fn> }>;
type Shown = { tag: string; data: unknown; close: ReturnType<typeof vi.fn> };

function loadWorker(windows: Windows, shown: Shown[] = []) {
  const handlers = new Map<string, (event: unknown) => void>();
  const clients = {
    matchAll: vi.fn(async () => windows),
    openWindow: vi.fn(),
    claim: vi.fn(async () => undefined),
  };
  const self = {
    location: { href: "https://theta.dk/sw.js?v=1", origin: "https://theta.dk" },
    addEventListener: (type: string, fn: (event: unknown) => void) => handlers.set(type, fn),
    skipWaiting: vi.fn(),
    clients,
    registration: {
      showNotification: vi.fn(),
      getNotifications: vi.fn(async () => shown),
      navigationPreload: { enable: vi.fn(), disable: vi.fn() },
    },
  };
  const navigator = {
    setAppBadge: vi.fn(),
    clearAppBadge: vi.fn(),
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  };
  new Function("self", "caches", "fetch", "clients", "Response", "navigator", SOURCE)(
    self,
    {},
    vi.fn(),
    clients,
    class {},
    navigator,
  );
  return { handlers, self, clients };
}

async function push(handlers: Map<string, (e: unknown) => void>, payload: unknown) {
  const waited: Promise<unknown>[] = [];
  handlers.get("push")!({ data: { json: () => payload }, waitUntil: (p: Promise<unknown>) => waited.push(p) });
  await Promise.all(waited);
}

const ring = (over: Record<string, unknown> = {}) => ({
  type: "call_ring",
  call_id: 3,
  conversation_id: 7,
  media: "audio",
  is_group: false,
  caller: { id: 1, name: "Bo", avatar: null },
  group: null,
  expires_at: new Date(Date.now() + 60_000).toISOString(),
  title: "Bo ringer",
  body: "Opkald",
  tag: "call-3",
  ...over,
});

const win = (visible: boolean, focused = visible) => ({
  focused,
  visibilityState: visible ? "visible" : "hidden",
  postMessage: vi.fn(),
});

describe("sw.js call_ring push", () => {
  it("drops an expired call_ring", async () => {
    const w = win(false);
    const { handlers, self } = loadWorker([w]);
    await push(handlers, ring({ expires_at: new Date(Date.now() - 1000).toISOString() }));
    expect(self.registration.showNotification).not.toHaveBeenCalled();
    expect(w.postMessage).not.toHaveBeenCalled();
  });

  it("posts to a focused visible client and shows nothing", async () => {
    const a = win(true);
    const b = win(false);
    const { handlers, self } = loadWorker([a, b]);
    const payload = ring();
    await push(handlers, payload);
    expect(a.postMessage).toHaveBeenCalledWith({ type: "theta.call_ring", call: payload });
    expect(b.postMessage).not.toHaveBeenCalled();
    expect(self.registration.showNotification).not.toHaveBeenCalled();
  });

  it("visible but unfocused window gets the message and a notification", async () => {
    const a = win(true, false);
    const { handlers, self } = loadWorker([a]);
    const payload = ring();
    await push(handlers, payload);
    expect(a.postMessage).toHaveBeenCalledWith({ type: "theta.call_ring", call: payload });
    expect(self.registration.showNotification).toHaveBeenCalledWith(
      "Bo ringer",
      expect.objectContaining({ tag: "call-3" }),
    );
  });

  it("shows a notification with the thread url, the call and its expiry when no client is visible; it does not stay", async () => {
    const { handlers, self } = loadWorker([win(false)]);
    const payload = ring();
    await push(handlers, payload);
    expect(self.registration.showNotification).toHaveBeenCalledWith(
      "Bo ringer",
      expect.objectContaining({
        body: "Opkald",
        tag: "call-3",
        data: { url: "/beskeder/7?opkald=3", call_id: 3, expires_at: payload.expires_at },
      }),
    );
    expect(self.registration.showNotification.mock.calls[0]![1]).not.toHaveProperty("requireInteraction");
  });

  it("any push closes call rings that have run out, and only those", async () => {
    const past = new Date(Date.now() - 1000).toISOString();
    const future = new Date(Date.now() + 60_000).toISOString();
    const old = { tag: "call-1", data: { url: "/beskeder/7?opkald=1", call_id: 1, expires_at: past }, close: vi.fn() };
    const live = { tag: "call-2", data: { url: "/beskeder/7?opkald=2", call_id: 2, expires_at: future }, close: vi.fn() };
    const other = { tag: "post-9", data: { url: "/p/9", expires_at: past }, close: vi.fn() };
    const { handlers } = loadWorker([win(false)], [old, live, other]);
    await push(handlers, { title: "Nyt opslag", body: "x", tag: "post-10", data: { url: "/p/10" } });
    expect(old.close).toHaveBeenCalled();
    expect(live.close).not.toHaveBeenCalled();
    expect(other.close).not.toHaveBeenCalled();
  });
});

describe("sw.js call ring click", () => {
  function click(handlers: Map<string, (e: unknown) => void>, data: unknown) {
    const waited: Promise<unknown>[] = [];
    handlers.get("notificationclick")!({
      notification: { tag: "call-3", data, close: vi.fn() },
      waitUntil: (p: Promise<unknown>) => waited.push(p),
    });
    return Promise.all(waited);
  }

  it("a ring still running opens its ?opkald= link", async () => {
    const { handlers, clients } = loadWorker([]);
    await click(handlers, { url: "/beskeder/7?opkald=3", call_id: 3, expires_at: new Date(Date.now() + 30_000).toISOString() });
    expect(clients.openWindow).toHaveBeenCalledWith("https://theta.dk/beskeder/7?opkald=3");
  });

  it("a ring that has run out opens the thread without ?opkald=", async () => {
    const { handlers, clients } = loadWorker([]);
    await click(handlers, { url: "/beskeder/7?opkald=3", call_id: 3, expires_at: new Date(Date.now() - 1000).toISOString() });
    expect(clients.openWindow).toHaveBeenCalledWith("https://theta.dk/beskeder/7");
  });
});
