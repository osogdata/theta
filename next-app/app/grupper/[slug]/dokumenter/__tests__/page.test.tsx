import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { Suspense, type ReactNode } from "react";
import DocumentsPage from "../page";

/**
 * THE SHELF'S OWN COUNT IS ON THE GROUP DOCUMENT, SO A DELETE HAS TO RE-READ IT
 *
 * The footer reads `group.documentCount` — a cursor-paged collection has no
 * `total` (§1.3/D4), so the number comes off the group document that this page
 * does not own. Uploading invalidates that document; deleting invalidated
 * `["group-by-slug"]`, a key that died with the by-slug hook, so it dropped a
 * row out of the list and left the count below it saying the old number until
 * a reload. Same shape as OSO-432's badges, same fix: `invalidateGroupDocuments`.
 */

vi.mock("next/navigation", () => ({
  usePathname: () => "/grupper/alfa/dokumenter",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const meta = { requestId: "req_test" };
const page = { nextCursor: null, prevCursor: null, hasMore: false };

/**
 * What the server holds, so a re-read can answer something different.
 *
 * `folders` IS ITS OWN LIST since OSO-716, and that is the half of the model
 * this fixture exists to mirror. It used to be derived from `folderOf` — a
 * folder was a string on the document rows, so a fixture could not hold an
 * empty one any more than the database could. Now it can, and the page has to
 * draw it.
 */
const shelf: {
  documents: number[];
  folders: { id: number; name: string }[];
  folderOf: Record<number, number | null>;
  titleOf: Record<number, string>;
} = {
  documents: [1, 2],
  folders: [{ id: 10, name: "Kurser" }],
  folderOf: { 1: null, 2: 10 },
  titleOf: {},
};

const folderNamed = (id: number | null) =>
  id == null ? null : (shelf.folders.find((f) => f.id === id) ?? null);

/**
 * The two predicates this screen is drawn from, and they are DIFFERENT
 * questions since OSO-717:
 *
 *   `canModerate`  may this viewer keep the shelf tidy — the ⋮ on a folder
 *                  card and the "Ny mappe" button, which is what the three
 *                  folder routes apply.
 *   `canUpload`    may they put a file on it — `can.uploadDocument`, which a
 *                  GROUP SETTING can turn off for ordinary members. It was
 *                  `can.createPost`, and that was right only while the two
 *                  were equal.
 *
 * Both mutable, so a test can be a member of a group that allows neither.
 */
let canModerate = true;
let canUpload = true;
/**
 * The ROW's own predicate — uploader or moderator. It governs the move as
 * well as the delete (the API reuses it rather than publishing a `can.move`),
 * so it is what decides whether a row can be picked up at all (OSO-718).
 */
let canDelete = true;

function group() {
  return {
    id: 1,
    slug: "alfa",
    name: "Alfa",
    description: null,
    privacyLevel: "public_group",
    welcomeGreeting: null,
    requiresApproval: false,
    applicationQuestions: [],
    memberCount: 3,
    memberCountBasis: "live",
    coverImageUrl: null,
    baseLocation: null,
    parentGroup: null,
    ancestors: [],
    depth: 1,
    audience: null,
    subGroupCount: 0,
    moderationMode: "flag_mode",
    allowAnonymousPosts: false,
    customEmojisEnabled: false,
    customEmojisWhoCanAdd: "admins_only",
    documentsWhoCanUpload: "moderators_only",
    whoCanInvite: "admins",
    // The number under test: the group's own count, not the list's length.
    documentCount: shelf.documents.length,
    customEmojiCount: 0,
    isFavourite: false,
    unreadCount: 0,
    hiddenTabs: null,
    viewerMembership: {
      status: "active",
      role: "admin",
      isFavourite: false,
      showWelcome: false,
    },
    can: {
      readContent: true,
      createPost: true,
      comment: true,
      react: true,
      join: false,
      leave: true,
      uploadDocument: canUpload,
      moderate: canModerate,
      administer: canModerate,
    },
    pendingCounts: null,
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

const document = (id: number) => ({
  id,
  title: shelf.titleOf[id] ?? `vedtaegter-${id}.pdf`,
  uploadId: id,
  filename: `vedtaegter-${id}.pdf`,
  extension: "pdf",
  filesize: 1024,
  url: `https://example.test/${id}.pdf`,
  uploadedBy: {
    id: 1,
    name: "Ida",
    avatar: { small: null, medium: null, large: null },
  },
  createdAt: "2024-01-01T00:00:00.000Z",
  folder: folderNamed(shelf.folderOf[id] ?? null),
  can: { delete: canDelete },
});

const server = setupServer(
  http.get("*/api/v1/groups/alfa", () => HttpResponse.json({ data: group(), meta })),
  /**
   * THE THREE STATES OF `?folderId=`, answered the way the route answers them:
   * absent is every file, an EMPTY value is the ones in no folder, and an id
   * is that folder. A mock that ignored the parameter would let a page which
   * never sends it pass.
   */
  http.get("*/api/v1/groups/1/documents", ({ request }) => {
    const folderId = new URL(request.url).searchParams.get("folderId");
    const rows = shelf.documents.filter((id) => {
      if (folderId === null) return true;
      return folderId === ""
        ? shelf.folderOf[id] == null
        : shelf.folderOf[id] === Number(folderId);
    });
    return HttpResponse.json({ data: rows.map(document), page, meta });
  }),
  /** Every folder, EMPTY ONES INCLUDED — the count is a left join now. */
  http.get("*/api/v1/groups/1/documents/folders", () =>
    HttpResponse.json({
      data: shelf.folders.map((folder) => ({
        ...folder,
        documentCount: shelf.documents.filter((id) => shelf.folderOf[id] === folder.id)
          .length,
      })),
      meta,
    }),
  ),
  http.patch("*/api/v1/documents/:id", async ({ params, request }) => {
    const id = Number(params.id);
    const body = (await request.json()) as {
      folderId?: number | null;
      title?: string;
      uploadId?: number;
    };
    patched.push(body);
    // AN ABSENT KEY IS "LEAVE IT ALONE", exactly as the route reads it — a
    // mock that defaulted `folderId` to `null` would let a rename that wrongly
    // unfiles the document pass.
    if (Object.hasOwn(body, "folderId")) shelf.folderOf[id] = body.folderId ?? null;
    if (body.title !== undefined) shelf.titleOf[id] = body.title;
    return HttpResponse.json({ data: document(id), meta });
  }),
  http.delete("*/api/v1/documents/:id", ({ params }) => {
    shelf.documents = shelf.documents.filter((id) => id !== Number(params.id));
    return HttpResponse.json({ data: null, meta });
  }),
  http.post("*/api/v1/uploads", async ({ request }) => {
    // A type the server does not take (OSO-1144's skipped file).
    const file = (await request.formData()).get("file") as File | null;
    if (file?.name.endsWith(".exe")) {
      return HttpResponse.json({ error: { code: "validationFailed" }, meta }, { status: 422 });
    }
    return HttpResponse.json({ data: { id: 99, url: "https://example.test/99.pdf" }, meta });
  }),
  http.post("*/api/v1/groups/1/documents", async ({ request }) => {
    published.push((await request.json()) as PublishedDocument);
    return HttpResponse.json({ data: document(1), meta });
  }),
  /**
   * THE THREE WRITES ON A FOLDER, answered the way the routes answer them —
   * against the folder LIST, which is what they touch now. The rename moves
   * one row and no file; the delete takes the folder's files with it.
   */
  http.post("*/api/v1/groups/1/documents/folders", async ({ request }) => {
    const { name } = (await request.json()) as { name: string };
    folderWrites.push({ op: "create", to: name });
    const created = { id: 100 + shelf.folders.length, name: name.trim() };
    shelf.folders.push(created);
    return HttpResponse.json({ data: { ...created, documentCount: 0 }, meta }, {
      status: 201,
    });
  }),
  http.patch("*/api/v1/groups/1/documents/folders/:id", async ({ params, request }) => {
    const id = Number(params.id);
    const { name } = (await request.json()) as { name: string };
    const folder = shelf.folders.find((f) => f.id === id)!;
    folderWrites.push({ op: "rename", from: folder.name, to: name });
    folder.name = name;
    return HttpResponse.json({
      data: {
        ...folder,
        documentCount: shelf.documents.filter((d) => shelf.folderOf[d] === id).length,
      },
      meta,
    });
  }),
  http.delete("*/api/v1/groups/1/documents/folders/:id", ({ params }) => {
    const id = Number(params.id);
    const folder = shelf.folders.find((f) => f.id === id)!;
    folderWrites.push({ op: "delete", from: folder.name });
    // THE FILES GO WITH IT (OSO-716) — this used to unfile them instead.
    shelf.documents = shelf.documents.filter((d) => shelf.folderOf[d] !== id);
    shelf.folders = shelf.folders.filter((f) => f.id !== id);
    return HttpResponse.json({ data: null, meta });
  }),
);

/** Every write the page sent to a FOLDER, in order. */
const folderWrites: {
  op: "create" | "rename" | "delete";
  from?: string;
  to?: string;
}[] = [];

/** What `POST /groups/{ref}/documents` was asked to file, and where. */
interface PublishedDocument {
  uploadId: number;
  title?: string;
  folderId: number | null;
}
const published: PublishedDocument[] = [];

/** Every `PATCH /documents/{id}` body the page sent, verbatim. */
const patched: { folderId?: number | null; title?: string; uploadId?: number }[] = [];

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  shelf.documents = [1, 2];
  shelf.folders = [{ id: 10, name: "Kurser" }];
  shelf.folderOf = { 1: null, 2: 10 };
  shelf.titleOf = {};
  published.length = 0;
  patched.length = 0;
  folderWrites.length = 0;
  canModerate = true;
  canUpload = true;
  canDelete = true;
});
afterAll(() => server.close());

async function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  // `use(params)` suspends until the promise settles, as it does in the App
  // Router, so the first commit has to be awaited.
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <DocumentsPage params={Promise.resolve({ slug: "alfa" })} />
      </Suspense>,
      { wrapper: Wrapper },
    );
  });
}

