import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import libMessages from "@/lib/i18n/messages/lib";
import { useAttachments } from "../useAttachments";

/**
 * AN OVERSIZED FILE IS REFUSED HERE, NOT THIRTY SECONDS LATER BY THE SERVER
 *
 * OSO-437: a 24 MB phone video reached the composer as a bare `HTTP 500`
 * after half a minute of uploading, because the Next proxy truncated the body
 * at 10 MB. Raising the proxy ceiling is what makes that video WORK; these
 * cases cover the other half — a file the server genuinely will not take is
 * refused before it is sent, in Danish, with the number in it.
 */

const server = setupServer();
const meta = { requestId: "req_test" };

const UPLOAD_LIMITS = {
  maxImageSizeKb: 10_240,
  maxVideoSizeKb: 102_400,
  maxAttachmentSizeKb: 10_240,
  maxImageMegapixels: 40,
  authorizedExtensions: ["jpg", "mov", "mp4"],
  videoExtensions: ["mov", "mp4", "webm"],
};

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function wrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function videoFile(name: string, sizeKb: number): File {
  const file = new File([], name, { type: "video/quicktime" });
  Object.defineProperty(file, "size", { value: sizeKb * 1024 });
  return file;
}

function metaHandler() {
  return http.get("/api/v1/meta", () =>
    HttpResponse.json({ data: { uploads: UPLOAD_LIMITS }, meta }),
  );
}

