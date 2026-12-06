import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { AdminGroupReport } from "@/lib/api/groupReports";
import { GroupCloseControls } from "../GroupCloseControls";

/** "Luk gruppen" / "Genåbn gruppen" on a group report in the staff queue (OSO-1722). */

const meta = { requestId: "req_test" };
const avatar = { small: null, medium: null, large: null };
const calls: { url: string; body: unknown }[] = [];
let failNext: number | null = null;

function report(over: Partial<AdminGroupReport> = {}): AdminGroupReport {
  return {
    id: 21,
    group: { id: 5, slug: "5", name: "Svindelklubben" },
    reason: "spam",
    text: null,
    status: "pending",
    createdAt: "2026-11-02T10:00:00Z",
    reportedBy: { id: 8, name: "Olga Offer", username: null, avatar },
    handledBy: null,
    handledAt: null,
    note: null,
    groupClosedAt: null,
    can: { resolve: true, closeGroup: true, reopenGroup: false },
    ...over,
  } as AdminGroupReport;
}

const server = setupServer(
  http.post("/api/v1/admin/group-reports/:id/:action", async ({ request, params }) => {
    const body = request.headers.get("content-type")?.includes("json") ? await request.json() : null;
    calls.push({ url: `${params.id}/${params.action}`, body });
    if (failNext) {
      const status = failNext;
      failNext = null;
      return HttpResponse.json({ error: { code: "x", message: "x" }, meta }, { status });
    }
    return HttpResponse.json({ data: report(), meta });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  calls.length = 0;
});
afterAll(() => server.close());

function renderControls(r: AdminGroupReport) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<GroupCloseControls report={r} />, { wrapper });
}

describe("GroupCloseControls", () => {
  it("closes the group only once a note is written, and sends the note", async () => {
    renderControls(report());
    fireEvent.click(screen.getByRole("button", { name: "Luk gruppen Svindelklubben" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Luk gruppen" });
    expect(confirm).toBeDisabled();

    fireEvent.change(within(dialog).getByRole("textbox", { name: "Note til gruppens administratorer" }), {
      target: { value: "  Gruppen bruges til svindel.  " },
    });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    await waitFor(() => expect(calls).toEqual([{ url: "21/close-group", body: { note: "Gruppen bruges til svindel." } }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the dialog and the note when closing fails", async () => {
    failNext = 500;
    renderControls(report());
    fireEvent.click(screen.getByRole("button", { name: "Luk gruppen Svindelklubben" }));
    const dialog = await screen.findByRole("dialog");
    const note = within(dialog).getByRole("textbox", { name: "Note til gruppens administratorer" });
    fireEvent.change(note, { target: { value: "Svindel" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Luk gruppen" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Gruppen blev ikke lukket. Prøv igen.");
    expect(note).toHaveValue("Svindel");
  });

  it("lets go of the dialog when somebody else got there first (409)", async () => {
    failNext = 409;
    renderControls(report());
    fireEvent.click(screen.getByRole("button", { name: "Luk gruppen Svindelklubben" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Note til gruppens administratorer" }), {
      target: { value: "Svindel" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Luk gruppen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows a closed group as closed, with Genåbn gruppen and a confirm step", async () => {
    renderControls(report({ groupClosedAt: "2026-11-03T10:00:00Z", can: { resolve: false, closeGroup: false, reopenGroup: true } }));
    expect(screen.getByText(/Gruppen blev lukket/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Luk gruppen/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Genåbn gruppen Svindelklubben" }));
    const dialog = await screen.findByRole("dialog");
    expect(calls).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Genåbn gruppen" }));
    await waitFor(() => expect(calls).toEqual([{ url: "21/reopen-group", body: null }]));
  });

  it("offers nothing on a sub-group closed with its parent, and says why", () => {
    renderControls(report({ groupClosedAt: "2026-11-03T10:00:00Z", can: { resolve: false, closeGroup: false, reopenGroup: false } }));
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/Genåbn overgruppen/)).toBeInTheDocument();
  });

  it("offers nothing for a group that is gone", () => {
    const { container } = renderControls(report({ group: null, can: { resolve: true, closeGroup: false, reopenGroup: false } }));
    expect(container).toBeEmptyDOMElement();
  });
});
