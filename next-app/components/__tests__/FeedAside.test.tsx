import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { FeedAside } from "@/components/FeedAside";
import tipMessages from "@/lib/i18n/messages/tips";
import { tipOfTheDay } from "@/lib/tips";

/** OSO-1428: "Nyt på Theta" became one card with two chips, Tips and Nye funktioner. */

const TIPS = tipMessages.da.tips();
const days = [{ date: "2026-11-10", counts: { tilfoejet: 2, aendret: 0, fikset: 1 }, total: 3 }];

describe("FeedAside", () => {
  it("opens on today's tip, with no heading over the chips", () => {
    render(<FeedAside days={days} />);
    expect(screen.getByRole("button", { name: "Tips" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Nye funktioner" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText(TIPS[tipOfTheDay(TIPS.length)])).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Nyt på Theta" })).not.toBeInTheDocument();
  });

  it("pages through the tips with Næste tip", () => {
    render(<FeedAside days={days} />);
    const first = tipOfTheDay(TIPS.length);
    fireEvent.click(screen.getByRole("button", { name: "Næste tip" }));
    expect(screen.getByText(TIPS[(first + 1) % TIPS.length])).toBeInTheDocument();
    for (let i = 1; i < TIPS.length; i++) fireEvent.click(screen.getByRole("button", { name: "Næste tip" }));
    // All the way round: back at today's.
    expect(screen.getByText(TIPS[first])).toBeInTheDocument();
  });

  it("shows the changelog days under Nye funktioner", () => {
    render(<FeedAside days={days} />);
    fireEvent.click(screen.getByRole("button", { name: "Nye funktioner" }));
    expect(screen.getByRole("button", { name: "Nye funktioner" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("link", { name: /10\. november/ })).toHaveAttribute("href", "/om/nyheder/changelog#2026-11-10");
    expect(screen.getByRole("link", { name: "Se alle ændringer" })).toHaveAttribute("href", "/om/nyheder/changelog");
  });

  it("leaves out Nye funktioner when there is no changelog, and keeps the tips", () => {
    render(<FeedAside days={[]} />);
    expect(screen.queryByRole("button", { name: "Nye funktioner" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Næste tip" })).toBeInTheDocument();
  });
});

describe("tips", () => {
  it("is the same all through a Danish day and moves on at Danish midnight", () => {
    // 10 Nov 2026, CET (UTC+1): 00:30 and 23:30 local are the same day.
    const morning = tipOfTheDay(15, new Date("2026-11-09T23:30:00Z"));
    const evening = tipOfTheDay(15, new Date("2026-11-10T22:30:00Z"));
    const next = tipOfTheDay(15, new Date("2026-11-10T23:30:00Z"));
    expect(evening).toBe(morning);
    expect(next).toBe((morning + 1) % 15);
  });

  afterEach(() => vi.restoreAllMocks());

  it("does not read the formatted date, so a browser printing M/D/YYYY still gets a tip", () => {
    const iso = tipOfTheDay(15, new Date("2026-11-10T12:00:00Z"));
    // `format` is a getter that returns the bound function.
    vi.spyOn(Intl.DateTimeFormat.prototype as unknown as { format: unknown }, "format", "get").mockReturnValue(() => "11/10/2026");
    expect(tipOfTheDay(15, new Date("2026-11-10T12:00:00Z"))).toBe(iso);
  });

  it("falls back to the first tip when the day cannot be worked out", () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts").mockReturnValue([]);
    expect(tipOfTheDay(15)).toBe(0);
  });

  it("has an English tip for every Danish one, and no em-dash in either", () => {
    expect(tipMessages.en.tips()).toHaveLength(TIPS.length);
    for (const tip of [...TIPS, ...tipMessages.en.tips()]) expect(tip).not.toContain("—");
  });
});
