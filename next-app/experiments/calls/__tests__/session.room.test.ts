import { describe, it, expect, vi } from "vitest";

const m = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock("livekit-client", async (orig) => ({
  ...(await orig<typeof import("livekit-client")>()),
  Room: class {
    constructor(options: unknown) {
      m.options.push(options);
    }
  },
}));

import { createLiveKitRoom } from "../session";

describe("createLiveKitRoom", () => {
  it("has adaptiveStream on (VideoTile attaches remote video through LiveKit) and dynacast", () => {
    createLiveKitRoom();
    expect(m.options).toEqual([{ adaptiveStream: true, dynacast: true }]);
  });
});
