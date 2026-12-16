import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import type { Group } from "@theta/api-client";
import { axeViolations } from "./axe";

// As components/__tests__/SideMenu.test.tsx.
vi.mock("next/navigation", () => ({ usePathname: () => "/feed", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/hooks/useGroupPage", () => ({ useV1Group: () => ({ data: undefined }) }));
vi.mock("@/lib/hooks/useGroupBot", () => ({ useGroupBot: () => ({ isSuccess: false }) }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ data: { id: 1, name: "Ida" }, isLoading: false }) }));
vi.mock("@/lib/hooks/useMembers", () => ({
  useJoinGroup: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useLeaveGroup: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));
const groups = vi.hoisted(() =>
  Array.from({ length: 4 }, (_, i) => ({
    id: i + 1,
    slug: `gruppe-${i + 1}`,
    name: `Gruppe ${i + 1}`,
    coverImageUrl: null,
    memberCount: 3,
    isFavourite: i === 0,
    depth: 1,
    ancestors: [],
    can: { moderate: i === 1, administer: i === 1 },
  })),
);
vi.mock("@/lib/hooks/useMyGroups", () => ({
  useMyGroups: () => ({ data: groups as unknown as Group[], isPending: false, isSuccess: true }),
  useMyInvitations: () => ({ data: [] }),
  useSaveGroupOrder: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/lib/hooks/useFollowGroup", () => ({ useFollowedGroups: () => ({ data: [] }) }));

import { SideMenu } from "@/components/SideMenu";
import { FeedbackProvider } from "@/components/FeedbackButton";

const server = setupServer(
  http.get("*/api/v1/events", () =>
    HttpResponse.json({ data: [{ id: 7, title: "Nose work", startsAt: "2031-10-10T18:20:00Z", coverUrl: null }], page: { hasMore: false, nextCursor: null, limit: 3 }, meta: {} }),
  ),
);
beforeAll(() => {
  server.listen({ onUnhandledRequest: "bypass" });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width"), addEventListener: () => {}, removeEventListener: () => {} }));
});
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
});

describe("axe: the side menu", () => {
  it("finds nothing in the side menu with groups and an event", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <FeedbackProvider>{children}</FeedbackProvider>
      </QueryClientProvider>
    );
    const { container } = render(<SideMenu />, { wrapper });
    await screen.findByText("Nose work");
    expect(await axeViolations(container)).toEqual([]);
  });
});
