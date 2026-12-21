import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

/**
 * "Opret" is drawn from the first frame — disabled while the session loads —
 * so the page top does not reflow when it arrives. Only a known logged-out
 * visitor gets no button.
 */

const session = vi.hoisted(() => ({ data: null as unknown, isLoading: false }));

const nav = vi.hoisted(() => ({ query: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(nav.query), useRouter: () => ({ replace: nav.replace }) }));
vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => session }));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/useEvents", () => ({
  flatEvents: () => [],
  useV1Events: () => ({ data: undefined, isLoading: true }),
  useV1EventWindow: () => ({ data: undefined, isLoading: false }),
  useV1EventMap: () => ({ data: undefined, isLoading: true }),
  EVENT_MAP_CAP: 300,
}));
vi.mock("@/components/EventComposer", () => ({ EventComposer: () => null }));
vi.mock("@/components/CalendarView", () => ({ CalendarView: () => null }));
vi.mock("@/components/EventCard", () => ({ EventCard: () => null }));

const { default: EventsPage } = await import("../page");

const opret = () => screen.queryByRole("link", { name: /Opret/ }) as HTMLAnchorElement | null;

describe("Begivenheder: the Opret button", () => {
  it("is there but disabled while the session loads", () => {
    Object.assign(session, { data: null, isLoading: true });
    render(<EventsPage />);
    expect(opret()?.getAttribute("aria-disabled")).toBe("true");
  });

  it("is enabled for someone signed in", () => {
    Object.assign(session, { data: { id: 1 }, isLoading: false });
    render(<EventsPage />);
    expect(opret()?.getAttribute("aria-disabled")).toBeNull();
    // Opret begivenhed is a page of its own, as Opret gruppe.
    expect(opret()?.getAttribute("href")).toBe("/begivenheder/opret");
  });

  it("is not offered to a logged-out visitor", () => {
    Object.assign(session, { data: null, isLoading: false });
    render(<EventsPage />);
    expect(opret()).toBeNull();
  });

  it("sends an old ?opret=1 link — a bot's draft — on to the page, with its fields", () => {
    Object.assign(session, { data: { id: 1 }, isLoading: false });
    nav.query = "opret=1&titel=Fest&gruppe=4";
    render(<EventsPage />);
    expect(nav.replace).toHaveBeenCalledWith("/begivenheder/opret?titel=Fest&gruppe=4");
    nav.query = "";
  });
});
