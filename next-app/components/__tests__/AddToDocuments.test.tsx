import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { Attachment, PostCard as V1PostCard } from "@theta/api-client";
import { PostCard } from "../PostCard";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/grupper/alfa",
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ data: null }) }));

/**
 * OSO-1143 — a file on a post, filed in the group's documents. The document is
 * the attachment's own upload, so the only thing sent is its `uploadId` and
 * the folder picked.
 *
 * OSO-1255 — from the post's ⋮, not from a button beside the chip, and only
 * while the documents do not hold the file yet.
 */

const meta = { requestId: "req_test" };
const published: { uploadId: number; folderId: number | null }[] = [];
let answerNext: "fail" | "conflict" | null = null;

const server = setupServer(
  http.get("*/api/v1/groups/7/documents/folders", () =>
    HttpResponse.json({ data: [{ id: 10, name: "Kurser", documentCount: 2 }], meta }),
  ),
  http.post("*/api/v1/groups/7/documents", async ({ request }) => {
    const answer = answerNext;
    answerNext = null;
    if (answer === "fail") {
      return HttpResponse.json({ error: { code: "internalError" }, meta }, { status: 500 });
    }
    if (answer === "conflict") {
      return HttpResponse.json({ error: { code: "conflict" }, meta }, { status: 409 });
    }
    published.push((await request.json()) as (typeof published)[number]);
    return HttpResponse.json({ data: { id: 1 }, meta }, { status: 201 });
  }),
);

// PostCard reads `/meta` on its own; nothing here depends on the answer.
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  published.length = 0;
  answerNext = null;
});
afterAll(() => server.close());

const fileNamed = (filename: string, uploadId: number, extra: Partial<Attachment> = {}) =>
  ({
    id: uploadId * 10,
    uploadId,
    kind: "file",
    position: 0,
    status: "ready",
    url: `https://example.test/${filename}`,
    renditions: null,
    posterUrl: null,
    hlsUrl: null,
    filename,
    contentType: "application/zip",
    filesize: 2048,
    width: null,
    height: null,
    durationSeconds: null,
    waveform: null,
    unplayable: false,
    ...extra,
  }) as unknown as Attachment;

const zip = fileNamed("materiale.zip", 55, { inDocuments: false });

function renderPost(attachments: Attachment[], addToDocuments = true) {
  const post = {
    id: 1,
    group: { id: 7, name: "Alfa", slug: "alfa" },
    author: null,
    authorAffiliation: null,
    isAnonymous: true,
    anonymousAuthorRef: null,
    title: null,
    bodyHtml: "",
    excerpt: "",
    attachments,
    polls: [],
    createdAt: new Date().toISOString(),
    publishedAt: new Date().toISOString(),
    bumpedAt: new Date().toISOString(),
    editedAt: null,
    replyCount: 0,
    reactions: { counts: [], mine: null },
    comments: [],
    isPinned: false,
    isBookmarked: false,
    viewerLastSeenAt: null,
    unreadCommentCount: 0,
    isHidden: false,
    broadcast: null,
    can: {
      edit: false, delete: false, hide: false, unhide: false, react: false, comment: false,
      flag: false, pin: false, unpin: false, makePublic: false, makePrivate: false,
      addToDocuments,
    },
    permalink: "/grupper/alfa/opslag/1",
  } as unknown as V1PostCard;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <PostCard post={post} />
    </QueryClientProvider>,
  );
}

const menu = () => screen.queryByRole("button", { name: /^Handlinger for opslag fra / });
const addRow = () => {
  fireEvent.click(menu()!);
  return screen.queryByRole("menuitem", { name: "Tilføj til dokumenter" });
};