describe("the group's document shelf", () => {
  it("re-reads the group's own count when a document is deleted", async () => {
    await renderPage();

    expect(await screen.findByText("2 dokumenter")).toBeDefined();

    fireEvent.click((await screen.findAllByTitle("Slet dokument"))[0]!);
    // The shared ConfirmDialog, not the two buttons that used to swap into the
    // row and compete for its width (OSO-688).
    expect(await screen.findByText("Slet dokumentet?")).toBeDefined();
    fireEvent.click(await screen.findByRole("button", { name: "Slet" }));

    // The row goes, and so does the number below it — both come from the
    // server, and the count lives on a document this page does not own.
    await waitFor(() => expect(screen.queryByText("vedtaegter-1.pdf")).toBeNull());
    await waitFor(() => expect(screen.getByText("1 dokument")).toBeDefined());
  });

  /** OSO-1339: the row is the way to the document's own page, not the raw file. */
  it("opens the document's own page from its row", async () => {
    await renderPage();

    const link = await screen.findByRole("link", { name: "vedtaegter-1.pdf" });
    expect(link.getAttribute("href")).toBe("/grupper/alfa/dokumenter/1");
    expect(link.getAttribute("target")).toBeNull();
  });

  /**
   * OSO-587. The root shows the FOLDERS and the loose files, and nothing else:
   * a file inside a folder must not also be listed under it, or the tab is the
   * same flat pile with headings on top.
   */
  it("shows folders above the loose files, and opens one", async () => {
    await renderPage();

    expect(await screen.findByText("Kurser")).toBeDefined();
    expect(await screen.findByText("1 fil")).toBeDefined();
    // The loose file is listed; the one in "Kurser" is not.
    expect(await screen.findByText("vedtaegter-1.pdf")).toBeDefined();
    expect(screen.queryByText("vedtaegter-2.pdf")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Kurser/ }));

    await waitFor(() => expect(screen.getByText("vedtaegter-2.pdf")).toBeDefined());
    expect(screen.queryByText("vedtaegter-1.pdf")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "← Alle dokumenter" }));
    await waitFor(() => expect(screen.getByText("vedtaegter-1.pdf")).toBeDefined());
  });

  /**
   * Moving a file has to refresh BOTH lists — the shelf it sits on and the
   * folder counts beside it. A move that only re-read the shelf would leave a
   * folder card claiming a count it no longer has.
   */
  it("moves a file into a folder and updates the folder's count with it", async () => {
    await renderPage();

    expect(await screen.findByText("1 fil")).toBeDefined();

    fireEvent.click((await screen.findAllByTitle("Flyt til mappe"))[0]!);
    // Scoped to the dialog: the folder CARD behind it carries the same name,
    // and "Kurser" the destination is not "Kurser" the shelf you are on.
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Kurser/ }));

    await waitFor(() => expect(screen.getByText("2 filer")).toBeDefined());
    // It left the loose list with the same click.
    await waitFor(() => expect(screen.queryByText("vedtaegter-1.pdf")).toBeNull());
  });

  /**
   * OSO-1253: a short shelf's card cut a row's ⋮ panel off. jsdom has no
   * layout, so this holds the cause: no ancestor of the ⋮ clips.
   */
  it("does not clip a row's ⋮ menu to the card", async () => {
    await renderPage();

    const trigger = (await screen.findAllByRole("button", { name: /^Handlinger for/ }))[0]!;
    for (let el = trigger.parentElement; el; el = el.parentElement) {
      expect(el.className).not.toMatch(/\boverflow-(hidden|clip)\b/);
    }
  });

  /**
   * OSO-609. THE DROP AND THE BUTTON MUST GIVE THE SAME ANSWER TO "WHERE DID
   * MY FILE GO" — both file into the folder you are standing in, because both
   * go through the one mutation that reads `openFolder`. A drop handler with
   * its own create call is exactly how the two would drift apart.
   */
  it("files a dropped file into the folder the reader is standing in", async () => {
    await renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /^Kurser/ }));
    await waitFor(() => expect(screen.getByText("vedtaegter-2.pdf")).toBeDefined());

    const file = new File(["%PDF-"], "referat.pdf", { type: "application/pdf" });
    // Dropped anywhere on the card: the listener is on the card and `drop`
    // bubbles, which is what makes the empty state and the folder grid targets
    // too.
    fireEvent.drop(screen.getByPlaceholderText("Søg i dokumenter..."), {
      dataTransfer: { files: [file], types: ["Files"] },
    });

    await waitFor(() => expect(published).toHaveLength(1));
    expect(published[0]!.folderId).toBe(10);
    expect(published[0]!.uploadId).toBe(99);
  });

  /**
   * OSO-611. A rename sends the TITLE AND NOTHING ELSE — the folder key must
   * be absent, not `null`, or renaming a file would silently take it out of
   * its folder.
   */
  it("renames a document without moving it", async () => {
    await renderPage();
    await screen.findByText("vedtaegter-1.pdf");

    fireEvent.click((await screen.findAllByTitle("Omdøb dokument"))[0]!);
    fireEvent.change(await screen.findByLabelText("Dokumentets navn"), {
      target: { value: "Referat, generalforsamling 2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Gem" }));

    await waitFor(() => expect(patched).toHaveLength(1));
    expect(patched[0]).toEqual({ title: "Referat, generalforsamling 2026" });
    expect(Object.hasOwn(patched[0]!, "folderId")).toBe(false);
    await waitFor(() =>
      expect(screen.getByText("Referat, generalforsamling 2026")).toBeDefined(),
    );
  });

  /**
   * OSO-610. The replace sends ONLY `uploadId` — the document keeps its id,
   * its name and its folder, so a body that also carried `folder` or `title`
   * would be claiming to change things the button never offered.
   */
  it("replaces the file behind a document without moving or renaming it", async () => {
    await renderPage();
    await screen.findByText("vedtaegter-1.pdf");

    // Rendered ONCE per row, outside both the hover row and the ⋮ that share
    // it — a file input inside the `hidden` half cannot be opened by the other.
    const input = screen.getByLabelText(
      "Udskift filen bag vedtaegter-1.pdf",
    ) as HTMLInputElement;
    const file = new File(["%PDF-"], "ny-udgave.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(patched).toHaveLength(1));
    expect(patched[0]).toEqual({ uploadId: 99 });
    // The shelf is re-read, and no document was published or removed.
    expect(published).toHaveLength(0);
  });

  /**
   * OSO-688. The five row actions are `pointer-fine:`-hidden, which on a touch
   * screen meant "always shown": they took the whole row, the title truncated
   * to nothing and the line under it rendered on top of them. The same five
   * are now also a ⋮, and that half is what a phone gets.
   *
   * JSDOM applies no CSS, so BOTH halves are in the tree here — which is the
   * useful thing to assert: that they are the same actions, driving the same
   * dialogs, and that nothing that must exist once (the file input) exists
   * twice.
   */
  it("offers the same row actions behind a ⋮, for a layout with no hover", async () => {
    await renderPage();
    await screen.findByText("vedtaegter-1.pdf");

    fireEvent.click(
      screen.getByRole("button", { name: "Handlinger for vedtaegter-1.pdf" }),
    );

    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Kopiér link", "Udskift filen", "Omdøb", "Flyt til mappe", "Slet"]);

    // The rows drive the same dialogs the hover row does.
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Omdøb" }));
    expect(await screen.findByLabelText("Dokumentets navn")).toBeDefined();

    // One input per row, not one per layout.
    expect(
      screen.getAllByLabelText("Udskift filen bag vedtaegter-1.pdf"),
    ).toHaveLength(1);
  });

  /**
   * OSO-689. A rename is a write to the FOLDER route and both lists have to be
   * re-read: the card above and the folder named on every row under it.
   */
  it("renames a folder from the card's own ⋮", async () => {
    await renderPage();
    await screen.findByText("Kurser");

    fireEvent.click(
      screen.getByRole("button", { name: "Handlinger for mappen Kurser" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Omdøb" }));

    fireEvent.change(await screen.findByLabelText("Mappens navn"), {
      target: { value: "Kurser og ture" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Gem" }));

    await waitFor(() => expect(folderWrites).toHaveLength(1));
    expect(folderWrites[0]).toEqual({
      op: "rename",
      from: "Kurser",
      to: "Kurser og ture",
    });
    // The card is re-read under the new name, with its file still in it.
    await waitFor(() => expect(screen.getByText("Kurser og ture")).toBeDefined());
    expect(screen.getByText("1 fil")).toBeDefined();
  });

  /**
   * IT USED TO MERGE. Renaming onto a name the group already had joined the
   * two folders — the only thing it could mean when a folder was a string on
   * its files — and this dialog's job was to warn first. Since OSO-716 the
   * server refuses it (409), so the press is stopped here instead.
   */
  it("refuses a rename onto a name the group already has", async () => {
    shelf.documents = [1, 2, 3];
    shelf.folders = [
      { id: 10, name: "Kurser" },
      { id: 11, name: "Referater" },
    ];
    shelf.folderOf = { 1: null, 2: 10, 3: 11 };
    await renderPage();
    await screen.findByText("Referater");

    fireEvent.click(
      screen.getByRole("button", { name: "Handlinger for mappen Referater" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Omdøb" }));
    fireEvent.change(await screen.findByLabelText("Mappens navn"), {
      target: { value: "kurser" },
    });

    // Case-insensitively, as the unique index folds it.
    expect(
      await screen.findByText(/allerede en mappe, der hedder Kurser/),
    ).toBeDefined();
    // And the request is not sent at all.
    expect(screen.getByRole("button", { name: "Gem" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Gem" }));
    expect(folderWrites).toHaveLength(0);
  });

  /**
   * OSO-716. "Slet mappe" takes the files with it, which is what the word
   * means and what it did NOT do before — the folder was a string on those
   * files, so deleting it could only unfile them. The count is in the question
   * because this destroys other members' files and cannot be undone.
   */
  it("deletes a folder and the files in it, after asking with the count", async () => {
    await renderPage();
    await screen.findByText("Kurser");
    expect(screen.getByText("vedtaegter-1.pdf")).toBeDefined();

    fireEvent.click(
      screen.getByRole("button", { name: "Handlinger for mappen Kurser" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Slet mappe" }));

    expect(await screen.findByText("Slet mappen Kurser og filen i den?")).toBeDefined();
    expect(screen.getByText(/kan ikke fortrydes/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Slet mappe og filer" }));

    await waitFor(() => expect(folderWrites).toHaveLength(1));
    expect(folderWrites[0]).toEqual({ op: "delete", from: "Kurser" });

    // The card is gone and so is the file that was in it. The loose one stays.
    await waitFor(() => expect(screen.queryByText("Kurser")).toBeNull());
    expect(screen.getByText("vedtaegter-1.pdf")).toBeDefined();
    expect(screen.queryByText("vedtaegter-2.pdf")).toBeNull();
  });

  /**
   * THE VERB THIS FILE'S HEADER USED TO SAY DID NOT EXIST. An empty folder was
   * impossible while a folder was the string on its files; "der er ingenting
   * at oprette" was true, and it was the complaint.
   */
  it("creates an empty folder, which then stands on the shelf", async () => {
    await renderPage();
    await screen.findByText("Kurser");

    fireEvent.click(screen.getByRole("button", { name: "Ny mappe" }));
    fireEvent.change(await screen.findByLabelText("Mappens navn"), {
      target: { value: "Referater" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Opret mappe" }));

    await waitFor(() => expect(folderWrites).toHaveLength(1));
    expect(folderWrites[0]).toEqual({ op: "create", to: "Referater" });

    // On the shelf, empty, and no file was published to make it exist.
    await waitFor(() => expect(screen.getByText("Referater")).toBeDefined());
    expect(screen.getByText("0 filer")).toBeDefined();
    expect(published).toHaveLength(0);
  });

  /** An empty folder stays when its last file is moved out — the complaint. */
  it("keeps a folder standing when the last file leaves it", async () => {
    await renderPage();
    await screen.findByText("Kurser");

    fireEvent.click(await screen.findByRole("button", { name: /^Kurser/ }));
    await waitFor(() => expect(screen.getByText("vedtaegter-2.pdf")).toBeDefined());

    fireEvent.click((await screen.findAllByTitle("Flyt til mappe"))[0]!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Direkte i Dokumenter/ }));

    fireEvent.click(await screen.findByRole("button", { name: "← Alle dokumenter" }));
    // The card is still there, now empty.
    await waitFor(() => expect(screen.getByText("0 filer")).toBeDefined());
    expect(screen.getByText("Kurser")).toBeDefined();
  });

  /**
   * REGRESSION. Which folder is open became an ID whose ROW is looked up in a
   * list, so "no folder" is `undefined` at the root — and the empty state
   * tested `openFolder !== null`, which `undefined` satisfies. The tab's own
   * empty state therefore read "Mappen er tom" to somebody standing in no
   * folder at all. Nothing asserted the wording, so CI was green.
   */
  it("says the TAB is empty at the root, not that a folder is", async () => {
    shelf.documents = [];
    shelf.folders = [];
    shelf.folderOf = {};
    await renderPage();

    expect(await screen.findByText("Ingen dokumenter delt endnu")).toBeDefined();
    expect(screen.queryByText("Mappen er tom")).toBeNull();
    expect(screen.getByText("Upload det første dokument for at komme i gang")).toBeDefined();
  });

  /** …and inside an empty folder it really is the folder that is empty. */
  it("says the FOLDER is empty when standing in one", async () => {
    shelf.documents = [1];
    shelf.folderOf = { 1: null };
    await renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /^Kurser/ }));
    expect(await screen.findByText("Mappen er tom")).toBeDefined();
    expect(screen.queryByText("Ingen dokumenter delt endnu")).toBeNull();
  });

  /**
   * OSO-718 — DRAG A ROW ONTO A FOLDER CARD.
   *
   * A SHORTCUT FOR A MOUSE, not a replacement: HTML5 drag does not exist on
   * touch and cannot be reached from the keyboard, so ⋮ → "Flyt" is still the
   * way this is done and is tested above.
   */
  describe("dragging a file onto a folder", () => {
    /** What a real drag carries: our media type, an id, and no files. */
    const documentDrag = (id: number) => {
      const store: Record<string, string> = {
        "application/x-theta-document": String(id),
      };
      return {
        types: Object.keys(store),
        getData: (type: string) => store[type] ?? "",
        setData: (type: string, value: string) => {
          store[type] = value;
        },
        dropEffect: "none",
        effectAllowed: "none",
        files: [] as File[],
      };
    };

    it("moves the file into the folder it is dropped on", async () => {
      await renderPage();
      await screen.findByText("vedtaegter-1.pdf");

      const card = screen.getByRole("button", { name: /^Kurser/ }).parentElement!;
      const dataTransfer = documentDrag(1);
      fireEvent.dragOver(card, { dataTransfer });
      fireEvent.drop(card, { dataTransfer });

      await waitFor(() => expect(patched).toHaveLength(1));
      expect(patched[0]).toEqual({ folderId: 10 });
      // The shelf is re-read: the loose file has left the root list.
      await waitFor(() => expect(screen.queryByText("vedtaegter-1.pdf")).toBeNull());
      expect(screen.getByText("2 filer")).toBeDefined();
    });

    /**
     * THE BREADCRUMB IS THE WAY OUT. Standing in a folder there is no card for
     * the loose list, so the link that walks you back is also the target that
     * sends a file there.
     */
    it("takes a file out of a folder when dropped on the breadcrumb", async () => {
      await renderPage();
      fireEvent.click(await screen.findByRole("button", { name: /^Kurser/ }));
      await waitFor(() => expect(screen.getByText("vedtaegter-2.pdf")).toBeDefined());

      const crumb = screen.getByRole("button", { name: "← Alle dokumenter" });
      const dataTransfer = documentDrag(2);
      fireEvent.dragOver(crumb, { dataTransfer });
      fireEvent.drop(crumb, { dataTransfer });

      await waitFor(() => expect(patched).toHaveLength(1));
      expect(patched[0]).toEqual({ folderId: null });
    });

    /**
     * REGRESSION GUARD FOR OSO-609, and it has to be the HIGHLIGHT it asserts.
     *
     * The tab has been a drop zone for files from the desktop since then, and
     * that listener separates the two drags on `types.includes("Files")`. The
     * obvious test — drag a row over it and assert nothing was published —
     * PASSES WITH THAT CHECK DELETED, because the drop handler also bails on
     * `files.length === 0`. It would have been an assertion that happened to
     * be true for a reason it was not about. The overlay is driven by
     * `dragEnter` alone, so it is the thing that moves when the separation
     * breaks: a row dragged over the shelf must not make it say "Slip filerne
     * her".
     */
    it("does not confuse a row drag with a file dropped from the desktop", async () => {
      await renderPage();
      await screen.findByText("vedtaegter-1.pdf");

      const zone = screen.getByPlaceholderText("Søg i dokumenter...");

      // OUR drag, over the upload zone: no invitation to drop a file.
      fireEvent.dragEnter(zone, { dataTransfer: documentDrag(1) });
      expect(screen.queryByText("Slip filerne her")).toBeNull();
      fireEvent.drop(zone, { dataTransfer: documentDrag(1) });
      await waitFor(() => expect(published).toHaveLength(0));

      // A file from the desktop still gets the invitation, and still uploads.
      const file = new File(["%PDF-"], "referat.pdf", { type: "application/pdf" });
      fireEvent.dragEnter(zone, { dataTransfer: { files: [file], types: ["Files"] } });
      expect(screen.getByText("Slip filerne her")).toBeDefined();
      fireEvent.drop(zone, { dataTransfer: { files: [file], types: ["Files"] } });
      await waitFor(() => expect(published).toHaveLength(1));
    });

    /**
     * A row the viewer may not MOVE is not draggable at all. `can.delete` is
     * the move's own predicate — the API reuses it rather than publishing a
     * `can.move` — so a drag that could only end in a 403 never starts.
     */
    it("does not let a file be dragged when the viewer may not move it", async () => {
      canDelete = false;
      await renderPage();

      const title = await screen.findByText("vedtaegter-1.pdf");
      // `draggable={false}` RENDERS THE ATTRIBUTE as "false" rather than
      // omitting it, so the value is the assertion — `[draggable]` alone
      // matches either state and would pass on the bug.
      expect(title.closest("[draggable]")?.getAttribute("draggable")).toBe("false");
    });

    it("lets a file be dragged when the viewer may move it", async () => {
      await renderPage();

      const title = await screen.findByText("vedtaegter-1.pdf");
      expect(title.closest("[draggable]")?.getAttribute("draggable")).toBe("true");
    });
  });

  /**
   * OSO-717. THE UPLOAD BUTTON FOLLOWS `can.uploadDocument`, NOT
   * `can.createPost` — a group can say only its moderators fill the document
   * tab, and `createPost` knows nothing about that setting, so the button
   * would have been drawn for a member the route then refuses (D11).
   */
  it("hides the upload button from a member the group does not let upload", async () => {
    canUpload = false;
    await renderPage();
    await screen.findByText("Kurser");

    expect(screen.queryByRole("button", { name: /Upload dokument/ })).toBeNull();
    // …and the empty-state nudge to upload the first one goes with it.
    expect(
      screen.queryByText("Upload det første dokument for at komme i gang"),
    ).toBeNull();
  });

  /** The two are separate: a moderator of a members-only tab still uploads. */
  it("keeps the upload button for somebody who may upload but not moderate", async () => {
    canModerate = false;
    await renderPage();
    await screen.findByText("Kurser");

    expect(screen.getByRole("button", { name: /Upload dokument/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Ny mappe" })).toBeNull();
  });

  /** Creating a folder is a MODERATOR act, and the button says so by absence. */
  it("gives an ordinary member no way to create a folder", async () => {
    canModerate = false;
    await renderPage();
    await screen.findByText("Kurser");
    expect(screen.queryByRole("button", { name: "Ny mappe" })).toBeNull();
  });

  /**
   * A FOLDER IS NOT A FILE. `can.delete` on a row is the uploader OR a
   * moderator; the folder routes need `can.moderate`, because a folder holds
   * other members' files — so the card's ⋮ is drawn from that and an ordinary
   * member does not get one. The file's own actions are untouched.
   */
  it("gives an ordinary member no ⋮ on a folder card", async () => {
    canModerate = false;
    await renderPage();
    await screen.findByText("Kurser");

    expect(
      screen.queryByRole("button", { name: "Handlinger for mappen Kurser" }),
    ).toBeNull();
    // And the folder still opens.
    fireEvent.click(screen.getByText("Kurser"));
    await waitFor(() => expect(screen.getByText("vedtaegter-2.pdf")).toBeDefined());
  });

  /** Dragging selected text over the tab is not an upload. */
  /**
   * OSO-1260. The card is drawn only once the list has arrived, after
   * everything the listener's effect depends on has settled, so an effect that
   * read a ref found no card and never ran again: the shelf ignored a drag
   * from the desktop. Here the list comes last, as it can in a browser.
   */
  it("takes a dropped file even when the list arrives after everything else", async () => {
    server.use(
      http.get("*/api/v1/groups/1/documents", async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return HttpResponse.json({ data: shelf.documents.map(document), page, meta });
      }),
    );
    await renderPage();
    const zone = await screen.findByPlaceholderText("Søg i dokumenter...");

    const file = new File(["%PDF-"], "referat.pdf", { type: "application/pdf" });
    fireEvent.dragEnter(zone, { dataTransfer: { files: [file], types: ["Files"] } });
    expect(screen.getByText("Slip filerne her")).toBeDefined();
    fireEvent.drop(zone, { dataTransfer: { files: [file], types: ["Files"] } });

    await waitFor(() => expect(published).toHaveLength(1));
    expect(published[0]!.folderId).toBeNull();
  });

  /** And the footer counts where you are standing, not the whole shelf. */
  it("counts the open folder's files in the footer, and none while searching", async () => {
    await renderPage();
    expect(await screen.findByText("2 dokumenter")).toBeDefined();

    fireEvent.click(await screen.findByRole("button", { name: /^Kurser/ }));
    await waitFor(() => expect(screen.getByText("vedtaegter-2.pdf")).toBeDefined());
    expect(screen.getByText("1 dokument")).toBeDefined();
    expect(screen.queryByText("2 dokumenter")).toBeNull();

    fireEvent.change(screen.getByPlaceholderText("Søg i dokumenter..."), { target: { value: "vedt" } });
    await waitFor(() => expect(screen.queryByText("1 dokument")).toBeNull());
  });

  it("ignores a drop that carries no files", async () => {
    await renderPage();
    await screen.findByText("vedtaegter-1.pdf");

    fireEvent.drop(screen.getByPlaceholderText("Søg i dokumenter..."), {
      dataTransfer: { files: [], types: ["text/plain"] },
    });

    await act(async () => {});
    expect(published).toHaveLength(0);
  });

  /**
   * OSO-1144 — A WHOLE FOLDER. Picked (`webkitdirectory`, every file with its
   * `webkitRelativePath`) or dropped (a directory entry to walk).
   */
  describe("uploading a folder", () => {
    const inFolder = (folder: string, name: string) => {
      const file = new File(["x"], name, { type: "application/pdf" });
      Object.defineProperty(file, "webkitRelativePath", { value: `${folder}/${name}` });
      return file;
    };
    const pick = (files: File[]) =>
      fireEvent.change(globalThis.document.querySelector("input[webkitdirectory]")!, {
        target: { files },
      });

    it("makes a moderator a folder of the same name and fills it, minus the litter", async () => {
      await renderPage();
      await screen.findByText("vedtaegter-1.pdf");
      expect(screen.getByRole("button", { name: /Upload mappe/ })).toBeDefined();

      pick([
        inFolder("Materiale", "plan.pdf"),
        inFolder("Materiale", ".DS_Store"),
        inFolder("Materiale", "uge-1.pdf"),
      ]);

      await waitFor(() => expect(published).toHaveLength(2));
      expect(folderWrites).toEqual([{ op: "create", to: "Materiale" }]);
      expect(published.map((p) => [p.title, p.folderId])).toEqual([
        ["plan.pdf", 101],
        ["uge-1.pdf", 101],
      ]);
      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toBe("2 filer lagt op i Materiale."),
      );
    });

    it("fills the folder the group already has rather than making a second", async () => {
      await renderPage();
      await screen.findByText("vedtaegter-1.pdf");
      pick([inFolder("kurser", "plan.pdf")]);

      await waitFor(() => expect(published).toHaveLength(1));
      expect(folderWrites).toEqual([]);
      expect(published[0]!.folderId).toBe(10);
    });

    it("leaves a member's files loose, since a folder is a moderator's to make", async () => {
      canModerate = false;
      await renderPage();
      await screen.findByText("vedtaegter-1.pdf");
      pick([inFolder("Materiale", "plan.pdf")]);

      await waitFor(() => expect(published).toHaveLength(1));
      expect(folderWrites).toEqual([]);
      expect(published[0]!.folderId).toBeNull();
    });

    it("names the files it could not upload, and uploads the rest", async () => {
      await renderPage();
      await screen.findByText("vedtaegter-1.pdf");
      pick([inFolder("Materiale", "program.exe"), inFolder("Materiale", "plan.pdf")]);

      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toBe(
          "1 fil lagt op i Materiale. 1 fil kunne ikke lægges op, tjek at filtypen er tilladt: program.exe.",
        ),
      );
      expect(published.map((p) => p.title)).toEqual(["plan.pdf"]);
    });

    it("refuses a folder past the cap before uploading anything", async () => {
      await renderPage();
      await screen.findByText("vedtaegter-1.pdf");
      pick(Array.from({ length: 101 }, (_, i) => inFolder("Arkiv", `${i}.pdf`)));

      expect((await screen.findByRole("alert")).textContent).toContain("højst lægges 100 filer");
      expect(folderWrites).toEqual([]);
      expect(published).toHaveLength(0);
    });

    it("walks a dropped folder, nested files included", async () => {
      const fileEntry = (name: string) => ({
        isFile: true,
        isDirectory: false,
        name,
        file: (ok: (f: File) => void) => ok(new File(["x"], name)),
      });
      const dirEntry = (name: string, children: object[]) => {
        let read = false;
        return {
          isFile: false,
          isDirectory: true,
          name,
          createReader: () => ({
            readEntries: (ok: (batch: object[]) => void) => {
              ok(read ? [] : children);
              read = true;
            },
          }),
        };
      };
      const dropped = dirEntry("Referater", [
        fileEntry("januar.pdf"),
        dirEntry("2025", [fileEntry("december.pdf")]),
      ]);

      await renderPage();
      await screen.findByText("vedtaegter-1.pdf");
      fireEvent.drop(screen.getByPlaceholderText("Søg i dokumenter..."), {
        dataTransfer: {
          files: [new File([], "Referater")],
          items: [{ webkitGetAsEntry: () => dropped }],
          types: ["Files"],
        },
      });

      await waitFor(() => expect(published).toHaveLength(2));
      expect(folderWrites).toEqual([{ op: "create", to: "Referater" }]);
      expect(published.map((p) => p.title).sort()).toEqual(["december.pdf", "januar.pdf"]);
    });
  });
});
