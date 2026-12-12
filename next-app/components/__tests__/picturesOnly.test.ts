import { describe, expect, it, vi } from "vitest";
import { picturesOnly } from "../thetaNews/picturesOnly";

describe("picturesOnly (an article from Theta takes pictures only)", () => {
  const file = (name: string, type: string) => new File(["x"], name, { type });

  it("passes the pictures on and drops a video and a file", () => {
    const add = vi.fn();
    picturesOnly(add)([file("a.png", "image/png"), file("b.mp4", "video/mp4"), file("c.pdf", "application/pdf")]);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]![0].map((f: File) => f.name)).toEqual(["a.png"]);
  });

  it("adds nothing when nothing is a picture", () => {
    const add = vi.fn();
    picturesOnly(add)([file("b.mp4", "video/mp4")]);
    picturesOnly(add)(null);
    expect(add).not.toHaveBeenCalled();
  });
});
