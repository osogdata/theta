import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const { getReportTargetsMock, reportSenderMock, getPostMock, nav, search } = vi.hoisted(() => ({
  getReportTargetsMock: vi.fn(),
  reportSenderMock: vi.fn(),
  getPostMock: vi.fn(),
  nav: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  search: { value: "samtale=4&person=7&bloker=1" },
}));
vi.mock("@/lib/api/posts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/posts")>()),
  getPost: getPostMock,
}));
vi.mock("@/lib/api/messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/messages")>()),
  getReportTargets: getReportTargetsMock,
  reportSender: reportSenderMock,
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
const reportGroupMock = vi.hoisted(() => vi.fn());
const groupRead = vi.hoisted(() => ({
  value: { data: { name: "Svindelklubben" }, error: null, isPending: false } as {
    data: unknown;
    error: unknown;
    isPending: boolean;
    refetch?: () => void;
  },
}));
vi.mock("@/lib/api/groupReports", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/groupReports")>()),
  reportGroup: reportGroupMock,
}));
const reportUserMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/userReports", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/userReports")>()),
  reportUser: reportUserMock,
}));
vi.mock("@/lib/hooks/useGroupPage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useGroupPage")>()),
  useV1Group: () => groupRead.value,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => nav,
  useSearchParams: () => new URLSearchParams(search.value),
  usePathname: () => "/anmeld",
}));

import { ThetaError } from "@theta/api-client";
import ReportPage from "../page";
import { __resetRouteHistory, recordRoute } from "@/lib/routeHistory";
import { postKey } from "@/lib/hooks/useFeedItem";
import { thetaApi } from "@/lib/api/theta";

const targets = {
  user: { id: 7, name: "Sofie Spam", username: null, avatar: { small: null, medium: null, large: null } },
  groups: [],
  toStaff: true,
  alreadyReported: false,
  can: { report: true },
};

/** Once the targets are in and the button is live. */
async function send() {
  await screen.findByText("Anmeldelsen går til Theta");
  fireEvent.click(screen.getByRole("button", { name: "Send anmeldelse" }));
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ReportPage />
    </QueryClientProvider>,
  );
  return qc;
}

beforeEach(() => {
  getReportTargetsMock.mockResolvedValue(targets);
  reportSenderMock.mockResolvedValue({ blocked: true, declined: false });
  window.history.replaceState({}, "", "/anmeld");
});
afterEach(() => {
  search.value = "samtale=4&person=7&bloker=1";
  groupRead.value = { data: { name: "Svindelklubben" }, error: null, isPending: false };
  getPostMock.mockReset();
  __resetRouteHistory();
  for (const fn of Object.values(nav)) fn.mockClear();
});

/**
 * OSO-1532: reporting with "block" ticked on the phone's page lands in the
 * inbox IN PLACE of the blocked conversation, so Back cannot reopen it.
 */
describe("Anmeld — reporting somebody with block ticked", () => {
  it("treats a declined request as gone too", async () => {
    reportSenderMock.mockResolvedValue({ blocked: false, declined: true });
    renderPage();
    await send();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/beskeder"));
    expect(nav.back).not.toHaveBeenCalled();
  });

  it("steps back onto the conversation and replaces it with the inbox", async () => {
    recordRoute("/beskeder/4");
    recordRoute("/anmeld");
    renderPage();
    await send();
    await waitFor(() => expect(nav.back).toHaveBeenCalled());
    expect(nav.replace).not.toHaveBeenCalled();
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(nav.replace).toHaveBeenCalledWith("/beskeder");
  });

  it("replaces the page with the inbox when the conversation is not behind it", async () => {
    renderPage();
    await send();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/beskeder"));
    expect(nav.back).not.toHaveBeenCalled();
  });
});

