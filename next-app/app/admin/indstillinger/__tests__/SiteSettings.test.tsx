import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { AdminFrame } from "@/components/AdminSection";
import { LocaleProvider } from "@/lib/i18n/client";
import SiteSettingsPage from "../page";

let allowed = true;
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  meKey: ["v1", "me"],
  useMe: () => ({ data: { can: { administerSite: allowed } }, isLoading: false }),
}));
vi.mock("@/lib/hooks/useStaffDmReports", () => ({
  useStaffDmReportCount: () => 0, useStaffGroupReportCount: () => 0,
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/indstillinger" }));

const path = "*/api/v1/admin/settings";
const meta = { requestId: "req_test" };
let data = { searchProvider: "legacy" };
const server = setupServer(
  http.get(path, () => HttpResponse.json({ data, meta })),
  http.put(path, async ({ request }) => {
    data = await request.json() as typeof data;
    return HttpResponse.json({ data, meta });
  }),
);
const refuse = () => HttpResponse.json({ error: { code: "forbidden", message: "No" }, meta }, { status: 403 });
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  allowed = true;
  data = { searchProvider: "legacy" };
});
afterAll(() => server.close());

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LocaleProvider locale="en" enabled>
        <AdminFrame><SiteSettingsPage /></AdminFrame>
      </LocaleProvider>
    </QueryClientProvider>,
  );
}

it("hides settings from moderators, including on direct navigation", () => {
  allowed = false;
  mount();
  expect(screen.queryByRole("link", { name: "Site settings" })).toBeNull();
  expect(screen.getByText("No access")).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
});

it("links to settings, retries a failed load and saves only on explicit submit", async () => {
  server.use(http.get(path, refuse, { once: true }), http.put(path, refuse, { once: true }));
  const view = mount();
  expect(screen.getAllByRole("link", { name: "Site settings" })[0]?.getAttribute("href"))
    .toBe("/admin/indstillinger");
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Search provider" });
  expect(select.value).toBe("legacy");
  select.focus();
  expect(document.activeElement).toBe(select);
  fireEvent.change(select, { target: { value: "shadow" } });
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(data.searchProvider).toBe("legacy");
  fireEvent.click(save);
  expect(await screen.findByText("Could not save site settings. Try again.")).toBeTruthy();
  expect(screen.queryByText("Saved")).toBeNull();
  expect(data.searchProvider).toBe("legacy");
  save.focus();
  save.form!.requestSubmit();
  expect(await screen.findByText("Saved")).toBeTruthy();
  view.unmount();
  mount();
  expect((await screen.findByRole<HTMLSelectElement>("combobox")).value).toBe("shadow");
});
