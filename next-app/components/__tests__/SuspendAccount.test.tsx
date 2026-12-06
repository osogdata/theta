import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { GroupAdminsSuspend, SuspendAccount } from "../SuspendAccount";
import type { AdminGroupReport } from "@/lib/api/groupReports";

/**
 * "Suspendér konto" (OSO-1596): Theta's staff suspend a person and lift it
 * again, each after a confirm step; nothing for a site admin.
 */

const meta = { requestId: "req_test" };
const avatar = { small: null, medium: null, large: null };
const puts: unknown[] = [];
let fail: false | "problem" | "proxy" = false;

const server = setupServer(
  http.put("/api/v1/admin/users/:id/suspended", async ({ request, params }) => {
    if (fail === "problem") {
      return HttpResponse.json(
        { error: { code: "conflict", message: "En af Thetas administratorer kan ikke suspenderes." }, meta },
        { status: 409 },
      );
    }
    if (fail === "proxy") return new HttpResponse("<html>Bad gateway</html>", { status: 502 });
    const body = (await request.json()) as { suspended: boolean };
    puts.push({ id: Number(params.id), ...body });
    return HttpResponse.json({
      data: {
        id: Number(params.id),
        name: "Gerda Gruppe",
        email: "g@example.test",
        canInvite: true,
        invitedBy: null,
        invitedCount: 0,
        reviewAccount: false,
        dmStrangersRevoked: false,
        verification: { mitIdVerifiedAt: null, theta: null, request: null },
        suspended: body.suspended,
        siteAdmin: false,
      },
      meta,
    });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  puts.length = 0;
  fail = false;
});
afterAll(() => server.close());

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const gerda = { id: 7, name: "Gerda Gruppe" };

describe("SuspendAccount", () => {
  it("suspends only after the confirm step, naming the person", async () => {
    wrap(<SuspendAccount user={gerda} suspended={false} siteAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Suspendér konto for Gerda Gruppe" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Suspendér kontoen for Gerda Gruppe?")).toBeTruthy();
    expect(puts).toEqual([]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Suspendér konto" }));
    await waitFor(() => expect(puts).toEqual([{ id: 7, suspended: true }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows a suspended person as such and lifts it after asking", async () => {
    wrap(<SuspendAccount user={gerda} suspended siteAdmin={false} />);
    expect(screen.getByText("Suspenderet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ophæv suspendering for Gerda Gruppe" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Ophæv suspendering" }));
    await waitFor(() => expect(puts).toEqual([{ id: 7, suspended: false }]));
  });

  it.each([
    ["problem", "En af Thetas administratorer kan ikke suspenderes."],
    ["proxy", "Det lykkedes ikke. Prøv igen."],
  ] as const)("keeps the dialog open and says why when it fails (%s)", async (how, text) => {
    fail = how;
    wrap(<SuspendAccount user={gerda} suspended={false} siteAdmin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Suspendér konto for Gerda Gruppe" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Suspendér konto" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(text);
  });

  it("offers nothing for one of Theta's administrators", () => {
    wrap(<SuspendAccount user={gerda} suspended={false} siteAdmin />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("GroupAdminsSuspend", () => {
  const report = (admins: AdminGroupReport["admins"]) => ({ admins }) as AdminGroupReport;

  it("lists the group's admins, each with their own button", () => {
    wrap(
      <GroupAdminsSuspend
        report={report([
          { user: { id: 7, name: "Gerda Gruppe", avatar, isBot: false }, suspended: false, siteAdmin: false },
          { user: { id: 9, name: "Sten Staff", avatar, isBot: false }, suspended: false, siteAdmin: true },
        ] as unknown as AdminGroupReport["admins"])}
      />,
    );
    expect(screen.getByText("Gruppens administratorer")).toBeTruthy();
    expect(screen.getByText("Sten Staff")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Suspendér konto for Gerda Gruppe",
    ]);
  });

  it("is nothing for a group with no admins left, or a server from before the field", () => {
    const { container } = wrap(<GroupAdminsSuspend report={{} as AdminGroupReport} />);
    expect(container.textContent).toBe("");
  });
});
