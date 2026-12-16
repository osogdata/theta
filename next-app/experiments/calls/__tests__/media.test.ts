// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { diagnose, preflight } from "../media";

const err = (name: string, message = "x") => new DOMException(message, name);
const stream = { getTracks: () => [] } as unknown as MediaStream;
const setPermissions = (value: unknown) => Object.defineProperty(navigator, "permissions", { value, configurable: true });
afterEach(() => setPermissions(undefined));

describe("preflight diagnosis", () => {
  it("ok when the stream opens", async () => {
    expect(await preflight("audio", vi.fn(async () => stream))).toBe("ok");
  });

  it.each([
    ["NotReadableError", "busy"],
    ["AbortError", "busy"],
    ["TypeError", "busy"],
  ])("%s on the mic is %s", async (name, reason) => {
    expect(await preflight("audio", vi.fn(async () => { throw err(name); }))).toMatchObject({ device: "microphone", reason, errorName: name });
  });

  it.each([
    ["denied", "blocked"],
    ["prompt", "dismissed"],
  ])("NotAllowedError with permissions %s is %s", async (state, reason) => {
    setPermissions({ query: vi.fn(async () => ({ state })) });
    expect(await preflight("audio", vi.fn(async () => { throw err("NotAllowedError"); }))).toMatchObject({ device: "microphone", reason });
  });

  it.each(["NotFoundError", "OverconstrainedError"])("%s is a missing device", async (name) => {
    expect(await diagnose(err(name), "microphone")).toMatchObject({ reason: "missing" });
  });

  it("NotAllowedError with permissions unsupported or throwing is blocked", async () => {
    const gum = vi.fn(async () => { throw err("NotAllowedError"); });
    expect(await preflight("audio", gum)).toMatchObject({ reason: "blocked" });
    setPermissions({ query: vi.fn(async () => { throw new TypeError("microphone"); }) });
    expect(await preflight("audio", gum)).toMatchObject({ reason: "blocked" });
  });

  it("'Permission denied by system' is system, whatever the permissions say, with the raw error", async () => {
    setPermissions({ query: vi.fn(async () => ({ state: "prompt" })) });
    const r = await preflight("audio", vi.fn(async () => { throw err("NotAllowedError", "Permission denied by system"); }));
    expect(r).toEqual({ device: "microphone", reason: "system", errorName: "NotAllowedError", errorMessage: "Permission denied by system" });
    const r2 = await preflight("audio", vi.fn(async () => { throw err("NotReadableError", "Could not start audio source: Permission denied by system"); }));
    expect(r2).toMatchObject({ reason: "system" });
  });

  it("a blocked camera on a video call names the camera; a missing or busy one goes ahead", async () => {
    const mic = (c?: MediaStreamConstraints) => !c?.video;
    const gum = (e: DOMException) => vi.fn(async (c?: MediaStreamConstraints) => { if (mic(c)) return stream; throw e; });
    // the first probe (audio+video) fails, the audio-only probe passes
    expect(await preflight("video", gum(err("NotAllowedError")))).toMatchObject({ device: "camera", reason: "blocked" });
    expect(await preflight("video", gum(err("NotFoundError")))).toBe("ok");
    expect(await preflight("video", gum(err("NotReadableError")))).toBe("ok");
  });

  it("a video call whose mic fails too names the microphone", async () => {
    expect(await preflight("video", vi.fn(async () => { throw err("NotAllowedError"); }))).toMatchObject({ device: "microphone", reason: "blocked" });
  });

  it("a missing microphone no longer stops the call: noMic", async () => {
    expect(await preflight("audio", vi.fn(async () => { throw err("NotFoundError"); }))).toBe("noMic");
    expect(await preflight("audio", vi.fn(async () => { throw err("OverconstrainedError"); }))).toBe("noMic");
    // video: the camera is still probed
    const noMicWithCamera = vi.fn(async (c?: MediaStreamConstraints) => { if (c?.audio) throw err("NotFoundError"); return stream; });
    expect(await preflight("video", noMicWithCamera)).toBe("noMic");
    const noMicBlockedCamera = vi.fn(async (c?: MediaStreamConstraints) => { if (c?.audio) throw err("NotFoundError"); throw err("NotAllowedError"); });
    expect(await preflight("video", noMicBlockedCamera)).toMatchObject({ device: "camera", reason: "blocked" });
  });

  it("a blocked, busy or dismissed microphone still stops it", async () => {
    expect(await preflight("audio", vi.fn(async () => { throw err("NotAllowedError"); }))).toMatchObject({ reason: "blocked" });
    expect(await preflight("audio", vi.fn(async () => { throw err("NotReadableError"); }))).toMatchObject({ reason: "busy" });
  });
});
