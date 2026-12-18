import { Suspense } from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaError } from "@theta/api-client";
import EventDetailClient from "../[id]/EventDetailClient";
import type { GroupJoinState } from "@/components/useGroupJoin";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/begivenheder/8",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ data: null }) }));
let signedIn: boolean | undefined = true;
vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => signedIn }));

const notFound = new ThetaError({ code: "notFound", message: "Blev ikke fundet.", status: 404 });
let hosts: { data?: { id: number; slug: string; name: string }[]; isLoading: boolean; error?: unknown };
vi.mock("@/lib/hooks/useEvents", () => ({
  useV1Event: () => ({ data: undefined, isLoading: false, error: notFound }),
  useV1EventHostGroups: () => hosts,
  useV1EventRsvps: () => ({ data: undefined, error: null, hasNextPage: false }),
  useDeleteEvent: () => ({ mutate: vi.fn(), isPending: false }),
}));

const start = vi.fn();
let join: { state: GroupJoinState; joinLabel: string };
vi.mock("@/components/useGroupJoin", () => ({
  useGroupJoin: () => ({
    group: { name: "Theas fester", privacyLevel: "private_group", memberCount: 14, coverImageUrl: null },
    state: join.state,
    joinLabel: join.joinLabel,
    pending: false,
    start,
    failure: null,
    form: null,
  }),
}));

async function renderPage() {
  const qc = new QueryClient();
  await act(async () => {
    render(
      <QueryClientProvider client={qc}>
        <Suspense fallback={null}>
          <EventDetailClient params={Promise.resolve({ id: "8" })} />
        </Suspense>
      </QueryClientProvider>,
    );
  });
}

describe("a private event's link, opened by someone who may not see it", () => {
  beforeEach(() => {
    start.mockClear();
    signedIn = true;
    hosts = { data: [{ id: 3, slug: "3", name: "Theas fester" }], isLoading: false };
    join = { state: "join", joinLabel: "Anmod om medlemskab" };
  });

  it("one group: blurs the page and asks to join that group — nothing about the event", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { name: "Kun for medlemmer af Theas fester" })).toBeDefined();
    expect(screen.getByText(/For at se begivenheden skal du tilmelde dig gruppen/)).toBeDefined();
    expect(screen.getByRole("link", { name: "Theas fester" }).getAttribute("href")).toBe("/grupper/3");
    expect(screen.queryByText(/blev ikke fundet/)).toBeNull();
    // The stand-in behind it is the page's shape, hidden from assistive tech.
    expect(document.querySelector(".blur-sm")?.getAttribute("aria-hidden")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Anmod om medlemskab" }));
    expect(start).toHaveBeenCalledOnce();
  });

  it("several groups: any one of them will do, each with its own button", async () => {
    hosts = {
      data: [
        { id: 3, slug: "3", name: "Theas fester" },
        { id: 4, slug: "4", name: "Albumklubben" },
      ],
      isLoading: false,
    };
    await renderPage();
    expect(screen.getByRole("heading", { name: "Kun for medlemmer" })).toBeDefined();
    expect(screen.getByText(/mindst én af følgende grupper/)).toBeDefined();
    expect(screen.getByRole("link", { name: "Theas fester" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Albumklubben" })).toBeDefined();
    expect(screen.getAllByRole("button", { name: "Anmod om medlemskab" })).toHaveLength(2);
  });

  it("says the request is sent once it is", async () => {
    join = { state: "requested", joinLabel: "" };
    await renderPage();
    expect(screen.getByText("Anmodning sendt")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Anmod om medlemskab" })).toBeNull();
  });

  it("signed out: the login card, titled Log ind — not Velkommen tilbage", async () => {
    signedIn = false;
    await renderPage();
    expect(screen.getByRole("heading", { name: "Log ind" })).toBeDefined();
    expect(screen.queryByText("Velkommen tilbage")).toBeNull();
    expect(screen.getByLabelText("E-mail")).toBeDefined();
    // The address and the password in sight; the code by mail is under "Jeg har glemt min adgangskode" (2026-12-18).
    expect(screen.getByLabelText("Adgangskode")).toBeDefined();
    expect(screen.getByRole("button", { name: "Jeg har glemt min adgangskode" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Anmod om medlemskab" })).toBeNull();
  });

  it("still says the event does not exist when no group can be named", async () => {
    hosts = { data: undefined, isLoading: false, error: notFound };
    await renderPage();
    expect(screen.queryByRole("heading", { name: /Kun for medlemmer/ })).toBeNull();
    expect(document.body.textContent).toMatch(/blev ikke fundet/);
  });
});

describe("Bliv medlem for at tilmelde dig, on an event the reader can see", () => {
  it("lists every group behind the event, each with its own button — not just the first", async () => {
    join = { state: "join", joinLabel: "Bliv medlem" };
    const { JoinGroupsDialog } = await import("@/components/EventMembersOnly");
    const groups = [
      { id: 3, slug: "3", name: "Theas fester" },
      { id: 4, slug: "4", name: "Albumklubben" },
    ];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <JoinGroupsDialog eventId={8} groups={groups} open onClose={() => {}} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("dialog", { name: "Bliv medlem for at tilmelde dig" })).toBeDefined();
    expect(screen.getByText(/én af grupperne bag begivenheden/)).toBeDefined();
    expect(screen.getByRole("link", { name: "Theas fester" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Albumklubben" })).toBeDefined();
    expect(screen.getAllByRole("button", { name: "Bliv medlem" })).toHaveLength(2);
  });
});
