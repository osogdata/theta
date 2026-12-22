// @vitest-environment jsdom
import type { ErrorEvent } from "@sentry/nextjs";
import { afterEach, expect, it, vi } from "vitest";

const { init } = vi.hoisted(() => ({
  init: vi.fn<(options: { beforeSend(event: ErrorEvent): ErrorEvent | null }) => void>(),
}));
vi.mock("@sentry/nextjs", () => ({
  init,
  replayIntegration: vi.fn(),
  getGlobalScope: () => ({ addEventProcessor: vi.fn() }),
  captureRouterTransitionStart: vi.fn(),
}));
await import("../instrumentation-client");
function beforeSend(event: Partial<ErrorEvent>) {
  return init.mock.calls[0][0].beforeSend({ type: undefined, ...event });
}
const html = document.documentElement;
const version = "1.0.3 (23)";
const buildTags = { "mobile.version": "1.0.3", "mobile.build": "23" };

afterEach(() => {
  delete html.dataset.nativeApp;
});

it("reads the current update before React mounts, leaving the web release and other tags alone", () => {
  for (const update of ["ab012345", "cafe6789"]) {
    html.dataset.nativeApp = JSON.stringify({ version, update, builtAt: "ignored", device: "ignored" });
    const event = { release: "3ce8ce70", tags: { route: "home" } };
    expect(beforeSend(event)).toEqual({
      release: "3ce8ce70",
      tags: { route: "home", ...buildTags, "mobile.update": update },
    });
  }
});

it.each([null, undefined, "not-hex!", "abcdef123", ["deadbeef"]])("omits unknown update %j", (update) => {
  html.dataset.nativeApp = JSON.stringify({ version, update });
  expect(beforeSend({})?.tags).toEqual(buildTags);
});

it("omits an unavailable native field", () => {
  html.dataset.nativeApp = JSON.stringify({ version: "? (23)" });
  expect(beforeSend({})?.tags).toEqual({ "mobile.build": "23" });
});

it.each([
  "{", "null", "{}",
  JSON.stringify({ version: 42 }),
  JSON.stringify({ version: "private (23)" }),
  JSON.stringify({ version: "1.0 (12345678901)" }),
  JSON.stringify({ version: "1.0 (23) extra" }),
  JSON.stringify({ version, extra: "x".repeat(300) }),
])("keeps errors without untrusted metadata (case %#)", (raw) => {
  html.dataset.nativeApp = raw;
  expect(beforeSend({ message: "error" })).toEqual({ message: "error" });
});

it("leaves ordinary browser errors alone", () => {
  expect(beforeSend({ message: "error" })).toEqual({ message: "error" });
});

it("still drops browser noise inside the shell", () => {
  html.dataset.nativeApp = JSON.stringify({ version });
  expect(beforeSend({ exception: { values: [{ type: "AbortError", value: "The operation was aborted." }] } })).toBeNull();
});
