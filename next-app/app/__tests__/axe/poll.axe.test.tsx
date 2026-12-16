import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Poll } from "@theta/api-client";
import { PollDisplay } from "@/components/PollDisplay";
import { axeViolations } from "./axe";

// As components/__tests__/PollDisplay.test.tsx.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }) }));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterAll(() => server.close());

const poll = (overrides: Partial<Poll>): Poll =>
  ({
    id: 7,
    name: "Hvornår mødes vi?",
    type: "regular",
    status: "open",
    closeAt: null,
    results: "always",
    chartType: "bar",
    votersVisible: false,
    min: null,
    max: null,
    voterCount: 4,
    options: [
      { digest: "opt-fre", html: "<p>Fredag</p>", voteCount: 3, voters: [] },
      { digest: "opt-lor", html: "<p>Lørdag</p>", voteCount: 1, voters: [] },
    ],
    myVotes: [],
    can: { vote: true },
    ...overrides,
  }) as Poll;

function renderPoll(p: Poll) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PollDisplay poll={p} postId={42} />
    </QueryClientProvider>,
  );
}

describe("axe: a poll", () => {
  it("finds nothing in an open poll, one answer and several", async () => {
    const one = renderPoll(poll({}));
    await screen.findByText("Fredag");
    expect(await axeViolations(one.container)).toEqual([]);
    one.unmount();
    const many = renderPoll(poll({ type: "multiple", min: 1, max: 2 }));
    expect(await axeViolations(many.container)).toEqual([]);
    many.unmount();
  });

  it("finds nothing in a poll you have answered, with its results", async () => {
    const { container } = renderPoll(poll({ myVotes: ["opt-fre"] }));
    await screen.findByText("Fredag");
    expect(await axeViolations(container)).toEqual([]);
  });
});
