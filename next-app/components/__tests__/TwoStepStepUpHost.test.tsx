// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { TwoStepStepUpHost } from "../TwoStepStepUpHost";
import { finishStepUp, keepCodesLeft, requestStepUp } from "@/lib/twoStep";
import { currentNotice, dismissNotice } from "@/lib/notice";
import { Dialog, DialogTitle } from "@/components/ui/Dialog";

/** OSO-2225 (D6): the step-up sheet, opened by the transport or the staff lock. */
const meta = { requestId: "req_test" };
const twoStep = {
  enabled: true,
  pending: false,
  methods: { totp: true, passkey: false, recoveryCode: true, mitid: false },
  factors: [],
  recoveryCodesLeft: 10,
  verifiedAt: null,
  mayEnrol: true,
  live: true,
};
let failing = false;
const server = setupServer(
  http.get("/api/v1/me/two-step", () =>
    failing
      ? HttpResponse.json({ error: { code: "forbidden", message: "x", fields: null, retryAfter: null }, meta }, { status: 403 })
      : HttpResponse.json({ data: twoStep, meta }),
  ),
);
beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  failing = false;
  act(() => finishStepUp(false));
});
afterAll(() => server.close());

function renderHost() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TwoStepStepUpHost />
    </QueryClientProvider>,
  );
}

describe("TwoStepStepUpHost", () => {
  it("comes back from a recovery code to empty boxes, without its refusal", async () => {
    server.use(
      http.post("/api/v1/two-step/verify", () =>
        HttpResponse.json(
          { error: { code: "validation", message: "Koden passer ikke. Prøv igen.", fields: null, retryAfter: null }, meta: { requestId: "r" } },
          { status: 422 },
        ),
      ),
    );
    renderHost();
    act(() => {
      void requestStepUp();
    });
    fireEvent.click(await screen.findByRole("button", { name: "Brug en reservekode" }));
    fireEvent.change(screen.getByLabelText("Reservekode"), { target: { value: "abcde-fghij" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Reservekode"), { target: { value: "abcde-fghij" } });
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    expect(screen.getByLabelText("Kode fra din app")).toHaveValue("");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("walks back one view at a time with ‹, and resolves false when closed", async () => {
    renderHost();
    let passed: boolean | undefined;
    act(() => {
      void requestStepUp().then((p) => (passed = p));
    });
    expect(await screen.findByLabelText("Kode fra din app")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tilbage" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Kan du ikke bruge din godkendelsesapp?" }));
    fireEvent.click(screen.getByRole("button", { name: "Brug en reservekode" }));
    expect(screen.getByLabelText("Reservekode")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    expect(screen.getByRole("heading", { name: "Andre måder at komme ind på" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    expect(screen.getByLabelText("Kode fra din app")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    await waitFor(() => expect(passed).toBe(false));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is drawn over the dialog whose act asked for it, not under it", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // As in the root layout: the dialog that asked inside `main`, the host after it.
    render(
      <QueryClientProvider client={client}>
        <main>
          <Dialog open onClose={() => {}}>
            <DialogTitle>Fjern adgangsnøglen?</DialogTitle>
          </Dialog>
        </main>
        <TwoStepStepUpHost />
      </QueryClientProvider>,
    );
    act(() => {
      void requestStepUp();
    });
    const sheet = (await screen.findByLabelText("Kode fra din app")).closest<HTMLElement>("[role=dialog]")!;
    const asking = screen.getByRole("dialog", { name: "Fjern adgangsnøglen?" });
    // The same layer, so the later one in the document is on top.
    expect(asking.compareDocumentPosition(sheet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // And the root layout puts it there.
    const layout = readFileSync(join(__dirname, "../../app/layout.tsx"), "utf8");
    expect(layout.indexOf("<TwoStepStepUpHost />")).toBeGreaterThan(layout.indexOf("</main>"));
  });

  it("says how many recovery codes are left after one was used, and a way to new ones when none are", () => {
    keepCodesLeft(3);
    renderHost();
    expect(currentNotice()?.text).toBe("3 reservekoder tilbage");
    act(() => dismissNotice());
    document.body.innerHTML = "";
    keepCodesLeft(0);
    renderHost();
    expect(currentNotice()).toMatchObject({
      text: "Du har ingen reservekoder tilbage. Lav nye, så du ikke låser dig selv ude.",
      link: { href: "/indstillinger/konto/totrinsbekraeftelse", label: "Lav nye reservekoder" },
    });
    act(() => dismissNotice());
  });

  it("offers Prøv igen when the methods could not be read", async () => {
    failing = true;
    renderHost();
    act(() => {
      void requestStepUp();
    });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(await screen.findByLabelText("Kode fra din app")).toBeInTheDocument();
  });
});
