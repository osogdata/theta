import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { axeViolations } from "./axe";

// As app/login/opret-konto/__tests__/SignupPage.test.tsx.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams("invite=tok"),
  usePathname: () => "/login/opret-konto",
}));
vi.mock("@/lib/hooks/useConversations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useConversations")>()),
  useMe: () => ({ data: null, isPending: false, isLoading: false, isError: false }),
}));
vi.mock("@/lib/hooks/useLogout", () => ({ useLogout: () => vi.fn() }));

import SignupPage from "../../login/opret-konto/page";

const meta = { requestId: "req_test" };
const server = setupServer(
  http.get("/api/v1/invites/token/tok", () =>
    HttpResponse.json({
      data: { groupName: "Albumklubben", groupSlug: "albumklubben", groupDescriptionHtml: null, email: "ada@example.dk", isExistingUser: false, createdAt: "2026-11-01T10:00:00Z", declinedAt: null, alreadyMember: false },
      meta,
    }),
  ),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterAll(() => server.close());

describe("axe: sign-up", () => {
  it("finds nothing in the sign-up form, and nothing once a field is refused", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { container } = render(<SignupPage />, { wrapper });
    await screen.findByLabelText("Fornavn(e)");
    expect(await axeViolations(container)).toEqual([]);

    // A refused field: the error under it, tied to it.
    fireEvent.change(screen.getByLabelText("Fornavn(e)"), { target: { value: "Ada" } });
    fireEvent.change(screen.getByLabelText("Efternavn(e)"), { target: { value: "Lovelace" } });
    const password = screen.getByLabelText("Adgangskode (mindst 10 tegn)");
    fireEvent.change(password, { target: { value: "kort" } });
    fireEvent.submit(password.closest("form")!);
    await screen.findByRole("alert");
    expect(await axeViolations(container)).toEqual([]);
  });
});