describe("useAttachments size guard", () => {
  it("refuses a file over the server's limit without uploading it", async () => {
    const uploaded = vi.fn();
    server.use(
      metaHandler(),
      http.post("/api/v1/uploads", () => {
        uploaded();
        return HttpResponse.json({ data: {}, meta }, { status: 201 });
      }),
    );

    const { result } = renderHook(() => useAttachments({ type: "avatar" }), {
      wrapper: wrapper(),
    });
    // The guard is only armed once `/meta` has answered.
    await waitFor(() => expect(result.current.attachments).toEqual([]));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    act(() => result.current.addFiles([videoFile("stor.mov", 200 * 1024)]));

    await waitFor(() =>
      expect(result.current.error).toBe("Videoen er for stor (200 MB). Grænsen er 100 MB."),
    );
    expect(result.current.attachments).toEqual([]);
    expect(uploaded).not.toHaveBeenCalled();
  });

  /** 24 MB is the file from the report: over the old proxy cap, under the real one. */
  it("uploads a 24 MB video, which is what the platform advertises it takes", async () => {
    server.use(
      metaHandler(),
      http.post("/api/v1/uploads", () =>
        HttpResponse.json(
          {
            data: {
              id: 7,
              filename: "klip.mov",
              url: "/uploads/klip.mov",
              status: "ready",
              renditions: null,
            },
            meta,
          },
          { status: 201 },
        ),
      ),
    );

    const { result } = renderHook(() => useAttachments({ type: "avatar" }), {
      wrapper: wrapper(),
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    act(() => result.current.addFiles([videoFile("klip.mov", 24 * 1024)]));

    await waitFor(() => expect(result.current.uploadIds).toEqual([{ uploadId: 7 }]));
    expect(result.current.error).toBeNull();
  });

  /** OSO-1559: the warning went on standing under a tray that had been emptied. */
  it("drops the warning once an attachment is removed", async () => {
    server.use(
      metaHandler(),
      http.post("/api/v1/uploads", () =>
        HttpResponse.json(
          { data: { id: 7, filename: "klip.mov", url: "/uploads/klip.mov", status: "ready", renditions: null }, meta },
          { status: 201 },
        ),
      ),
    );

    const { result } = renderHook(() => useAttachments({ type: "avatar" }), {
      wrapper: wrapper(),
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    act(() => result.current.addFiles([videoFile("klip.mov", 24 * 1024), videoFile("stor.mov", 200 * 1024)]));
    await waitFor(() => expect(result.current.uploadIds).toEqual([{ uploadId: 7 }]));
    expect(result.current.error).toBe("Videoen er for stor (200 MB). Grænsen er 100 MB.");

    act(() => result.current.remove(result.current.attachments[0]!.id));
    expect(result.current.attachments).toEqual([]);
    expect(result.current.error).toBeNull();
  });
});

/**
 * ============================================================================
 * THE COMPOSER DOES NOT WAIT FOR A TRANSCODE — OSO-490 §5
 * ============================================================================
 *
 * This is what replaced `lib/api/__tests__/uploads.test.ts`, which drove the
 * deleted `awaitUploadReady`: a 2 s poll of `GET /uploads/{id}` that held the
 * attachment at `uploading: true`, and so the "Slå op" button disabled, for up
 * to five minutes.
 *
 * The behaviour under test is now the ABSENCE of that. `onUnhandledRequest:
 * "error"` is what makes "it does not poll" an assertion rather than a hope —
 * no handler for `GET /uploads/:id` is registered anywhere below, so a single
 * such request fails the test.
 */
describe("useAttachments and a video the server is still encoding", () => {
  function uploadsAnswering(status: string) {
    return http.post("/api/v1/uploads", () =>
      HttpResponse.json(
        {
          data: {
            id: 7,
            filename: "klip.mov",
            url: status === "ready" ? "/uploads/klip.mov" : null,
            status,
            renditions: null,
          },
          meta,
        },
        { status: 201 },
      ),
    );
  }

  async function attach(status: string) {
    server.use(metaHandler(), uploadsAnswering(status));
    const { result } = renderHook(() => useAttachments({ type: "avatar" }), {
      wrapper: wrapper(),
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    act(() => result.current.addFiles([videoFile("klip.mov", 4 * 1024)]));
    return result;
  }

  it("counts a processing video as attached, so the composer unlocks", async () => {
    const result = await attach("processing");

    await waitFor(() => expect(result.current.uploadIds).toEqual([{ uploadId: 7 }]));
    // The two flags every composer's submit button is gated on.
    expect(result.current.isUploading).toBe(false);
    expect(result.current.hasContent).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it("carries the processing state onto the tray row, for the badge", async () => {
    const result = await attach("processing");

    await waitFor(() => expect(result.current.attachments).toHaveLength(1));
    expect(result.current.attachments[0]).toMatchObject({
      status: "processing",
      uploading: false,
      uploadId: 7,
    });
  });

  it("still refuses an upload that came back failed, and says why", async () => {
    const result = await attach("failed");

    await waitFor(() => expect(result.current.error).toBe(libMessages.da.videoProcessingFailed));
    // The row is gone: there is nothing to attach, and the server would refuse
    // the id anyway.
    expect(result.current.attachments).toEqual([]);
    expect(result.current.uploadIds).toEqual([]);
  });
});

describe("useAttachments and a picture's description (OSO-1339)", () => {
  const photo = () => new File(["x"], "kat.jpg", { type: "image/jpeg" });

  async function attachPhoto(altTextFor?: (f: File) => string | undefined) {
    server.use(
      metaHandler(),
      http.post("/api/v1/uploads", () =>
        HttpResponse.json(
          {
            data: { id: 9, filename: "kat.jpg", url: "/uploads/kat.jpg", status: "ready", renditions: null },
            meta,
          },
          { status: 201 },
        ),
      ),
    );
    const { result } = renderHook(() => useAttachments({ type: "avatar" }), { wrapper: wrapper() });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    act(() => result.current.addFiles([photo()], altTextFor));
    await waitFor(() => expect(result.current.uploadIds).toHaveLength(1));
    return result;
  }

  it("sends a description only once it is written, trimmed, and blank as null", async () => {
    const result = await attachPhoto();
    // Untouched: nothing sent, so the server keeps what it has.
    expect(result.current.uploadIds).toEqual([{ uploadId: 9 }]);

    act(() => result.current.setAltText(result.current.attachments[0]!.id, "  En kat  "));
    expect(result.current.uploadIds).toEqual([{ uploadId: 9, altText: "En kat" }]);

    act(() => result.current.setAltText(result.current.attachments[0]!.id, "   "));
    expect(result.current.uploadIds).toEqual([{ uploadId: 9, altText: null }]);
  });

  it("starts from a pasted picture's own description", async () => {
    const result = await attachPhoto(() => "Fra siden");
    expect(result.current.attachments[0]!.altText).toBe("Fra siden");
    expect(result.current.uploadIds).toEqual([{ uploadId: 9, altText: "Fra siden" }]);
  });

  it("seeds an editor from the document's descriptions", () => {
    server.use(metaHandler());
    const { result } = renderHook(
      () =>
        useAttachments({ type: "avatar" }, [
          {
            id: 1,
            uploadId: 9,
            kind: "image",
            position: 0,
            status: "ready",
            url: "/uploads/kat.jpg",
            renditions: null,
            posterUrl: null,
            hlsUrl: null,
            filename: "kat.jpg",
            contentType: "image/jpeg",
            filesize: 1,
            width: null,
            height: null,
            durationSeconds: null,
            waveform: null,
            unplayable: false,
            altText: "Gemt",
          } as never,
        ]),
      { wrapper: wrapper() },
    );
    expect(result.current.attachments[0]!.altText).toBe("Gemt");
    // Shown, not touched: an edit of the text alone leaves it as it is.
    expect(result.current.uploadIds).toEqual([{ uploadId: 9 }]);
  });
});
