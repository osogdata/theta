import { describe, it, expect, vi, beforeEach } from "vitest";

const heicTo = vi.fn();
vi.mock("heic-to/next", () => ({ heicTo }));

import { browserReadableImage, isHeicFile, pickedImageUrl } from "../heic";

describe("iPhone photos (OSO-1759)", () => {
  beforeEach(() => {
    heicTo.mockReset();
  });

  it("knows a HEIC by its type or, when the type is missing, by its name", () => {
    expect(isHeicFile(new File(["x"], "IMG_1.HEIC", { type: "" }))).toBe(true);
    expect(isHeicFile(new File(["x"], "foto", { type: "image/heif" }))).toBe(true);
    expect(isHeicFile(new File(["x"], "foto.jpg", { type: "image/jpeg" }))).toBe(false);
  });

  it("turns a HEIC into a JPEG with the same name", async () => {
    heicTo.mockResolvedValue(new Blob(["jpeg"], { type: "image/jpeg" }));
    const out = await browserReadableImage(new File(["heic"], "IMG_1.HEIC", { type: "image/heic" }));
    expect(heicTo).toHaveBeenCalledWith(expect.objectContaining({ type: "image/jpeg" }));
    expect(out.name).toBe("IMG_1.jpg");
    expect(out.type).toBe("image/jpeg");
  });

  it("hands every other file back untouched, without loading the decoder", async () => {
    const jpg = new File(["x"], "foto.jpg", { type: "image/jpeg" });
    expect(await browserReadableImage(jpg)).toBe(jpg);
    expect(heicTo).not.toHaveBeenCalled();
  });

  it("gives the crop window the original when the HEIC cannot be decoded, so it can say so", async () => {
    heicTo.mockRejectedValue(new Error("bad file"));
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:original");
    const file = new File(["heic"], "IMG_2.heic", { type: "image/heic" });
    expect(await pickedImageUrl(file)).toBe("blob:original");
    expect(createObjectURL).toHaveBeenCalledWith(file);
    createObjectURL.mockRestore();
  });
});
