import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import type { Conversation, UserSummary } from "@/lib/api/messages";
import { conversationKey } from "@/lib/hooks/useConversation";
import { ConversationInviteLink } from "../ConversationInviteLink";
import { ConversationDetailsContent } from "../ConversationDetails";

/**
 * OSO-1713: a group conversation's invitation link, as the link part of
 * "Tilføj deltagere", and "Fjern fra samtalen" in the details, both behind
 * the server's `can` flags. The dialog's two parts together are in
 * ConversationMenu.test.
 */

// The QR code is loaded with the link (its own test: ConversationInviteQr.test); here, where it is drawn and of what.
vi.mock("next/dynamic", () => ({
  default: () =>
    function Qr({ url, name }: { url: string; name: string }) {
      return <div data-testid="qr" data-url={url} data-name={name} />;
    },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const copyToClipboard = vi.hoisted(() => vi.fn<(text: string) => Promise<boolean>>(async () => true));
vi.mock("@/lib/clipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/clipboard")>()),
  copyToClipboard,
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  copyToClipboard.mockClear();
});
afterAll(() => server.close());

const meta = { requestId: "req_test" };
const URL_1 = "https://theta.example/invitationer/samtale/first";
const URL_2 = "https://theta.example/invitationer/samtale/second";
const refusal = (code: string, status: number) =>
  HttpResponse.json({ error: { code, message: "Nej.", fields: null, retryAfter: null }, meta }, { status });
const doc = (id: number, joinCount = 0) => ({ id, conversationId: 1, createdBy: null, createdAt: "2026-12-06T10:00:00Z", joinCount });

/**
 * The link routes. `live`: which link the conversation has (0: none). What was
 * asked of the create route is recorded; `mint` may answer for the URL route.
 */
function linkRoutes({ live = 1, joinCount = 0, mint }: { live?: number; joinCount?: number; mint?: (live: number) => Response | undefined } = {}) {
  const state = { live, created: [] as unknown[], reads: 0, mints: 0 };
  server.use(
    http.get("/api/v1/conversations/:id/invite-link", () => {
      state.reads += 1;
      return HttpResponse.json({ data: state.live ? doc(state.live, state.live === 1 ? joinCount : 0) : null, meta });
    }),
    http.post("/api/v1/conversations/:id/invite-link", async ({ request }) => {
      const body = (await request.json()) as { replace?: boolean };
      state.created.push(body);
      if (body.replace) state.live = 2;
      else if (!state.live) state.live = 1;
      return HttpResponse.json({ data: doc(state.live, state.live === 1 ? joinCount : 0), meta }, { status: 201 });
    }),
    http.post("/api/v1/conversations/:id/invite-link/link", () => {
      state.mints += 1;
      return mint?.(state.live) ?? HttpResponse.json({ data: { url: state.live === 1 ? URL_1 : URL_2 }, meta });
    }),
  );
  return state;
}

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