/** OSO-1532: the page keeps the menu's gate — `can.flag` on the post itself. */
describe("Anmeld — a post", () => {
  it("offers the form for a post the reader may report", async () => {
    search.value = "opslag=5&gruppe=2";
    getPostMock.mockResolvedValue({ unchanged: false, data: { id: 5, can: { flag: true } } });
    renderPage();
    expect(await screen.findByRole("button", { name: "Send anmeldelse" })).toBeInTheDocument();
  });

  it("reads the post once, and keeps the form when a later read says otherwise", async () => {
    search.value = "opslag=5&gruppe=2";
    getPostMock.mockResolvedValue({ unchanged: false, data: { id: 5, can: { flag: true } } });
    const qc = renderPage();
    expect(await screen.findByRole("button", { name: "Send anmeldelse" })).toBeInTheDocument();
    // No live polling while the form is open.
    await new Promise((r) => setTimeout(r, 1200));
    expect(getPostMock).toHaveBeenCalledTimes(1);
    // Another read of the post says it can no longer be reported: the form stays.
    act(() => qc.setQueryData(postKey(5), { id: 5, can: { flag: false } }));
    expect(screen.getByRole("button", { name: "Send anmeldelse" })).toBeInTheDocument();
  });

  it("offers to try again when the post could not be read, and then the form", async () => {
    search.value = "opslag=5&gruppe=2";
    // A 4xx other than 404 is not retried by the query itself, so it fails at once.
    getPostMock.mockRejectedValueOnce(new ThetaError({ code: "rateLimited", message: "nope", status: 429 }));
    getPostMock.mockResolvedValue({ unchanged: false, data: { id: 5, can: { flag: true } } });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Prøv igen" }));
    expect(await screen.findByRole("button", { name: "Send anmeldelse" })).toBeInTheDocument();
  });

  it("gives Theta's route alone to somebody who may not report it to the group (OSO-1594)", async () => {
    search.value = "opslag=5&gruppe=2";
    getPostMock.mockResolvedValue({ unchanged: false, data: { id: 5, can: { flag: false, reportIllegal: true } } });
    renderPage();
    expect(await screen.findByRole("radio", { name: "Trusler eller vold" })).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /^Bryder gruppens regler/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Send anmeldelse" })).toBeDisabled();
  });

  it("says so, with no form, for one they may not", async () => {
    search.value = "opslag=5&gruppe=2";
    getPostMock.mockResolvedValue({ unchanged: false, data: { id: 5, can: { flag: false } } });
    renderPage();
    expect(await screen.findByText("Det her kan du ikke anmelde.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send anmeldelse" })).toBeNull();
  });
});

/** OSO-1532: an address that names nothing to report says so, with the way back. */
describe("Anmeld — a link that names nothing", () => {
  it("says the link can't be used, and leads back", () => {
    search.value = "opslag=abc";
    renderPage();
    expect(screen.getByRole("alert")).toHaveTextContent("Linket peger ikke på noget, der kan anmeldes.");
    expect(screen.getByRole("link", { name: "Feed" })).toHaveAttribute("href", "/feed");
  });
});

/** OSO-1527: a group named alone is the group itself, reported to Theta's team. */
describe("Anmeld — a group", () => {
  it("files the group's report from /anmeld?gruppe=5", async () => {
    search.value = "gruppe=5";
    reportGroupMock.mockResolvedValue({ id: 1, status: "pending", createdAt: "2026-11-23T10:00:00Z" });
    renderPage();
    fireEvent.click(screen.getByRole("radio", { name: "Andet" }));
    fireEvent.click(screen.getByRole("button", { name: "Send anmeldelse" }));
    expect(await screen.findByText("Tak for din anmeldelse")).toBeInTheDocument();
    expect(reportGroupMock).toHaveBeenCalledWith(5, { reason: "other", text: null });
  });

  it("offers no form for a group the reader cannot open", () => {
    search.value = "gruppe=5";
    groupRead.value = { data: undefined, error: new ThetaError({ code: "notFound", message: "Ikke fundet", status: 404 }), isPending: false };
    renderPage();
    expect(screen.getByRole("alert")).toHaveTextContent("Det her kan du ikke anmelde.");
    expect(screen.queryByRole("button", { name: "Send anmeldelse" })).toBeNull();
  });

  it("offers to try again when the group could not be read", () => {
    search.value = "gruppe=5";
    const refetch = vi.fn();
    groupRead.value = { data: undefined, error: new Error("network"), isPending: false, refetch };
    renderPage();
    expect(screen.queryByText("Det her kan du ikke anmelde.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(refetch).toHaveBeenCalled();
  });
});

/** A person from their profile, to Theta's team. */
describe("Anmeld — a person", () => {
  const person = (edit: boolean) => ({ id: 7, name: "Falsk Frede", can: { edit, message: false, block: true, unblock: false } });

  it("files the person's report from /anmeld?profil=7", async () => {
    search.value = "profil=7";
    vi.spyOn(thetaApi, "user").mockResolvedValue(person(false) as never);
    reportUserMock.mockResolvedValue({ id: 1, status: "pending", createdAt: "2026-12-09T10:00:00Z" });
    renderPage();
    fireEvent.click(await screen.findByRole("radio", { name: "Hadefuld eller chikanerende" }));
    fireEvent.click(screen.getByRole("button", { name: "Send anmeldelse" }));
    expect(await screen.findByText("Tak for din anmeldelse")).toBeInTheDocument();
    expect(reportUserMock).toHaveBeenCalledWith(7, { reason: "hateful", text: null });
  });

  it("offers no form for your own profile", async () => {
    search.value = "profil=7";
    vi.spyOn(thetaApi, "user").mockResolvedValue(person(true) as never);
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Det her kan du ikke anmelde.");
    expect(screen.queryByRole("button", { name: "Send anmeldelse" })).toBeNull();
  });

  it("offers no form for a profile the reader cannot open (the server's 404)", async () => {
    search.value = "profil=7";
    vi.spyOn(thetaApi, "user").mockRejectedValue(new ThetaError({ code: "notFound", message: "Ikke fundet", status: 404 }));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Det her kan du ikke anmelde.");
    expect(screen.queryByRole("button", { name: "Send anmeldelse" })).toBeNull();
  });
});
