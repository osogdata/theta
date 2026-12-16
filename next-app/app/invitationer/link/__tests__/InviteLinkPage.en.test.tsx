import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { LocaleProvider } from "@/lib/i18n/client";

/** The open invitation link in English: the invitation and a guest's two ways in. */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ token: "t0ken" }),
  usePathname: () => "/invitationer/link/t0ken",
}));

import InviteLinkClient from "../[token]/InviteLinkClient";

const server = setupServer(
  http.get("*/api/v1/me", () => HttpResponse.json({ data: null, meta: { requestId: "r" } })),
  http.get("*/api/v1/invite-links/token/t0ken", () =>
    HttpResponse.json({
      data: {
        groupName: "Grøn Gade",
        groupSlug: "42",
        groupId: 42,
        groupPrivacyLevel: "private_group",
        groupCoverImageUrl: null,
        groupDescriptionHtml: null,
        inviter: { name: "Bodil Berg", avatar: { small: "/a/s.png", medium: "/a/m.png", large: "/a/l.png" } },
        alsoJoins: [],
        parentRequired: null,
      },
      meta: { requestId: "r" },
    }),
  ),
);
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <LocaleProvider locale="en" enabled>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </LocaleProvider>
  );
}

describe("the open invitation link in English", () => {
  it("invites, names the inviter and offers the two ways in, in English, with the group name as written", async () => {
    await act(async () => {
      render(<InviteLinkClient />, { wrapper });
    });

    expect(await screen.findByRole("heading", { name: /^You've been invited to\s*Grøn Gade$/ })).toBeInTheDocument();
    expect(screen.getByText("Invited by").closest("p")).toHaveTextContent(/^Invited by\s*Bodil Berg$/);
    expect(screen.getByRole("link", { name: "Sign in to Theta" })).toHaveAttribute(
      "href",
      "/login/log-ind?redirect=%2Finvitationer%2Flink%2Ft0ken",
    );
    expect(screen.getByRole("link", { name: "New to Theta? Create an account" })).toHaveAttribute(
      "href",
      "/login/opret-konto?link=t0ken",
    );
  });
});
