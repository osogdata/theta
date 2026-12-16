import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }) }));

import { UserReportForm, userReportHref } from "../UserReport";

/**
 * ANMELD PROFIL: a group report's form about a person, to Theta's own team;
 * the receipt once it went, and "already reported" for the 409.
 */

const meta = { requestId: "req_test" };
let sent: unknown = null;
let conflict = false;
let capped = false;
const server = setupServer(
  http.post("/api/v1/users/:id/reports", async ({ request, params }) => {
    if (capped) {
      return HttpResponse.json(
        { error: { code: "rateLimited", message: "Du kan højst sende 20 anmeldelser i døgnet. Prøv igen senere.", status: 429 }, meta },
        { status: 429 },
      );
    }
    if (conflict) {
      return HttpResponse.json({ error: { code: "conflict", message: "Allerede anmeldt", status: 409 }, meta }, { status: 409 });
    }
    sent = { id: params.id, body: await request.json() };
    return HttpResponse.json({ data: { id: 9, status: "pending", createdAt: "2026-12-09T10:00:00Z" }, meta }, { status: 201 });
  }),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  server.resetHandlers();
  sent = null;
  conflict = false;
  capped = false;
});
afterAll(() => server.close());

describe("UserReportForm", () => {
  it("is the Anmeld page's address on a phone", () => {
    expect(userReportHref(7)).toBe("/anmeld?profil=7");
  });

  it("offers the four reasons, and sends nothing before one is chosen", () => {
    render(<UserReportForm userId={7} onDone={() => {}} />);
    expect(screen.getByRole("group", { name: "Hvorfor anmelder du profilen?" })).toBeInTheDocument();
    expect(screen.getAllByRole("radio").map((r) => r.closest("label")?.textContent)).toEqual([
      "Spam eller svindel",
      "Hadefuld eller chikanerende",
      "Falsk profil, eller udgiver sig for at være en anden",
      "Andet",
    ]);
    expect(screen.getByRole("button", { name: "Send anmeldelse" })).toBeDisabled();
  });

  it("sends the reason and the text, then shows the receipt", async () => {
    const onDone = vi.fn();
    render(<UserReportForm userId={7} onDone={onDone} />);
    fireEvent.click(screen.getByRole("radio", { name: "Falsk profil, eller udgiver sig for at være en anden" }));
    fireEvent.change(screen.getByLabelText("Fortæl gerne mere (valgfrit)"), { target: { value: "  Bruger en andens navn  " } });
    fireEvent.click(screen.getByRole("button", { name: "Send anmeldelse" }));

    expect(await screen.findByText("Tak for din anmeldelse")).toBeInTheDocument();
    expect(sent).toEqual({ id: "7", body: { reason: "impersonation", text: "Bruger en andens navn" } });
    expect(screen.getByRole("status")).toHaveTextContent("Thetas team kigger på den.");
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    expect(onDone).toHaveBeenCalled();
  });

  it("says the server's words at the daily cap, not Prøv igen", async () => {
    capped = true;
    render(<UserReportForm userId={7} onDone={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Spam eller svindel" }));
    fireEvent.click(screen.getByRole("button", { name: "Send anmeldelse" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Du kan højst sende 20 anmeldelser i døgnet. Prøv igen senere.");
  });

  it("says the person is already reported when one is still open", async () => {
    conflict = true;
    render(<UserReportForm userId={7} onDone={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Spam eller svindel" }));
    fireEvent.click(screen.getByRole("button", { name: "Send anmeldelse" }));
    expect(await screen.findByText("Du har allerede anmeldt profilen. Thetas team kigger på det.")).toBeInTheDocument();
  });
});
