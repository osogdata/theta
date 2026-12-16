// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import type { RemoteVideo } from "../session";
import { VideoTile } from "../VideoTile";

const remote = () => ({ attach: vi.fn(), detach: vi.fn() }) satisfies RemoteVideo;

describe("VideoTile", () => {
  it("a remote track is attached to its <video> through LiveKit, and detached on unmount", () => {
    const track = remote();
    const { container, unmount } = render(<VideoTile track={track} />);
    const video = container.querySelector("video")!;
    expect(track.attach).toHaveBeenCalledWith(video);
    expect(track.detach).not.toHaveBeenCalled();
    unmount();
    expect(track.detach).toHaveBeenCalledWith(video);
  });

  it("a new remote track detaches the old one from the element and attaches the new one", () => {
    const a = remote();
    const b = remote();
    const { container, rerender } = render(<VideoTile track={a} />);
    const video = container.querySelector("video")!;
    rerender(<VideoTile track={b} />);
    expect(a.detach).toHaveBeenCalledWith(video);
    expect(b.attach).toHaveBeenCalledWith(video);
    expect(b.detach).not.toHaveBeenCalled();
  });

  it("a local track plays as a MediaStream", () => {
    const streams: unknown[][] = [];
    vi.stubGlobal("MediaStream", class { constructor(tracks: unknown[]) { streams.push(tracks); } });
    try {
      const track = { id: "local" } as unknown as MediaStreamTrack;
      const { container, unmount } = render(<VideoTile track={track} mirrored />);
      expect(streams).toEqual([[track]]);
      expect(container.querySelector("video")!.srcObject).not.toBeNull();
      unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
