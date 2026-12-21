import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@/lib/i18n/client";

/** /login in English: the form and the pitch beside it. */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
const titles: (string | undefined)[] = [];
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: (t?: string) => titles.push(t) }));

import LoginPage from "../page";

describe("/login in English", () => {
  it("renders the form and the pitch in English", () => {
    render(
      <LocaleProvider locale="en" enabled>
        <QueryClientProvider client={new QueryClient()}>
          <LoginPage />
        </QueryClientProvider>
      </LocaleProvider>,
    );

    expect(screen.getByRole("heading", { name: "Sign in to Theta" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "I've forgotten my password" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "New to Theta? Create an account" }).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Let's reclaim our digital democracy").length).toBeGreaterThan(0);
    expect(titles).toContain("Sign in");
  });
});
