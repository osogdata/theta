import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { PHONE } from "@/lib/hooks/useIsDesktop";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import InviterPage from "../page";
import NewInviteLinkPage from "../nyt-link/page";
import { currentNotice } from "@/lib/notice";

/**
 * "Inviter en ven" on the web (OSO-1015; "Inviter til Theta" until 2026-12-04):
 * my links, Nyt link, Kopiér link, and the ⋯ with Rediger, Slet link and the
 * notify switch. The hooks and the client are real; only the network is stubbed.
 */

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/inviter/nyt-link",
}));
const me = vi.hoisted(() => ({ canInvite: true }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: { id: 1, name: "Ida", can: { invite: me.canInvite } } }),
}));

const meta = { requestId: "req_test" };
const group = (id: number, name: string, privacyLevel = "public_group") => ({ id, slug: `g${id}`, name, privacyLevel });
/** What a new link's message starts out as. */
const DEFAULT_MESSAGE =
  "Lad os få vores fællesskaber ud af big techs klør? Opret en konto på Theta, et non-profit alternativ til sociale medier, og kom med i grupperne.";
let links: { id: number; label: string | null; message?: string | null; groups: { id: number; slug: string; name: string }[]; signupCount: number; createdAt: string; notifySignups?: boolean }[] = [];
const created: unknown[] = [];
const deleted: string[] = [];
const patched: unknown[] = [];
let patchFails = false;

const server = setupServer(
  http.get("*/api/v1/me/invite-links", () => HttpResponse.json({ data: links, meta })),
  http.post("*/api/v1/me/invite-links", async ({ request }) => {
    const body = await request.json();
    created.push(body);
    return HttpResponse.json({ data: { id: 9, label: null, groups: [], signupCount: 0, createdAt: "2026-10-12T10:00:00Z" }, meta }, { status: 201 });
  }),
  http.post("*/api/v1/me/invite-links/:id/link", ({ params }) =>
    HttpResponse.json({ data: { url: `https://theta.dk/invitationer/personlig/tok${params.id}` }, meta }),
  ),
  http.patch("*/api/v1/me/invite-links/:id", async ({ params, request }) => {
    const body = (await request.json()) as { notifySignups?: boolean; label?: string; message?: string; groupIds?: number[] };
    patched.push(body);
    if (patchFails) return HttpResponse.json({ error: { code: "internal", message: "Fejl.", fields: null, retryAfter: null }, meta }, { status: 500 });
    const l = links.find((x) => String(x.id) === params.id)!;
    if (body.notifySignups !== undefined) l.notifySignups = body.notifySignups;
    if (body.label !== undefined) l.label = body.label || null;
    if (body.message !== undefined) l.message = body.message || null;
    if (body.groupIds) l.groups = body.groupIds.map((id) => ({ id, slug: `g${id}`, name: id === 71 ? "Fælleshaven" : "Naboerne" }));
    return HttpResponse.json({ data: l, meta });
  }),
  http.delete("*/api/v1/me/invite-links/:id", ({ params }) => {
    deleted.push(String(params.id));
    links = links.filter((l) => String(l.id) !== params.id);
    return new HttpResponse(null, { status: 204 });
  }),
  http.get("*/api/v1/groups", () =>
    HttpResponse.json({
      data: [group(71, "Fælleshaven"), group(72, "Naboerne", "secret_group")],
      page: { nextCursor: null, prevCursor: null, hasMore: false },
      meta,
    }),
  ),
);

// The QR dialog is a `dynamic()` import. Loaded here, so the first test that
// opens it does not spend its findBy wait on a busy runner transforming it.
beforeAll(async () => {
  await import("@/components/QrDialog");
});
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  cleanup();
  links = [];
  created.length = 0;
  deleted.length = 0;
  patched.length = 0;
  patchFails = false;
  me.canInvite = true;
});
afterAll(() => server.close());

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <InviterPage />
    </QueryClientProvider>,
  );
}

