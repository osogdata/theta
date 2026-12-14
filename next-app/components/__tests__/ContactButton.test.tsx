import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { ContactButton, type ContactState } from "../ContactButton";
import { closeVerificationSheet, setVerificationRule, verificationSheetView } from "@/lib/verificationSheet";

/**
 * The profile's contact button (OSO-2340, spec D12): the four states and the
 * request each press sends. The hooks and the client are real; only the
 * network is stubbed.
 */

const meta = { requestId: "req_test" };
const calls: string[] = [];
let tooMany = false;

const server = setupServer(
  http.post("*/api/v1/me/contact-requests", async ({ request }) => {
    calls.push(`send ${JSON.stringify(await request.json())}`);
    if (tooMany) {
      return HttpResponse.json(
        { error: { code: "validationFailed", message: "Du har mange ubesvarede anmodninger.", fields: null, retryAfter: null }, meta },
        { status: 422 },
      );
    }
    return HttpResponse.json({ data: { state: "outgoing", requestId: 5 }, meta });
  }),
  http.post("*/api/v1/me/contact-requests/:id/accept", ({ params }) => {
    calls.push(`accept ${params.id}`);
    return HttpResponse.json({ data: { state: "contact", requestId: null }, meta });
  }),
  http.post("*/api/v1/me/contact-requests/:id/decline", ({ params }) => {
    calls.push(`decline ${params.id}`);
    return new HttpResponse(null, { status: 204 });
  }),
  http.delete("*/api/v1/me/contact-requests/:id", ({ params }) => {
    calls.push(`withdraw ${params.id}`);
    return new HttpResponse(null, { status: 204 });
  }),
  http.delete("*/api/v1/me/contacts/:userId", ({ params }) => {
    calls.push(`remove ${params.userId}`);
    return new HttpResponse(null, { status: 204 });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  onlineManager.setOnline(true);
  calls.length = 0;
  tooMany = false;
  setVerificationRule(null);
  closeVerificationSheet();
});
afterAll(() => server.close());

function renderButton(state: ContactState, requestId: number | null = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ContactButton userId={9} name="Bo Berg" state={state} requestId={requestId} />
    </QueryClientProvider>,
  );
}

const VERIFIED = { isVerified: true, method: "mitid" as const, requiredFrom: null, enforced: false };

