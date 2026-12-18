import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { EventMapPin } from "@/lib/hooks/useEvents";

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
    unobserve() {}
  },
);

// Less motion asked for: the card closes at once.
vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
// Leaflet measures its box; jsdom draws nothing, so every box is a map's.
Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 600 });
Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 400 });

const { default: EventsMapInner } = await import("../EventsMapInner");

/** Begivenheder's map from the keyboard (OSO-2357): a date leaf opens on Enter or Space, and Escape comes back to it. */
const event = {
  id: 5,
  title: "Julemarked",
  startsAt: "2026-12-19T10:00:00Z",
  endsAt: null,
  point: { lat: 56.15, lng: 10.2 },
  groupName: null,
  laterCount: 0,
} as unknown as EventMapPin;

describe("EventsMapInner from the keyboard", () => {
  it("Enter on a leaf opens its card with the focus on its link; Escape puts the focus back", async () => {
    render(
      <div style={{ width: 600, height: 400 }}>
        <EventsMapInner events={[event]} focus={null} />
      </div>,
    );
    const leaf = (await screen.findByText(/^Julemarked,/)).closest<HTMLElement>(".em-icon")!;
    expect(leaf.getAttribute("role")).toBe("button");
    leaf.focus();
    act(() => {
      fireEvent.keyDown(leaf, { key: "Enter" });
    });
    const link = await screen.findByRole("link", { name: "Se begivenheden" });
    expect(document.activeElement).toBe(link);
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    });
    expect(document.activeElement).toBe(leaf);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a series' leaf says how many dates follow", async () => {
    render(<EventsMapInner events={[{ ...event, laterCount: 3 }]} focus={null} />);
    expect(await screen.findByText(/^Julemarked, .*, \+3 flere datoer$/)).toBeTruthy();
  });

  it("Space opens it too", async () => {
    render(<EventsMapInner events={[event]} focus={null} />);
    const leaf = (await screen.findByText(/^Julemarked,/)).closest<HTMLElement>(".em-icon")!;
    act(() => {
      fireEvent.keyDown(leaf, { key: " " });
    });
    expect(await screen.findByRole("dialog", { name: "Julemarked" })).toBeTruthy();
  });
});
