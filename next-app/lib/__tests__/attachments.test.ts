import { describe, expect, it } from "vitest";
import type { Attachment } from "@theta/api-client";
import { optimisticPublishedAt, readyAttachments } from "../attachments";

const base = {
  id: 1 as Attachment["id"],
  uploadId: 1 as Attachment["uploadId"],
  kind: "image",
  position: 0,
  renditions: null,
  posterUrl: null,
  hlsUrl: null,
  filename: "a.jpg",
  contentType: "image/jpeg",
  filesize: 1,
  width: null,
  height: null,
  durationSeconds: null,
  waveform: null,
  unplayable: false,
  altText: null,
} as const;

/**
 * OSO-490 slice 3. `Attachment.url` became `string | null`, and the null case
 * is a video that is still encoding or that failed. Only its author is ever
 * handed one; until slice 4 gives them a placeholder to look at, every
 * component renders the ready ones and nothing else.
 */
describe("readyAttachments", () => {
  it("keeps ready attachments and drops the rest, narrowing url to string", () => {
    const list: Attachment[] = [
      { ...base, status: "ready", url: "/a.jpg" },
      { ...base, id: 2 as Attachment["id"], uploadId: 2 as Attachment["uploadId"], status: "processing", url: null },
      { ...base, id: 3 as Attachment["id"], uploadId: 3 as Attachment["uploadId"], status: "failed", url: null },
    ];

    const ready = readyAttachments(list);

    expect(ready.map((a) => a.id)).toEqual([1]);
    // Compiles only because the predicate narrows `url` away from null.
    const url: string = ready[0]!.url;
    expect(url).toBe("/a.jpg");
  });

  it("drops a ready row whose url is null anyway", () => {
    // The server does not produce this pair, and a renderer must not be the
    // thing that finds out if it ever does.
    const list: Attachment[] = [{ ...base, status: "ready", url: null }];
    expect(readyAttachments(list)).toEqual([]);
  });
});

/**
 * ============================================================================
 * THE OPTIMISTIC ROW SAYS WHAT THE SERVER IS ABOUT TO SAY — OSO-490
 * ============================================================================
 *
 * Slice 3 left a note in `PostCard` saying this was slice 4's to change, and
 * the first version of slice 4 did not change it: the optimistic comment kept
 * a timestamp while `optimisticAttachments` had already started carrying
 * `processing` through. The result was an undimmed, fully interactive comment
 * showing "Videoen behandles…", which then flipped to the muted card the
 * moment the server's row arrived — the exact flip the status was carried
 * through to avoid.
 */
describe("optimisticPublishedAt", () => {
  const row = (status: "ready" | "processing" | "failed") => ({
    id: "t1",
    uploadId: 11,
    kind: "video" as const,
    name: "klip.mp4",
    status,
    url: "blob:klip",
  });

  it("holds the row back when a clip is still encoding", () => {
    expect(optimisticPublishedAt([row("processing")])).toBeNull();
  });

  it("publishes a row with nothing pending on it", () => {
    expect(optimisticPublishedAt([row("ready")])).not.toBeNull();
    expect(optimisticPublishedAt([])).not.toBeNull();
  });

  it("holds back a mixed tray on the one clip that is not done", () => {
    expect(optimisticPublishedAt([row("ready"), row("processing")])).toBeNull();
  });
});