describe("ContactButton", () => {
  it("Tilføj som kontakt sends a request", async () => {
    setVerificationRule(VERIFIED);
    renderButton("none");
    fireEvent.click(screen.getByRole("button", { name: "Tilføj som kontakt" }));
    await waitFor(() => expect(calls).toEqual(['send {"userId":9}']));
  });

  it("opens the verification sheet instead for somebody not verified, before any date", () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: null, enforced: false });
    renderButton("none");
    fireEvent.click(screen.getByRole("button", { name: "Tilføj som kontakt" }));
    expect(verificationSheetView()).toBe("write");
    expect(calls).toEqual([]);
  });

  it("says the server's sentence past the outstanding cap", async () => {
    setVerificationRule(VERIFIED);
    tooMany = true;
    renderButton("none");
    fireEvent.click(screen.getByRole("button", { name: "Tilføj som kontakt" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Du har mange ubesvarede anmodninger.");
  });

  it("Anmodning sendt has Træk tilbage in its menu", async () => {
    renderButton("outgoing", 5);
    fireEvent.click(screen.getByRole("button", { name: "Anmodning sendt" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Træk tilbage" }));
    await waitFor(() => expect(calls).toEqual(["withdraw 5"]));
  });

  it("an incoming request is answered with Accepter anmodning or Afvis", async () => {
    setVerificationRule(VERIFIED);
    renderButton("incoming", 6);
    fireEvent.click(screen.getByRole("button", { name: "Accepter anmodning" }));
    await waitFor(() => expect(calls).toEqual(["accept 6"]));
    fireEvent.click(screen.getByRole("button", { name: "Afvis" }));
    await waitFor(() => expect(calls).toEqual(["accept 6", "decline 6"]));
  });

  it("Kontakt has Fjern som kontakt in its menu, asking first", async () => {
    renderButton("contact");
    fireEvent.click(screen.getByRole("button", { name: "Kontakt, I er kontakter" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Fjern som kontakt" }));
    expect(await screen.findByText("Vil du fjerne Bo Berg som kontakt?")).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Fjern" }));
    await waitFor(() => expect(calls).toEqual(["remove 9"]));
  });

  it("gives focus to the new state's control once the press is answered", async () => {
    setVerificationRule(VERIFIED);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The profile as its read again answers it (`["v1", "user", id]`): now "outgoing".
    qc.setQueryData(["v1", "user", 9], { contactState: "outgoing" });
    const view = (state: ContactState, requestId: number | null) => (
      <QueryClientProvider client={qc}>
        <ContactButton userId={9} name="Bo Berg" state={state} requestId={requestId} />
      </QueryClientProvider>
    );
    const { rerender } = render(view("none", null));
    const add = screen.getByRole("button", { name: "Tilføj som kontakt" });
    add.focus();
    fireEvent.click(add);
    await waitFor(() => expect(calls).toHaveLength(1));
    await waitFor(() => expect(add.getAttribute("aria-disabled")).toBeNull());
    // The profile page draws the new state: the button that had focus is gone.
    rerender(view("outgoing", 5));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Anmodning sendt" }));
  });

  it("lets a verified-later reader accept while not read-only (only sending needs verification)", async () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: null, enforced: false });
    renderButton("incoming", 6);
    fireEvent.click(screen.getByRole("button", { name: "Accepter anmodning" }));
    await waitFor(() => expect(calls).toEqual(["accept 6"]));
    expect(verificationSheetView()).toBeNull();
  });

  it("a refused press gives up its claim on focus", async () => {
    setVerificationRule(VERIFIED);
    tooMany = true;
    const { rerender } = renderButton("none");
    fireEvent.click(screen.getByRole("button", { name: "Tilføj som kontakt" }));
    await screen.findByRole("alert");
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    // Later, and unrelated: the profile changes under a reader who is elsewhere.
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ContactButton userId={9} name="Bo Berg" state="incoming" requestId={7} />
      </QueryClientProvider>,
    );
    expect(document.activeElement).toBe(document.body);
  });
  it("sends one request for a double click (S1)", async () => {
    setVerificationRule(VERIFIED);
    renderButton("none");
    const add = screen.getByRole("button", { name: "Tilføj som kontakt" });
    // In one act: nothing is drawn between the two, as with a real double click.
    act(() => {
      add.click();
      add.click();
    });
    await waitFor(() => expect(calls).toEqual(['send {"userId":9}']));
    await waitFor(() => expect(add.getAttribute("aria-disabled")).toBeNull());
    expect(calls).toHaveLength(1);
  });

  it("offline, Tilføj fails at once and says so, rather than waiting to go off later (B2)", async () => {
    setVerificationRule(VERIFIED);
    server.use(http.post("*/api/v1/me/contact-requests", () => HttpResponse.error()));
    onlineManager.setOnline(false);
    renderButton("none");
    fireEvent.click(screen.getByRole("button", { name: "Tilføj som kontakt" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Det lykkedes ikke. Prøv igen.");
    expect(screen.getByRole("button", { name: "Tilføj som kontakt" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("says what accepting, declining and removing did (N5)", async () => {
    setVerificationRule(VERIFIED);
    renderButton("incoming", 6);
    fireEvent.click(screen.getByRole("button", { name: "Accepter anmodning" }));
    expect(await screen.findByText("Bo Berg er nu din kontakt.")).toBeTruthy();
    cleanup();
    renderButton("incoming", 6);
    fireEvent.click(screen.getByRole("button", { name: "Afvis" }));
    expect(await screen.findByText("Anmodningen er afvist.")).toBeTruthy();
    cleanup();
    renderButton("contact");
    fireEvent.click(screen.getByRole("button", { name: "Kontakt, I er kontakter" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Fjern som kontakt" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fjern" }));
    expect(await screen.findByText("Bo Berg er ikke længere din kontakt.")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Bo Berg er ikke længere din kontakt.");
  });

  it("after Fjern, focus goes to Tilføj som kontakt once the dialog is gone", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["v1", "user", 9], { contactState: "none" });
    const view = (state: ContactState) => (
      <QueryClientProvider client={qc}>
        <ContactButton userId={9} name="Bo Berg" state={state} requestId={null} />
      </QueryClientProvider>
    );
    const { rerender } = render(view("contact"));
    const trigger = screen.getByRole("button", { name: "Kontakt, I er kontakter" });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Fjern som kontakt" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fjern" }));
    await waitFor(() => expect(calls).toEqual(["remove 9"]));
    // The profile draws its new state while the dialog is still closing.
    rerender(view("none"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Tilføj som kontakt" })));
  });
});
