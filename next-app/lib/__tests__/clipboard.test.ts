import { describe, it, expect, vi, afterEach } from "vitest";
import { copyToClipboard, copyToClipboardWhenReady } from "../clipboard";

function stubClipboard(writeText: unknown) {
  Object.defineProperty(navigator, "clipboard", {
    value: writeText === undefined ? undefined : { writeText },
    configurable: true,
  });
}

afterEach(() => {
  stubClipboard(undefined);
});

describe("copyToClipboard", () => {
  it("writes the text and reports success", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);

    await expect(copyToClipboard("https://theta.dk/grupper/x")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("https://theta.dk/grupper/x");
  });

  // A denied permission / blocking extension must not read as success.
  it("reports failure when the write rejects", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error("NotAllowedError")));

    await expect(copyToClipboard("x")).resolves.toBe(false);
  });

  // Insecure contexts have no navigator.clipboard at all.
  it("reports failure when the clipboard API is missing", async () => {
    stubClipboard(undefined);

    await expect(copyToClipboard("x")).resolves.toBe(false);
  });
});

describe("copyToClipboardWhenReady", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("writes a ClipboardItem at once, filled when the text arrives", async () => {
    class FakeItem {
      constructor(readonly items: Record<string, Promise<Blob>>) {}
    }
    vi.stubGlobal("ClipboardItem", FakeItem);
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { write, writeText: vi.fn() }, configurable: true });

    let arrive!: (url: string) => void;
    const copied = copyToClipboardWhenReady(new Promise((resolve) => (arrive = resolve)));
    // Inside the click: written before the text exists.
    expect(write).toHaveBeenCalledTimes(1);
    arrive("https://theta.dk/invitationer/link/x");
    await expect(copied).resolves.toBe(true);
    const blob = await (write.mock.calls[0]![0][0] as FakeItem).items["text/plain"]!;
    expect(await blob.text()).toBe("https://theta.dk/invitationer/link/x");
  });

  it("waits and writes the text where there is no ClipboardItem", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    await expect(copyToClipboardWhenReady(Promise.resolve("x"))).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("x");
  });

  it("reports failure when the text never comes", async () => {
    stubClipboard(vi.fn());
    await expect(copyToClipboardWhenReady(Promise.reject(new Error("no link")))).resolves.toBe(false);
  });
});
