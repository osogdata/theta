import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@/lib/i18n/client";
import { DeleteAccountDialog } from "../DeleteAccountDialog";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/lib/api/session", () => ({
  fetchAccountDeletionPreview: () =>
    Promise.resolve({
      posts: 12,
      messages: 1,
      documents: 2,
      events: 1,
      soleAdminGroups: [],
      lastSiteAdmin: false,
    }),
  deleteAccount: vi.fn(),
  requestAccountCode: vi.fn(),
}));

describe("DeleteAccountDialog in English", () => {
  it("warns with English counts and plurals", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <LocaleProvider locale="en" enabled>
        <QueryClientProvider client={client}>
          <DeleteAccountDialog hasPassword email="a@example.com" onClose={() => {}} />
        </QueryClientProvider>
      </LocaleProvider>,
    );
    expect(
      await screen.findByText(/Your 12 posts and comments and 1 message will be replaced by "deleted"/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Your 2 documents and 1 event will be deleted completely/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Delete your account" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete my account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter your password.");
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });
});