/** "Lav et invitationslink", once it works: it stands from the first paint, usable when the page has arrived. */
async function createButton() {
  const button = await screen.findByRole("button", { name: "Lav et invitationslink" });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  return button;
}

describe("InviterPage", () => {
  it("lists my links: the name, what it recommends and how many came", async () => {
    links = [
      { id: 3, label: "Opgangen", groups: [{ id: 71, slug: "g71", name: "Fælleshaven" }], signupCount: 2, createdAt: "2026-10-01T10:00:00Z" },
      { id: 4, label: null, groups: [], signupCount: 0, createdAt: "2026-10-02T10:00:00Z" },
    ];
    renderPage();

    expect(await screen.findByText("Opgangen")).toBeDefined();
    expect(screen.getByText("Fælleshaven")).toBeDefined();
    expect(screen.getByText(/2 er kommet med/)).toBeDefined();
    expect(screen.getByText("Link uden grupper")).toBeDefined();
  });

  it("makes a link with a group and shows it to copy", async () => {
    renderPage();
    fireEvent.click(await createButton());

    fireEvent.change(screen.getByLabelText("Navn på linket"), { target: { value: "  Haven  " } });
    // Picked in the group picker (OSO-1488), not ticked in a list.
    const recommend = await screen.findByRole("combobox", { name: "Søg efter grupper" });
    fireEvent.focus(recommend);
    fireEvent.change(recommend, { target: { value: "fælles" } });
    fireEvent.click(screen.getByRole("option", { name: /^Fælleshaven/ }));
    expect(screen.getByRole("button", { name: "Fjern Fælleshaven" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Lav link" }));

    const field = (await screen.findByLabelText("Dit invitationslink")) as HTMLInputElement;
    expect(field.value).toBe("https://theta.dk/invitationer/personlig/tok9");
    expect(created).toEqual([{ groupIds: [71], label: "Haven", message: DEFAULT_MESSAGE }]);
  });

  it("shows a members-only sub-group muted with why, and never sends it (OSO-1492)", async () => {
    server.use(
      http.get("*/api/v1/groups", () =>
        HttpResponse.json({
          data: [group(71, "Fælleshaven"), { ...group(73, "Bestyrelsen"), audience: "members_only" }, { ...group(74, "Haveholdet"), audience: "open" }],
          page: { nextCursor: null, prevCursor: null, hasMore: false },
          meta,
        }),
      ),
    );
    renderPage();
    fireEvent.click(await createButton());

    // In the group picker (OSO-1488): offered, muted, with why, and a click takes nothing.
    const recommend = await screen.findByRole("combobox", { name: "Søg efter grupper" });
    fireEvent.focus(recommend);
    const closed = screen.getByRole("option", { name: /^Bestyrelsen/ });
    expect(closed).toHaveAttribute("aria-disabled", "true");
    expect(closed).toHaveTextContent("Kun for medlemmer, kan ikke anbefales");
    fireEvent.click(closed);
    expect(screen.queryByRole("button", { name: "Fjern Bestyrelsen" })).toBeNull();
    // The others as before: an open sub-group and a top-level group are offered.
    expect(screen.getByRole("option", { name: /^Haveholdet/ })).not.toHaveAttribute("aria-disabled");
    fireEvent.click(screen.getByRole("option", { name: /^Fælleshaven/ }));
    fireEvent.click(screen.getByRole("option", { name: /^Haveholdet/ }));
    fireEvent.click(screen.getByRole("button", { name: "Lav link" }));

    await screen.findByLabelText("Dit invitationslink");
    expect(created).toEqual([{ groupIds: [71, 74], message: DEFAULT_MESSAGE }]);
  });

  it("copies a link's URL, minted on the click", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    links = [{ id: 3, label: "Opgangen", groups: [], signupCount: 0, createdAt: "2026-10-01T10:00:00Z" }];
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Kopiér link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://theta.dk/invitationer/personlig/tok3"));
    expect(await screen.findByText("Kopieret!")).toBeDefined();
    // And shown, and copied again without a second request: Safari refuses the first write, which waited for one.
    expect((screen.getByLabelText("Dit invitationslink") as HTMLInputElement).value).toBe("https://theta.dk/invitationer/personlig/tok3");
    fireEvent.click(screen.getByRole("button", { name: "Kopieret!" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  });

  it("opens a link as a QR code, minted on the click, named after its label (OSO-1543)", async () => {
    links = [
      { id: 3, label: "Opgangen", groups: [{ id: 71, slug: "g71", name: "Fælleshaven" }], signupCount: 0, createdAt: "2026-10-01T10:00:00Z" },
      { id: 4, label: null, groups: [{ id: 71, slug: "g71", name: "Fælleshaven" }], signupCount: 0, createdAt: "2026-10-02T10:00:00Z" },
    ];
    renderPage();

    const [first, second] = await screen.findAllByRole("button", { name: "QR-kode" });
    fireEvent.click(first);
    const code = await screen.findByRole("img", { name: "QR-kode til Opgangen" });
    expect(code.querySelector("text")).toBeNull();
    // It copied nothing, so the URL is not put in the row's field either.
    expect(screen.queryByLabelText("Dit invitationslink")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    await waitFor(() => expect(screen.queryByRole("img", { name: "QR-kode til Opgangen" })).toBeNull());

    // No label: no caption, and not the recommended groups in its place.
    fireEvent.click(second);
    expect((await screen.findByRole("img", { name: "QR-kode til invitationslinket" })).querySelector("text")).toBeNull();
  });

  it("asks for a link's URL once, whichever of QR-kode and Kopiér link comes first", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    let minted = 0;
    server.use(
      http.post("*/api/v1/me/invite-links/:id/link", ({ params }) => {
        minted++;
        return HttpResponse.json({ data: { url: `https://theta.dk/invitationer/personlig/tok${String(params.id)}` }, meta });
      }),
    );
    links = [{ id: 3, label: "Opgangen", groups: [], signupCount: 0, createdAt: "2026-10-01T10:00:00Z" }];
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "QR-kode" }));
    await screen.findByRole("img", { name: "QR-kode til Opgangen" });
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    fireEvent.click(screen.getByRole("button", { name: "QR-kode" }));
    await screen.findByRole("img", { name: "QR-kode til Opgangen" });
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));

    fireEvent.click(screen.getByRole("button", { name: "Kopiér link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://theta.dk/invitationer/personlig/tok3"));
    // Copying is what shows the field.
    expect((screen.getByLabelText("Dit invitationslink") as HTMLInputElement).value).toBe("https://theta.dk/invitationer/personlig/tok3");
    expect(minted).toBe(1);
  });

  it("offers the QR code for a link just made", async () => {
    renderPage();
    fireEvent.click(await createButton());
    fireEvent.change(screen.getByLabelText("Navn på linket"), { target: { value: "Haven" } });
    fireEvent.click(screen.getByRole("button", { name: "Lav link" }));
    await screen.findByLabelText("Dit invitationslink");

    fireEvent.click(screen.getByRole("button", { name: "QR-kode" }));
    expect(await screen.findByRole("img", { name: "QR-kode til Haven" })).toBeDefined();
  });

  it("drops a link deactivated elsewhere when its URL is asked for", async () => {
    links = [{ id: 3, label: "Opgangen", groups: [], signupCount: 0, createdAt: "2026-10-01T10:00:00Z" }];
    server.use(
      http.post("*/api/v1/me/invite-links/:id/link", () => {
        links = [];
        return HttpResponse.json({ error: { code: "notFound", message: "Findes ikke.", fields: null, retryAfter: null }, meta }, { status: 404 });
      }),
    );
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Kopiér link" }));
    await waitFor(() => expect(screen.queryByText("Opgangen")).toBeNull());
  });

  it("deletes a link from its ⋯ after asking", async () => {
    links = [{ id: 3, label: "Opgangen", groups: [], signupCount: 0, createdAt: "2026-10-01T10:00:00Z" }];
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Flere valg for Opgangen" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Slet link" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Slet link" }));

    await waitFor(() => expect(deleted).toEqual(["3"]));
    await waitFor(() => expect(screen.queryByText("Opgangen")).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("Linket er slettet");
  });

  it("without Kan invitere: no Nyt link, no Kopiér and no Rediger, but Slet link stays", async () => {
    me.canInvite = false;
    links = [{ id: 3, label: "Opgangen", groups: [], signupCount: 0, createdAt: "2026-10-01T10:00:00Z" }];
    renderPage();

    expect(await screen.findByText("Opgangen")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Lav et invitationslink" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Kopiér link" })).toBeNull();
    expect(screen.queryByRole("button", { name: "QR-kode" })).toBeNull();
    expect(screen.queryByText("Få dine naboer og venner med")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Flere valg for Opgangen" }));
    expect(screen.getByRole("menuitem", { name: "Slet link" })).toBeDefined();
    expect(screen.queryByRole("menuitem", { name: "Rediger" })).toBeNull();
  });

  it("shows a link's personal message in its row", async () => {
    links = [{ id: 3, label: "Opgangen", message: "Kom med, naboer!", groups: [], signupCount: 0, createdAt: "2026-10-01T10:00:00Z" }];
    renderPage();
    expect(await screen.findByText("Kom med, naboer!")).toBeDefined();
    expect(screen.getByText("Ingen har brugt linket endnu")).toBeDefined();
  });

  it("a new link starts with a message, which can be removed or changed", async () => {
    renderPage();
    fireEvent.click(await createButton());
    const message = screen.getByLabelText("Personlig besked") as HTMLTextAreaElement;
    expect(message.value).toBe(DEFAULT_MESSAGE);

    fireEvent.click(screen.getByRole("button", { name: "Fjern besked" }));
    expect(message.value).toBe("");
    // Nothing to remove, so no button to remove it.
    expect(screen.queryByRole("button", { name: "Fjern besked" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Lav link" }));
    await screen.findByLabelText("Dit invitationslink");
    expect(created).toEqual([{ groupIds: [] }]);
  });

  it("edits a link's name, message and groups from its ⋯", async () => {
    links = [{ id: 3, label: "Opgangen", message: "Hej", groups: [{ id: 71, slug: "g71", name: "Fælleshaven" }], signupCount: 0, createdAt: "2026-10-01T10:00:00Z" }];
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Flere valg for Opgangen" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rediger" }));
    const dialog = await screen.findByRole("dialog", { name: "Rediger link" });
    expect((within(dialog).getByLabelText("Navn på linket") as HTMLInputElement).value).toBe("Opgangen");
    expect((within(dialog).getByLabelText("Personlig besked") as HTMLTextAreaElement).value).toBe("Hej");
    // No notify switch here: that one is in the ⋯.
    expect(within(dialog).queryByRole("switch")).toBeNull();

    fireEvent.change(within(dialog).getByLabelText("Navn på linket"), { target: { value: "Trappen" } });
    fireEvent.change(within(dialog).getByLabelText("Personlig besked"), { target: { value: "Kom med!" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Fjern Fælleshaven" }));
    const recommend = await within(dialog).findByRole("combobox", { name: "Søg efter grupper" });
    fireEvent.focus(recommend);
    fireEvent.click(within(dialog).getByRole("option", { name: /^Naboerne/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Færdig" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(patched).toEqual([{ label: "Trappen", message: "Kom med!", groupIds: [72] }]);
    expect(await screen.findByText("Trappen")).toBeDefined();
    expect(screen.getByText("Kom med!")).toBeDefined();
  });

  it("keeps the edit open and says so when the save fails", async () => {
    patchFails = true;
    links = [{ id: 3, label: "Opgangen", groups: [], signupCount: 0, createdAt: "2026-10-01T10:00:00Z" }];
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Flere valg for Opgangen" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rediger" }));
    const dialog = await screen.findByRole("dialog", { name: "Rediger link" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Færdig" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Rediger link" })).toBeDefined();
  });

  it("the new-link dialog has the notify switch on, and sends it only when unchecked", async () => {
    renderPage();
    fireEvent.click(await createButton());

    const sw = screen.getByRole("switch", { name: "Giv besked ved tilmelding" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(sw.getAttribute("aria-describedby")).toBeTruthy();
    fireEvent.click(sw);
    fireEvent.click(screen.getByRole("button", { name: "Lav link" }));

    await screen.findByLabelText("Dit invitationslink");
    expect(created).toEqual([{ groupIds: [], message: DEFAULT_MESSAGE, notifySignups: false }]);
  });

  it("each link's ⋯ has a notify switch that saves at once", async () => {
    links = [{ id: 3, label: "Opgangen", groups: [], signupCount: 0, createdAt: "2026-10-01T10:00:00Z", notifySignups: true }];
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Flere valg for Opgangen" }));
    const sw = screen.getByRole("menuitemcheckbox", { name: /Giv besked ved tilmelding/ });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    await waitFor(() => expect(patched).toEqual([{ notifySignups: false }]));
    // It stays open, showing the new position.
    expect(screen.getByRole("menuitemcheckbox", { name: /Giv besked ved tilmelding/ }).getAttribute("aria-checked")).toBe("false");
  });

  it("puts the switch back and says so when the save fails", async () => {
    patchFails = true;
    links = [{ id: 3, label: "Opgangen", groups: [], signupCount: 0, createdAt: "2026-10-01T10:00:00Z", notifySignups: true }];
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Flere valg for Opgangen" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Giv besked ved tilmelding/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Kunne ikke gemme indstillingen.");
    expect(screen.getByRole("menuitemcheckbox", { name: /Giv besked ved tilmelding/ }).getAttribute("aria-checked")).toBe("true");
  });
});

/** OSO-1532: on a phone Nyt link is a page of its own, not a dialog. */
describe("InviterPage — on a phone", () => {
  it("opens the new-link page", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: query === PHONE, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    renderPage();
    fireEvent.click(await createButton());
    expect(push).toHaveBeenCalledWith("/inviter/nyt-link");
    expect(screen.queryByRole("dialog")).toBeNull();
    vi.unstubAllGlobals();
  });
});

/** OSO-1532: the phone's page holds "Tilbage" while the link is being made, as the dialog holds itself open. */
describe("Nyt link — the page", () => {
  it("offers no form to somebody who may not invite", async () => {
    me.canInvite = false;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NewInviteLinkPage />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Du kan ikke lave invitationslinks.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Lav link" })).toBeNull();
  });

  it("says where the link went when the page is left while it is being made", async () => {
    let answer!: () => void;
    server.use(
      http.post("*/api/v1/me/invite-links", async () => {
        await new Promise<void>((r) => (answer = r));
        return HttpResponse.json({ data: { id: 9, label: null, groups: [], signupCount: 0, createdAt: "2026-10-12T10:00:00Z" }, meta }, { status: 201 });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={qc}>
        <NewInviteLinkPage />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Lav link" }));
    await waitFor(() => expect(answer).toBeDefined());
    view.unmount();
    answer();
    await waitFor(() => expect(currentNotice()?.text).toBe("Linket er lavet — du kan kopiere det fra Inviter en ven."));
  });

  it("holds Tilbage while the link is being made", async () => {
    server.use(http.post("*/api/v1/me/invite-links", () => new Promise<never>(() => {})));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NewInviteLinkPage />
      </QueryClientProvider>,
    );
    const back = await screen.findByRole("link", { name: "Inviter en ven" });
    expect(back).not.toHaveAttribute("aria-disabled");
    fireEvent.click(screen.getByRole("button", { name: "Lav link" }));
    await waitFor(() => expect(back).toHaveAttribute("aria-disabled", "true"));
  });
});