function renderWith(qc: QueryClient, node: ReactNode) {
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

const renderLink = (qc = client(), createAtOnce = false) =>
  renderWith(qc, <ConversationInviteLink conversationId={1} name="Fredagsholdet" createAtOnce={createAtOnce} />);

const link = () => screen.getByLabelText("Link til samtalen") as HTMLInputElement;
/** Press "Udskift invitationslinket" and say yes. */
async function replaceLink() {
  fireEvent.click(screen.getByRole("button", { name: "Udskift invitationslinket" }));
  fireEvent.click((await screen.findAllByRole("button", { name: "Udskift invitationslinket" })).at(-1)!);
}

describe("Del et link", () => {
  it("shows a link the conversation already has at once, to copy, share and scan, and makes none", async () => {
    const routes = linkRoutes({ joinCount: 3 });
    renderLink();

    expect(screen.getByText(/Alle med linket kan komme med i samtalen/)).toBeInTheDocument();
    await waitFor(() => expect(link().value).toBe(URL_1));
    expect(routes.created).toEqual([]);
    expect(screen.getByText("3 er kommet med via linket.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Del linket" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Del et link" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Kopiér" }));
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalledWith(URL_1));
    expect(await screen.findByRole("button", { name: "Kopieret!" })).toBeInTheDocument();

    // The QR code is there with the link, without a press.
    expect(screen.queryByRole("button", { name: "Vis QR-kode" })).toBeNull();
    const qr = screen.getByTestId("qr");
    expect(qr.dataset.url).toBe(URL_1);
    expect(qr.dataset.name).toBe("Fredagsholdet");
  });

  it("makes no link because the dialog opened: only the press on Del et link does", async () => {
    const routes = linkRoutes({ live: 0 });
    renderLink();

    const make = await screen.findByRole("button", { name: "Del et link" });
    expect(screen.queryByTestId("qr")).toBeNull();
    expect(routes.created).toEqual([]);
    expect(routes.mints).toBe(0);
    expect(screen.queryByLabelText("Link til samtalen")).toBeNull();

    fireEvent.click(make);
    await waitFor(() => expect(link().value).toBe(URL_1));
    expect(routes.created).toEqual([{ replace: false }]);
    expect(screen.queryByRole("button", { name: "Del et link" })).toBeNull();
    // The first link is not "a new link, the old one stopped".
    expect(screen.queryByText(/Der er lavet et nyt link/)).toBeNull();
  });

  it("makes the link at once for a chat just started to invite by it", async () => {
    const routes = linkRoutes({ live: 0 });
    renderLink(client(), true);
    await waitFor(() => expect(link().value).toBe(URL_1));
    expect(routes.created).toEqual([{ replace: false }]);
    expect(routes.reads).toBe(0);
    // Just made: replacing it is not offered here.
    expect(screen.queryByRole("button", { name: "Udskift invitationslinket" })).toBeNull();
  });

  it("offers the button again when making the link failed and there is still none", async () => {
    const routes = linkRoutes({ live: 0 });
    server.use(http.post("/api/v1/conversations/:id/invite-link", () => refusal("internalError", 500)));
    renderLink();
    fireEvent.click(await screen.findByRole("button", { name: "Del et link" }));

    expect((await screen.findByRole("alert")).textContent).toBe("Linket kunne ikke hentes.");
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(await screen.findByRole("button", { name: "Del et link" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(routes.live).toBe(0);
  });

  it("makes a new link only after asking, and then shows that one", async () => {
    const routes = linkRoutes({ joinCount: 3 });
    renderLink();
    await waitFor(() => expect(link().value).toBe(URL_1));

    fireEvent.click(screen.getByRole("button", { name: "Udskift invitationslinket" }));
    expect(await screen.findByText("Vil du udskifte invitationslinket?")).toBeInTheDocument();
    expect(screen.getByTestId("qr").dataset.url).toBe(URL_1);
    expect(screen.getByText(/Det gamle link og dets QR-kode holder op med at virke/)).toBeInTheDocument();
    // Asked, not done.
    expect(routes.created).toEqual([]);

    fireEvent.click(screen.getAllByRole("button", { name: "Udskift invitationslinket" }).at(-1)!);
    await waitFor(() => expect(link().value).toBe(URL_2));
    expect(routes.created).toEqual([{ replace: true }]);
    expect(screen.getByTestId("qr").dataset.url).toBe(URL_2);
    expect(screen.getByText("Der er lavet et nyt link. Det gamle virker ikke længere.")).toBeInTheDocument();
    expect(screen.queryByText("3 er kommet med via linket.")).toBeNull();
  });

  it("does not go on offering the old link when making a new one fails half way", async () => {
    // The replace itself goes through (the old link is revoked); minting the new URL fails, twice.
    let failures = 0;
    linkRoutes({
      mint: (live) => {
        if (live !== 2 || failures >= 2) return undefined;
        failures += 1;
        return refusal("internalError", 500);
      },
    });
    renderLink();
    await waitFor(() => expect(link().value).toBe(URL_1));
    await replaceLink();

    // The replace failed and so did the read after it: the revoked URL is not there to copy, share or scan.
    expect((await screen.findByRole("alert")).textContent).toBe("Linket kunne ikke hentes.");
    expect(failures).toBe(2);
    expect(screen.queryByLabelText("Link til samtalen")).toBeNull();
    expect(screen.queryByRole("button", { name: "Kopiér" })).toBeNull();
    expect(screen.queryByTestId("qr")).toBeNull();
    expect(screen.queryByText(/Der er lavet et nyt link/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    await waitFor(() => expect(link().value).toBe(URL_2));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not bring the link back into the cache when the dialog closed while a new one was made", async () => {
    linkRoutes();
    const qc = client();
    const view = renderLink(qc);
    await waitFor(() => expect(link().value).toBe(URL_1));
    await replaceLink();
    view.unmount();

    await waitFor(() => expect(qc.isMutating()).toBe(0));
    expect(qc.getQueryData(["v1", "conversation-invite-link", 1])).toBeUndefined();
  });

  it("does not put the revoked link back when a read of the old one answers late", async () => {
    // The second read of the link's URL hangs until after the replace has answered.
    let release: () => void = () => {};
    const hanging = new Promise<void>((resolve) => (release = resolve));
    let mints = 0;
    linkRoutes();
    // In front of the route above: the second answer is held back, the others fall through to it.
    server.use(
      http.post("/api/v1/conversations/:id/invite-link/link", async () => {
        mints += 1;
        if (mints !== 2) return undefined;
        await hanging;
        return HttpResponse.json({ data: { url: URL_1 }, meta });
      }),
    );
    const qc = client();
    renderLink(qc);
    await waitFor(() => expect(link().value).toBe(URL_1));

    // A second read starts (as a refetch would) and is still out when the link is replaced.
    void qc.refetchQueries({ queryKey: ["v1", "conversation-invite-link", 1] });
    await waitFor(() => expect(mints).toBe(2));
    await replaceLink();
    await waitFor(() => expect(link().value).toBe(URL_2));

    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(link().value).toBe(URL_2);
  });

  it("says so when the link cannot be read, and tries again", async () => {
    linkRoutes();
    let fail = true;
    server.use(http.get("/api/v1/conversations/:id/invite-link", () => (fail ? refusal("forbidden", 403) : undefined)));
    renderLink();

    expect((await screen.findByRole("alert")).textContent).toBe("Linket kunne ikke hentes.");
    expect(screen.queryByRole("button", { name: "Kopiér" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Del et link" })).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    await waitFor(() => expect(link().value).toBe(URL_1));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

const user = (id: number, name: string): UserSummary =>
  ({ id, name, avatar: { small: "", medium: "", large: "" }, isBot: false }) as UserSummary;

function conversation(can: Partial<Conversation["can"]>, others = [user(2, "Bo Bendtsen"), user(3, "Carla Carlsen")]): Conversation {
  return {
    id: 1,
    name: "Fredagsholdet",
    avatar: { small: "", medium: "", large: "" },
    isGroup: true,
    isSelfConversation: false,
    group: null,
    participants: [{ user: user(1, "Anna Andersen"), isSelf: true }, ...others.map((u) => ({ user: u, isSelf: false }))],
    participantCount: others.length + 1,
    formerParticipants: [],
    sharedGroups: [],
    can: { addParticipants: false, inviteLink: false, removeParticipants: false, ...can },
  } as unknown as Conversation;
}

/** The details, reading the conversation the cache holds. */
function renderDetails(document: Conversation) {
  const qc = client();
  qc.setQueryData(conversationKey(1), document);
  // What is cached is the answer: nothing re-reads it under the test.
  qc.setQueryDefaults(conversationKey(1), { staleTime: Infinity });
  renderWith(qc, <ConversationDetailsContent conversationId={1} />);
  return qc;
}

describe("Om samtalen: adding people and removing somebody", () => {
  it("offers neither where the server says no", () => {
    renderDetails(conversation({}));
    expect(screen.getByRole("link", { name: "Bo Bendtsen" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tilføj deltagere" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Fjern/ })).toBeNull();
  });

  it("opens Tilføj deltagere from the details: in a full conversation the link part alone", async () => {
    linkRoutes();
    // Full: nobody can be picked, the link is there to see and replace.
    renderDetails(conversation({ inviteLink: true }));
    fireEvent.click(screen.getByRole("button", { name: "Tilføj deltagere" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Tilføj deltagere" })).toBeInTheDocument();
    // The link part is a labelled section.
    expect(within(dialog).getByRole("region", { name: "Del et link" })).toBeInTheDocument();
    await waitFor(() => expect(link().value).toBe(URL_1));
    expect(within(dialog).queryByRole("combobox")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Tilføj" })).toBeNull();
  });

  it.each([
    ["the link is revoked", 204],
    ["there was no link, which is the same to the reader", 404],
  ])("closes the link of a full conversation after the question: %s", async (_case, status) => {
    let revoked = 0;
    server.use(
      http.delete("/api/v1/conversations/:id/invite-link", () => {
        revoked += 1;
        return status === 204 ? new HttpResponse(null, { status: 204 }) : refusal("notFound", 404);
      }),
    );
    renderDetails(conversation({ inviteLink: false, removeParticipants: true }));

    fireEvent.click(screen.getByRole("button", { name: "Slå invitationslinket fra" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Vil du slå invitationslinket fra?")).toBeInTheDocument();
    expect(revoked).toBe(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Slå invitationslinket fra" }));

    expect((await screen.findByRole("status")).textContent).toBe("Invitationslinket er slået fra.");
    expect(revoked).toBe(1);
    expect(screen.queryByRole("button", { name: "Slå invitationslinket fra" })).toBeNull();
  });

  it("removes a person only after the question, which says the room will see it", async () => {
    let removed: string | null = null;
    server.use(
      http.delete("/api/v1/conversations/:id/participants/:userId", ({ params }) => {
        removed = String(params.userId);
        return HttpResponse.json({ data: conversation({ removeParticipants: true }, [user(3, "Carla Carlsen")]), meta });
      }),
      http.get("/api/v1/conversations", () =>
        HttpResponse.json({ data: [], page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 }, meta }),
      ),
    );
    renderDetails(conversation({ removeParticipants: true }));

    // Everybody else has the button, you do not.
    expect(screen.queryByRole("button", { name: "Fjern fra samtalen: Anna Andersen" })).toBeNull();
    expect(screen.getByRole("button", { name: "Fjern fra samtalen: Carla Carlsen" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fjern fra samtalen: Bo Bendtsen" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Vil du fjerne Bo Bendtsen fra samtalen?")).toBeInTheDocument();
    expect(within(dialog).getByText(/Alle i samtalen kan se, at du har fjernet Bo Bendtsen/)).toBeInTheDocument();
    expect(removed).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Fjern" }));
    await waitFor(() => expect(removed).toBe("2"));
    // The answer is the conversation without them.
    await waitFor(() => expect(screen.queryByRole("link", { name: "Bo Bendtsen" })).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("link", { name: "Carla Carlsen" })).toBeInTheDocument();
  });

  it("keeps the question open and says so when removing fails", async () => {
    server.use(http.delete("/api/v1/conversations/:id/participants/:userId", () => refusal("forbidden", 403)));
    renderDetails(conversation({ removeParticipants: true }));
    fireEvent.click(screen.getByRole("button", { name: "Fjern fra samtalen: Bo Bendtsen" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Fjern" }));

    expect((await screen.findByRole("alert")).textContent).toBe("Det lykkedes ikke at fjerne personen. Prøv igen.");
    expect(screen.getByRole("link", { name: "Bo Bendtsen" })).toBeInTheDocument();
  });
});
