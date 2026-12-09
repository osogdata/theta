// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { TwoStepChallenge, firstView, type TwoStepView } from "../TwoStepChallenge";
import type { TwoStep } from "@/lib/api/twoStep";

/** OSO-2225: the second factor, as the two-step screen and the step-up sheet ask for it. */
const meta = { requestId: "req_test" };
const methods: TwoStep["methods"] = { totp: true, passkey: false, recoveryCode: true };
let sent: unknown[] = [];

const server = setupServer(
  http.post("/api/v1/two-step/verify", async ({ request }) => {
    const body = (await request.json()) as { method: string; code: string };
    sent.push(body);
    if (body.code === "123456" || body.code === "abcde-fghij") {
      return HttpResponse.json({ data: { pending: false }, meta });
    }
    const message = "Koden passer ikke. Prøv igen.";
    return HttpResponse.json(
      { error: { code: "validationFailed", message, fields: [{ path: "code", code: "validationFailed", message }] }, meta },
      { status: 422 },
    );
  }),
);
beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  sent = [];
});
afterAll(() => server.close());

function Harness({ onVerified, given = methods }: { onVerified: () => void; given?: TwoStep["methods"] }) {
  const [view, setView] = useState<TwoStepView>(firstView(given));
  return (
    <TwoStepChallenge
      methods={given}
      view={view}
      onView={setView}
      codeHeading="Bekræft, at det er dig"
      heading={(text, id) => (
        <h1 id={id} tabIndex={-1}>
          {text}
        </h1>
      )}
      onVerified={onVerified}
    />
  );
}

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("TwoStepChallenge", () => {
  it("asks for the app's code first, and passes with a right one", async () => {
    const onVerified = vi.fn();
    render(wrap(<Harness onVerified={onVerified} />));
    expect(screen.getByRole("heading", { name: "Bekræft, at det er dig" })).toBeInTheDocument();
    const field = screen.getByLabelText("Kode fra godkendelsesappen");
    expect(field).toHaveAttribute("autocomplete", "one-time-code");
    fireEvent.change(field, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(onVerified).toHaveBeenCalled());
    expect(sent).toEqual([{ method: "totp", code: "123456" }]);
  });

  it("says a wrong code out loud and clears the field", async () => {
    render(wrap(<Harness onVerified={vi.fn()} />));
    fireEvent.change(screen.getByLabelText("Kode fra godkendelsesappen"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Koden passer ikke. Prøv igen.");
    expect(screen.getByLabelText("Kode fra godkendelsesappen")).toHaveValue("");
  });

  it("takes a recovery code instead, and moves the focus to the new heading", async () => {
    const onVerified = vi.fn();
    render(wrap(<Harness onVerified={onVerified} />));
    fireEvent.click(screen.getByRole("button", { name: "Brug en reservekode" }));
    const heading = screen.getByRole("heading", { name: "Brug en reservekode" });
    await waitFor(() => expect(heading).toHaveFocus());
    fireEvent.change(screen.getByLabelText("Reservekode"), { target: { value: "abcde-fghij" } });
    fireEvent.click(screen.getByRole("button", { name: "Fortsæt" }));
    await waitFor(() => expect(onVerified).toHaveBeenCalled());
    expect(sent).toEqual([{ method: "recoveryCode", code: "abcde-fghij" }]);
  });

  it("offers a recovery code and a way to contact us when the app cannot be used", () => {
    render(wrap(<Harness onVerified={vi.fn()} />));
    fireEvent.click(screen.getByRole("button", { name: "Kan du ikke bruge din adgangsnøgle eller app?" }));
    expect(screen.getByRole("heading", { name: "Andre måder at komme ind på" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Brug en reservekode" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Kontakt os" })).toHaveAttribute("href", "mailto:support@theta.dk");
  });

  it("starts at the help when there is nothing to type a code from", () => {
    render(wrap(<Harness onVerified={vi.fn()} given={{ totp: false, passkey: false, recoveryCode: false }} />));
    expect(screen.getByRole("heading", { name: "Andre måder at komme ind på" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Brug en reservekode" })).toBeNull();
  });
});
