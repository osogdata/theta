import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@/lib/i18n/client";
import { axeViolations } from "./axe";

// As app/login/__tests__/LoginPage.test.tsx.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/api/session", () => ({ login: vi.fn(), requestLoginCode: vi.fn(), redeemLoginCode: vi.fn() }));
vi.mock("@/lib/api/connect", () => ({ fetchConnectingApp: vi.fn() }));

import LoginPage from "../../login/page";

describe("axe: /login", () => {
  it("finds nothing in the sign-in form's fields", async () => {
    const { container } = render(
      <LocaleProvider locale="da" enabled>
        <QueryClientProvider client={new QueryClient()}>
          <LoginPage />
        </QueryClientProvider>
      </LocaleProvider>,
    );
    await screen.findByLabelText("E-mail");
    expect(await axeViolations(container)).toEqual([]);
  });
});
