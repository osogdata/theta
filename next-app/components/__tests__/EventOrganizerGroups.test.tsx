import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { EntityId, Group } from "@theta/api-client";
import type { ThetaEvent } from "@/lib/hooks/useEvents";

/**
 * The event page's right-hand column (2026-10-30): under "Arrangeret af", the
 * group that organizes the event, alone, or else the groups it is in — a card
 * for one, rows for more, and the name alone until a group is read.
 */

const groups = vi.hoisted(() => new Map<string, unknown>());

vi.mock("@/lib/hooks/useGroupPage", () => ({
  useV1Group: (ref: string) => ({ data: groups.get(ref) }),
}));

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import { EventOrganizerGroups } from "../EventOrganizerGroups";

function group(id: number, name: string, over: Partial<Group> = {}): Group {
  return {
    id: id as EntityId<"group">,
    slug: String(id),
    name,
    privacyLevel: "private_group",
    memberCount: 58,
    coverImageUrl: null,
    descriptionHtml: "<p>En gruppe for ansatte i Os &amp; Data</p>",
    viewerMembership: { status: "active" },
    depth: 1,
    ancestors: [],
    ...over,
  } as Group;
}

const osData = { id: 7 as EntityId<"group">, slug: "7", name: "Os & Data" };
const laesekredsen = { id: 8 as EntityId<"group">, slug: "8", name: "Læsekredsen / Vesterbro" };

function event(over: Partial<ThetaEvent>): ThetaEvent {
  return { hostGroup: null, groups: [], ...over } as ThetaEvent;
}

/** jsdom has no `matchMedia`: the column shows unless a test says it does not. */
let wide = true;
beforeEach(() => {
  groups.clear();
  wide = true;
  vi.stubGlobal("matchMedia", () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => vi.unstubAllGlobals());

describe("EventOrganizerGroups", () => {
  it("shows the organizing group alone, as its card under 'Arrangeret af'", () => {
    groups.set("7", group(7, "Os & Data"));
    render(<EventOrganizerGroups event={event({ hostGroup: { ...osData, imageUrl: null }, groups: [osData, laesekredsen] })} />);
    expect(screen.getByRole("region", { name: "Arrangeret af" })).toBeDefined();
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe("/grupper/7");
    expect(within(link).getByText("Os & Data")).toBeDefined();
    expect(within(link).getByText("Medlem")).toBeDefined();
    expect(within(link).getByText("58 medlemmer")).toBeDefined();
    expect(within(link).getByText("En gruppe for ansatte i Os & Data")).toBeDefined();
  });

  it("without an organizing group, names the event's groups, one row each", () => {
    groups.set("7", group(7, "Os & Data"));
    groups.set("8", group(8, "Læsekredsen / Vesterbro", { viewerMembership: null, privacyLevel: "public_group", memberCount: 1 }));
    render(<EventOrganizerGroups event={event({ groups: [osData, laesekredsen] })} />);
    expect(screen.getByRole("heading", { name: "Arrangeret af" })).toBeDefined();
    const [first, second] = screen.getAllByRole("link");
    expect(within(first!).getByText("Medlem")).toBeDefined();
    expect(within(second!).queryByText("Medlem")).toBeNull();
    expect(within(second!).getByText("1 medlem")).toBeDefined();
    expect(within(second!).getByText("Offentlig")).toBeDefined();
  });

  it("stands on the group's name until it is read", () => {
    render(<EventOrganizerGroups event={event({ hostGroup: { ...osData, imageUrl: null }, groups: [osData] })} />);
    expect(screen.getByRole("heading", { name: "Arrangeret af" })).toBeDefined();
    expect(screen.getByRole("link", { name: /Os & Data/ }).getAttribute("href")).toBe("/grupper/7");
  });

  it("draws and reads nothing where the column does not show", () => {
    wide = false;
    const { container } = render(<EventOrganizerGroups event={event({ groups: [osData, laesekredsen] })} />);
    expect(container.innerHTML).toBe("");
  });

  it("draws nothing for an event in no group", () => {
    const { container } = render(<EventOrganizerGroups event={event({})} />);
    expect(container.innerHTML).toBe("");
  });
});
