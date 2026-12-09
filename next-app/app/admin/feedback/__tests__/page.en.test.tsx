import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { LocaleProvider } from "@/lib/i18n/client";
import AdminFeedbackPage from "../page";

/** The feedback inbox in English: tabs, badges, the sync sentence and a date. */

vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: { can: { administerSite: true } }, isLoading: false }),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

const meta = { requestId: "req_test" };
const item = {
  id: 1,
  submittedBy: { id: 2, name: "Bruger Brugersen", avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" } },
  submittedByEmail: "bruger@example.com",
  message: "Knappen virker ikke",
  voiceUrl: null,
  imageUrls: [],
  transcript: null,
  transcribedAt: null,
  clientInfo: null,
  createdAt: "2026-08-01T10:00:00Z",
  status: "open",
  linearIssueIdentifier: null,
  linearIssueUrl: null,
  repliedBy: null,
  replySubject: null,
  replyBody: null,
  repliedAt: null,
  replies: [],
  fixedAt: null,
  awaitingFixReply: false,
  fixReplyDraft: null,
  can: { setStatus: true, createLinearIssue: true, transcribe: true, reply: true, linkLinearIssue: true },
};

const server = setupServer(
  http.get("/api/v1/admin/feedbacks", () =>
    HttpResponse.json({ data: [item], page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 }, meta }),
  ),
  http.get("/api/v1/admin/feedbacks/counts", () =>
    HttpResponse.json({ data: { all: 1, open: 1, solved: 0, ignored: 0, awaitingFixReply: 0 }, meta }),
  ),
  http.post("/api/v1/admin/feedbacks/sync-linear", () =>
    HttpResponse.json({
      data: [],
      page: { nextCursor: null, prevCursor: null, hasMore: false, limit: 20 },
      meta: { ...meta, sideEffects: { linearIssuesChecked: 1, linearIssuesSkipped: 0 } },
    }),
  ),
);
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("AdminFeedbackPage in English", () => {
  it("speaks English around the member's message, which stays as written", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Wrapper({ children }: { children: ReactNode }) {
      return (
        <LocaleProvider locale="en" enabled>
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        </LocaleProvider>
      );
    }
    render(<AdminFeedbackPage />, { wrapper: Wrapper });

    expect(await screen.findByText("Knappen virker ikke")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /^All 1$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark Bruger Brugersen's feedback as solved" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reply by email" })).toBeInTheDocument();
    expect(screen.getByText("Open", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText(/1 August 2026/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sync with Linear" }));
    expect(await screen.findByText("Checked 1 item in Linear — no changes.")).toBeInTheDocument();
  });
});