describe("filing a post's file in the group's documents", () => {
  it("offers nothing without the post's say-so, and nothing beside the chip", () => {
    renderPost([zip], false);
    expect(screen.getByRole("link", { name: "Åbn materiale.zip" })).toBeDefined();
    expect(menu()).toBeNull();
    expect(screen.queryByRole("button", { name: /til gruppens dokumenter/ })).toBeNull();
  });

  it("offers nothing for a file the documents already hold", () => {
    renderPost([fileNamed("materiale.zip", 55, { inDocuments: true })]);
    expect(menu()).toBeNull();
  });

  it("files it in the folder picked from the ⋮, links to the shelf, and stops offering it", async () => {
    renderPost([zip]);
    fireEvent.click(addRow()!);
    // The folder step names the file it is filing, and is read out with the dialog.
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
      "Vælg en mappe til materiale.zip.",
    );

    fireEvent.click(await screen.findByRole("button", { name: "Kurser" }));

    await waitFor(() => expect(published).toEqual([{ uploadId: 55, folderId: 10 }]));
    expect(await screen.findByText("Filen ligger nu i gruppens dokumenter.")).toBeDefined();
    const link = screen.getByRole("link", { name: "Gå til dokumenter" });
    expect(link.getAttribute("href")).toBe("/grupper/alfa/dokumenter");
    // The pressed row is gone; the caret goes to the result, not to <body>.
    await waitFor(() => expect(document.activeElement).toBe(link));

    // It is in now: the post had nothing else in its ⋮, so the ⋮ goes too.
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    await waitFor(() => expect(menu()).toBeNull());
  });

  it("says so when somebody filed it first", async () => {
    renderPost([zip]);
    fireEvent.click(addRow()!);
    await screen.findByRole("button", { name: "Kurser" });

    answerNext = "conflict";
    fireEvent.click(screen.getByRole("button", { name: "Kurser" }));
    expect(await screen.findByText("Filen ligger allerede i gruppens dokumenter.")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks which file first when the post has two", async () => {
    renderPost([zip, fileNamed("referat.pdf", 66, { inDocuments: false })]);
    fireEvent.click(addRow()!);

    fireEvent.click(await screen.findByRole("button", { name: "referat.pdf" }));
    await screen.findByRole("button", { name: "Kurser" });
    // Focus lands in the folder step, which says which file it is for.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Direkte i Dokumenter" }),
      ),
    );
    expect(screen.getByText("Vælg en mappe til referat.pdf.")).toBeDefined();

    // And there is a way back to the other file.
    fireEvent.click(screen.getByRole("button", { name: "Vælg en anden fil" }));
    fireEvent.click(await screen.findByRole("button", { name: "referat.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: "Kurser" }));
    await waitFor(() => expect(published).toEqual([{ uploadId: 66, folderId: 10 }]));
  });

  it("goes back to the files with the failure cleared and focus on the first file", async () => {
    renderPost([zip, fileNamed("referat.pdf", 66, { inDocuments: false })]);
    fireEvent.click(addRow()!);
    fireEvent.click(await screen.findByRole("button", { name: "materiale.zip" }));
    await screen.findByRole("button", { name: "Kurser" });

    answerNext = "fail";
    fireEvent.click(screen.getByRole("button", { name: "Kurser" }));
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Vælg en anden fil" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "materiale.zip" })),
    );
    fireEvent.click(screen.getByRole("button", { name: "referat.pdf" }));
    await screen.findByRole("button", { name: "Kurser" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tells same-named files apart by place when their sizes do not", async () => {
    renderPost([
      fileNamed("scan.pdf", 71, { inDocuments: false, filesize: 0 }),
      fileNamed("scan.pdf", 72, { inDocuments: false, filesize: 0 }),
    ]);
    fireEvent.click(addRow()!);
    expect(await screen.findByRole("button", { name: "scan.pdf (1)" })).toBeDefined();
    expect(screen.getByRole("button", { name: "scan.pdf (2)" })).toBeDefined();
  });

  it("tells two files of the same name apart by their size", async () => {
    renderPost([
      fileNamed("scan.pdf", 71, { inDocuments: false, filesize: 2048 }),
      fileNamed("scan.pdf", 72, { inDocuments: false, filesize: 5 * 1024 * 1024 }),
    ]);
    fireEvent.click(addRow()!);
    expect(await screen.findByRole("button", { name: "scan.pdf (2 KB)" })).toBeDefined();
    expect(screen.getByRole("button", { name: /^scan\.pdf \(5(,0)? MB\)$/ })).toBeDefined();
  });

  it("files it loose, and says so when it fails", async () => {
    renderPost([zip]);
    fireEvent.click(addRow()!);

    // Not pressable before the folders are in, or a quick press files it loose.
    const loose = () => screen.getByRole("button", { name: "Direkte i Dokumenter" }) as HTMLButtonElement;
    expect(loose().disabled).toBe(true);
    await screen.findByRole("button", { name: "Kurser" });

    answerNext = "fail";
    fireEvent.click(loose());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Filen kunne ikke tilføjes. Prøv igen.",
    );

    fireEvent.click(loose());
    await waitFor(() => expect(published).toEqual([{ uploadId: 55, folderId: null }]));
  });
});
