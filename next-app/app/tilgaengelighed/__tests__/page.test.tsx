import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import TilgaengelighedPage from "../page";
import { LEVEL_A, LEVEL_AA, LEVEL_AAA } from "../wcagStatus";
import { WCAG_EN } from "../wcagStatusEn";

const feedback = vi.hoisted(() => ({
  openFeedback: vi.fn(),
  feedbackAvailable: false,
}));
vi.mock("@/components/FeedbackButton", () => ({ useFeedback: () => feedback }));
// Who is signed in: the server's session cookie, and the browser's answer (pending until it comes).
const session = vi.hoisted(() => ({ cookie: false, pending: false }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    has: (name: string) => name === "_t" && session.cookie,
  }),
}));
const lang = vi.hoisted(() => ({ locale: "da" }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => lang.locale }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: null, isPending: session.pending }),
}));
beforeEach(() => {
  feedback.openFeedback.mockReset();
  feedback.feedbackAvailable = false;
  session.cookie = false;
  session.pending = false;
  lang.locale = "da";
});

/** The page as the server renders it. */
const Page = TilgaengelighedPage;

/** OSO-1339: what a reader acts on — where Theta stands on each criterion, and how to say so, a mail included for those who cannot use the button. */
describe("/tilgaengelighed", () => {
  it("has a mail to report a problem by when feedback is hidden", async () => {
    render(await Page());
    expect(
      screen.getByRole("link", { name: "support@theta.dk" }),
    ).toHaveAttribute("href", "mailto:support@theta.dk");
  });

  it("opens the feedback dialog from a button of its own, and has none where feedback is hidden", async () => {
    const { unmount } = render(await Page());
    expect(screen.queryByRole("button", { name: "Giv feedback" })).toBeNull();
    unmount();

    feedback.feedbackAvailable = true;
    render(await Page());
    fireEvent.click(screen.getByRole("button", { name: "Giv feedback" }));
    expect(feedback.openFeedback).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("link", { name: "support@theta.dk" }),
    ).toBeInTheDocument();
  });

  it("heads the page with one h1 and a h2 per level", async () => {
    render(await Page());
    expect(
      screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent),
    ).toEqual(["Tilgængelighed på Theta"]);
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Niveau A", "Niveau AA", "Niveau AAA"]);
  });

  it("shows a table per level, named by its heading, with number, description and status columns", async () => {
    render(await Page());
    // Without the criteria Theta has nothing for ("Ikke relevant"): 4 in A, 2 in AA, 2 in AAA. A has its table since 2026-11-30 (Thea).
    for (const [name, rows] of [
      ["Niveau A", 26],
      ["Niveau AA", 18],
      ["Niveau AAA", 26],
    ] as const) {
      const table = screen.getByRole("table", { name });
      expect(
        within(table)
          .getAllByRole("columnheader")
          .map((h) => h.textContent),
      ).toEqual(["Nr.", "Beskrivelse", "Status"]);
      // The header row plus one row per criterion.
      expect(within(table).getAllByRole("row")).toHaveLength(rows + 1);
    }
    expect(screen.queryByText("Ikke relevant")).toBeNull();
    expect(screen.queryByRole("rowheader", { name: "1.2.5" })).toBeNull();
  });

  it("reads a criterion's number, Danish name and status out as one row", async () => {
    render(await Page());
    const table = screen.getByRole("table", { name: "Niveau AA" });
    const row = within(table)
      .getByRole("rowheader", { name: "1.4.3" })
      .closest("tr") as HTMLElement;
    expect(within(row).getByText("Kontrast (minimum)")).toBeInTheDocument();
    expect(within(row).getByText("Opfyldt")).toBeInTheDocument();
  });

  it('says only what is true once it is live: met, partly met or not met — never "På vej"', async () => {
    render(await Page());
    expect(screen.queryByText(/På vej/)).not.toBeInTheDocument();
  });

  it("puts the criteria of each level in number order", async () => {
    render(await Page());
    for (const name of ["Niveau A", "Niveau AA", "Niveau AAA"]) {
      const crits = within(screen.getByRole("table", { name }))
        .getAllByRole("rowheader")
        .map((h) => h.textContent!);
      const key = (c: string) => c.split(".").map(Number);
      const sorted = [...crits].sort((a, b) => {
        const [x, y] = [key(a), key(b)];
        return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
      });
      expect(crits).toEqual(sorted);
    }
  });

  it("is Danish in Danish and Greenlandic, and marked so (WCAG 3.1.1)", async () => {
    const { container, unmount } = render(await Page());
    expect(container.querySelector("article")).toHaveAttribute("lang", "da");
    unmount();
    lang.locale = "kl";
    const kl = render(await Page());
    expect(kl.container.querySelector("article")).toHaveAttribute("lang", "da");
  });

  it("is English when Theta is in English, its rows in WCAG's own names", async () => {
    lang.locale = "en";
    feedback.feedbackAvailable = true;
    const { container } = render(await Page());
    expect(container.querySelector("article")).toHaveAttribute("lang", "en");
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Level A", "Level AA", "Level AAA"]);
    const table = screen.getByRole("table", { name: "Level AA" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["No.", "Description", "Status"]);
    const row = within(table)
      .getByRole("rowheader", { name: "1.4.3" })
      .closest("tr") as HTMLElement;
    expect(within(row).getByText("Contrast (Minimum)")).toBeInTheDocument();
    expect(within(row).getByText("Met")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Give feedback" }),
    ).toBeInTheDocument();
  });

  it("has English for every criterion", () => {
    for (const row of [...LEVEL_A, ...LEVEL_AA, ...LEVEL_AAA])
      expect(WCAG_EN[row.crit], row.crit).toBeDefined();
  });

  it("links WCAG 2.1 to its source in the intro", async () => {
    render(await Page());
    const links = screen.getAllByRole("link", { name: "WCAG 2.1" });
    expect(links).toHaveLength(1);
    for (const link of links)
      expect(link).toHaveAttribute(
        "href",
        "https://www.w3.org/TR/WCAG21/#abstract",
      );
  });

  // Thea, 2026-11-30: on a reload the signed-out sentence showed first and the button popped in.
  it("draws the feedback button at once for a signed-in reader, before the browser knows who it is", async () => {
    session.cookie = true;
    session.pending = true;
    render(await Page());
    expect(
      screen.getByRole("button", { name: "Giv feedback" }),
    ).toBeInTheDocument();
  });

  it("shows only the mail to a signed-out reader while the browser asks", async () => {
    session.pending = true;
    render(await Page());
    expect(screen.queryByRole("button", { name: "Giv feedback" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "support@theta.dk" }),
    ).toBeInTheDocument();
  });

  it("opens the dialog for a press made before the browser knew who was signed in, once it does", async () => {
    session.cookie = true;
    session.pending = true;
    const { rerender } = render(await Page());
    fireEvent.click(screen.getByRole("button", { name: "Giv feedback" }));
    expect(feedback.openFeedback).not.toHaveBeenCalled();
    session.pending = false;
    feedback.feedbackAvailable = true;
    rerender(await Page());
    expect(feedback.openFeedback).toHaveBeenCalledOnce();
  });
});
