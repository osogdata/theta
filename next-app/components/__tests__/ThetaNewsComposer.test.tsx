import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { composerProblems, HEADLINE_MAX, ThetaNewsComposer } from "../thetaNews/ThetaNewsComposer";

/**
 * THE SITE ADMINS' COMPOSER FOR "NYHEDER FRA THETA" (OSO-2326, D3, D13): what
 * stops a post beside its field, then a confirm that says who it goes to.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/om/nyheder",
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { id: 5, name: "Ada", admin: true, avatar_template: null } }),
}));

const meta = { requestId: "r" };
const created: unknown[] = [];
const server = setupServer(
  http.get("*/api/v1/theta-news/audience", () => HttpResponse.json({ data: { pushCount: 1234 }, meta })),
  http.post("*/api/v1/theta-news", async ({ request }) => {
    created.push(await request.json());
    return HttpResponse.json({ data: { id: 1 }, meta }, { status: 201 });
  }),
  http.all("*", () => HttpResponse.json({ error: { code: "notFound", message: "x" }, meta }, { status: 404 })),
);
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  created.length = 0;
  localStorage.clear();
  vi.useRealTimers();
});
afterAll(() => server.close());

function renderComposer() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ThetaNewsComposer />
    </QueryClientProvider>,
  );
}

function typeBody(text: string) {
  const editor = document.querySelector(".theta-rich-text-input") as HTMLElement;
  editor.textContent = text;
  fireEvent.input(editor);
}

describe("composerProblems", () => {
  const ok = { headline: "Nyt", body: "Tekst", hasPictures: false, uploading: false, when: "now" as const, at: "" };
  it("lets a headline and a body through", () => {
    expect(composerProblems(ok)).toBeNull();
  });
  it("wants a headline of at most 80 characters", () => {
    expect(composerProblems({ ...ok, headline: "   " })?.headline).toBe("missing");
    expect(composerProblems({ ...ok, headline: "x".repeat(HEADLINE_MAX) })).toBeNull();
    expect(composerProblems({ ...ok, headline: "x".repeat(HEADLINE_MAX + 1) })?.headline).toBe("tooLong");
  });
  it("takes a picture instead of text, but not nothing", () => {
    expect(composerProblems({ ...ok, body: "" })?.body).toBe("missing");
    expect(composerProblems({ ...ok, body: "", hasPictures: true })).toBeNull();
  });
  it("wants a chosen time in the future", () => {
    const now = Date.parse("2026-12-12T12:00:00");
    expect(composerProblems({ ...ok, when: "later", at: "", now })?.time).toBe("missing");
    expect(composerProblems({ ...ok, when: "later", at: "2026-12-12T11:00", now })?.time).toBe("past");
    expect(composerProblems({ ...ok, when: "later", at: "2026-12-13T09:00", now })).toBeNull();
  });
  it("waits for uploads", () => {
    expect(composerProblems({ ...ok, uploading: true })?.uploading).toBe(true);
  });
});

describe("ThetaNewsComposer (OSO-2326)", () => {
  it("says what is missing beside the fields, and opens no confirm", () => {
    renderComposer();
    fireEvent.click(screen.getByRole("button", { name: "Udgiv" }));
    expect(screen.getByText("Skriv en overskrift.")).toBeInTheDocument();
    expect(screen.getByText("Skriv en tekst, eller vælg et billede.")).toBeInTheDocument();
    // Said with the text field, not only somewhere under it.
    expect(screen.getByRole("textbox", { name: "Tekst" })).toHaveAccessibleDescription(
      "Skriv en tekst, eller vælg et billede.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the headline and text as a draft through a trip to another page", async () => {
    const first = renderComposer();
    fireEvent.change(screen.getByLabelText("Overskrift"), { target: { value: "Halvfærdig" } });
    typeBody("Et udkast");
    first.unmount();
    renderComposer();
    await waitFor(() => expect(screen.getByLabelText("Overskrift")).toHaveValue("Halvfærdig"));
    expect(document.querySelector(".theta-rich-text-input")).toHaveTextContent("Et udkast");
  });

  it("counts the headline's characters and refuses one too long", () => {
    renderComposer();
    const headline = screen.getByLabelText("Overskrift");
    fireEvent.change(headline, { target: { value: "x".repeat(HEADLINE_MAX + 1) } });
    expect(screen.getByText(`${HEADLINE_MAX + 1} af ${HEADLINE_MAX} tegn`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Udgiv" }));
    expect(screen.getByText("Overskriften må højst være 80 tegn.")).toBeInTheDocument();
  });

  it("asks before publishing, naming how many it goes to, then sends it", async () => {
    renderComposer();
    fireEvent.change(screen.getByLabelText("Overskrift"), { target: { value: "Afstemninger i chatten" } });
    typeBody("Nu kan I lave afstemninger i chatten.");
    // No comments on an article, so nothing to close them with.
    expect(screen.queryByRole("checkbox")).toBeNull();
    // The preview shows the card as it will be.
    expect(screen.getAllByText("Afstemninger i chatten").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Udgiv" }));
    const confirm = await screen.findByRole("button", { name: "Udgiv og send til 1.234" });
    // The count arrives after the dialog opens, so it is said where it lands.
    expect(within(screen.getByRole("dialog")).getByRole("status")).toHaveTextContent("1.234");
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(created).toEqual([
        {
          headline: "Afstemninger i chatten",
          bodyMarkdown: "Nu kan I lave afstemninger i chatten.",
          attachments: [],
        },
      ]),
    );
    expect(await screen.findByText("Nyheden er udgivet.")).toBeInTheDocument();
    // Sent: the draft is gone.
    expect(screen.getByLabelText("Overskrift")).toHaveValue("");
  });

  it("does not publish a chosen time that passed while the confirm stood open", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T08:00:00"));
    renderComposer();
    fireEvent.change(screen.getByLabelText("Overskrift"), { target: { value: "Senere" } });
    typeBody("Tekst");
    fireEvent.click(screen.getByRole("radio", { name: "Vælg et tidspunkt" }));
    fireEvent.change(screen.getByLabelText("Tidspunkt"), { target: { value: "2026-12-12T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Udgiv" }));
    const confirm = await screen.findByRole("button", { name: "Udgiv og send til 1.234" });
    act(() => vi.setSystemTime(new Date("2026-12-12T09:01:00")));
    fireEvent.click(confirm);
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent(
      "Vælg et tidspunkt, der ikke er gået.",
    );
    expect(confirm).toBeDisabled();
    expect(created).toEqual([]);
  });

  it("refuses a time that has passed", () => {
    renderComposer();
    fireEvent.change(screen.getByLabelText("Overskrift"), { target: { value: "Senere" } });
    typeBody("Tekst");
    fireEvent.click(screen.getByRole("radio", { name: "Vælg et tidspunkt" }));
    fireEvent.change(screen.getByLabelText("Tidspunkt"), { target: { value: "2020-01-01T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Udgiv" }));
    expect(screen.getByText("Vælg et tidspunkt, der ikke er gået.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
