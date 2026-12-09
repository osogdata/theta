// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { TwoStepStepUpHost } from "../TwoStepStepUpHost";
import { finishStepUp, requestStepUp } from "@/lib/twoStep";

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
  it("walks back one view at a time with ‹, and resolves false when closed", async () => {
    renderHost();
    let passed: boolean | undefined;
    act(() => {
      void requestStepUp().then((p) => (passed = p));
    });
    expect(await screen.findByLabelText("Kode fra godkendelsesappen")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tilbage" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Kan du ikke bruge din adgangsnøgle eller app?" }));
    fireEvent.click(screen.getByRole("button", { name: "Brug en reservekode" }));
    expect(screen.getByLabelText("Reservekode")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    expect(screen.getByRole("heading", { name: "Andre måder at komme ind på" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    expect(screen.getByLabelText("Kode fra godkendelsesappen")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    await waitFor(() => expect(passed).toBe(false));
    expect(screen.queryByRole("dialog")).toBeNull();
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
    expect(await screen.findByLabelText("Kode fra godkendelsesappen")).toBeInTheDocument();
  });
});
