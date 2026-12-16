import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PHONE } from "@/lib/hooks/useIsDesktop";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn(), back: vi.fn() }) }));

import { GroupReportForm, groupReportHref, useGroupReport } from "../GroupReport";

/**
 * ANMELD GRUPPE (OSO-1527): a fixed reason and an optional text, to Theta's
 * own team; the receipt once it went, and "already reported" for the 409.
 */

const meta = { requestId: "req_test" };
let sent: unknown = null;
let conflict = false;
let capped = false;
const server = setupServer(
  http.post("/api/v1/groups/:ref/reports", async ({ request, params }) => {
    if (conflict) {
      return HttpResponse.json({ error: { code: "conflict", message: "Allerede anmeldt", status: 409 }, meta }, { status: 409 });
    }
    if (capped) {
      return HttpResponse.json(
        { error: { code: "rateLimited", message: "Du kan højst sende 10 anmeldelser i døgnet. Prøv igen senere.", status: 429 }, meta },
        { status: 429 },
      );
    }
    sent = { ref: params.ref, body: await request.json() };
    return HttpResponse.json({ data: { id: 9, status: "pending", createdAt: "2026-11-23T10:00:00Z" }, meta }, { status: 201 });
  }),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  server.resetHandlers();
  sent = null;
  conflict = false;
  capped = false;
  push.mockClear();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

describe("GroupReportForm", () => {
  it("says where the report goes, and sends nothing before a reason is chosen", () => {
    render(<GroupReportForm groupId={5} onDone={() => {}} />);
    expect(screen.getByText("Din anmeldelse går til Thetas eget team. Gruppens administratorer får det ikke at vide.")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Hvorfor anmelder du gruppen?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send anmeldelse" })).toBeDisabled();
  });

  it("sends the reason and the text, then shows the receipt", async () => {
    const onDone = vi.fn();
    render(<GroupReportForm groupId={5} onDone={onDone} />);
    fireEvent.click(screen.getByRole("radio", { name: "Udgiver sig for at være en anden" }));
    fireEvent.change(screen.getByLabelText("Fortæl gerne mere (valgfrit)"), { target: { value: "  Det er ikke dem  " } });
    fireEvent.click(screen.getByRole("button", { name: "Send anmeldelse" }));

    expect(await screen.findByText("Tak for din anmeldelse")).toBeInTheDocument();
    expect(sent).toEqual({ ref: "5", body: { reason: "impersonation", text: "Det er ikke dem" } });
    expect(screen.getByRole("status")).toHaveTextContent("Du får besked i klokken");
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    expect(onDone).toHaveBeenCalled();
  });

  it("says the group is already reported when one is still open", async () => {
    conflict = true;
    render(<GroupReportForm groupId={5} onDone={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Spam eller svindel" }));
    fireEvent.click(screen.getByRole("button", { name: "Send anmeldelse" }));
    expect(await screen.findByText("Du har allerede anmeldt gruppen. Thetas team kigger på det.")).toBeInTheDocument();
  });

  it("shows the server's words at the daily cap (OSO-2216)", async () => {
    capped = true;
    render(<GroupReportForm groupId={5} onDone={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Spam eller svindel" }));
    fireEvent.click(screen.getByRole("button", { name: "Send anmeldelse" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Du kan højst sende 10 anmeldelser i døgnet. Prøv igen senere.",
    );
  });
});

function Opener() {
  const report = useGroupReport(5);
  return (
    <>
      <button type="button" onClick={report.start}>Anmeld</button>
      {report.dialog}
    </>
  );
}

describe("useGroupReport", () => {
  it("opens a dialog on a computer", async () => {
    render(<Opener />);
    fireEvent.click(screen.getByRole("button", { name: "Anmeld" }));
    expect(await screen.findByRole("dialog", { name: "Anmeld gruppe" })).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it("goes to the Anmeld page on a phone", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: query === PHONE, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    render(<Opener />);
    fireEvent.click(screen.getByRole("button", { name: "Anmeld" }));
    expect(push).toHaveBeenCalledWith(groupReportHref(5));
    expect(groupReportHref(5)).toBe("/anmeld?gruppe=5");
  });
});
