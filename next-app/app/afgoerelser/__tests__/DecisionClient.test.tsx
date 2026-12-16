import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import DecisionClient from "../[id]/DecisionClient";

/**
 * THE DECISION PAGE (OSO-666) — what the author is actually told.
 *
 * Everything on it comes off the notification's stored snapshot, so the tests
 * hand the hook a row and read the page. The three things worth pinning:
 * hidden and deleted read differently, the rule is named, and there is always
 * a way forward.
 */
const useNotification = vi.fn();
vi.mock("@/lib/hooks/useNotifications", () => ({
  useNotification: (...args: unknown[]) => useNotification(...(args as [])),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

function row(params: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return {
    data: {
      id: 7,
      createdAt: "2026-09-10T10:00:00.000Z",
      text: "…",
      href: "/afgoerelser/7",
      template: { key: "post_rejected", params },
      excerpt: "Køb billige solbriller",
      group: { id: 3, slug: "albumklubben", name: "Albumklubben" },
      postId: 42,
      commentId: 42,
      ...over,
    },
    isLoading: false,
    isError: false,
  };
}

beforeEach(() => useNotification.mockReset());

describe("DecisionClient", () => {
  it("says the post is hidden, names the rule, and offers the thread", () => {
    useNotification.mockReturnValue(
      row({ removal: "hidden", rulePosition: 2, ruleTitle: "Ingen reklamer eller salg" }),
    );
    render(<DecisionClient id="7" />);

    expect(screen.getByText("Dit opslag er skjult")).toBeInTheDocument();
    expect(screen.getByText("Regel 2 — Ingen reklamer eller salg")).toBeInTheDocument();
    expect(screen.getByText("Køb billige solbriller")).toBeInTheDocument();
    // Hidden content is still the author's to read — so the link is real.
    expect(screen.getByText("Se opslaget i tråden").getAttribute("href")).toBe(
      "/grupper/albumklubben/opslag/42",
    );
    expect(screen.getByText(/velkommen til at slå det op igen/)).toBeInTheDocument();
  });

  it("anchors the link at the comment, and says kommentar throughout", () => {
    useNotification.mockReturnValue(
      row({ removal: "hidden", isComment: true }, { postId: 42, commentId: 99 }),
    );
    render(<DecisionClient id="7" />);

    expect(screen.getByText("Din kommentar er skjult")).toBeInTheDocument();
    expect(screen.getByText("Se kommentaren i tråden").getAttribute("href")).toBe(
      "/grupper/albumklubben/opslag/42#kommentar-99",
    );
    expect(screen.getByText(/velkommen til at skrive den igen/)).toBeInTheDocument();
  });

  /** Deleted content is gone for everyone: no link, and the page says why. */
  it("offers no link for deleted content, and says it is gone", () => {
    useNotification.mockReturnValue(row({ removal: "deleted" }));
    render(<DecisionClient id="7" />);

    expect(screen.getByText("Dit opslag er slettet")).toBeInTheDocument();
    expect(screen.queryByText("Se opslaget i tråden")).toBeNull();
    expect(
      screen.getByText("Opslaget er slettet og kan ikke længere ses."),
    ).toBeInTheDocument();
    // The way forward survives the delete — that is the point of saying it.
    expect(screen.getByText(/velkommen til at slå det op igen/)).toBeInTheDocument();
  });

  it("carries the moderator's note, and admits when no rule was cited", () => {
    useNotification.mockReturnValue(
      row({ removal: "deleted", reviewNote: "Skriv det uden link" }),
    );
    render(<DecisionClient id="7" />);

    expect(
      screen.getByText("Moderatoren henviste ikke til en bestemt regel."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Moderatorens bemærkning: Skriv det uden link"),
    ).toBeInTheDocument();
  });

  /** A row written before OSO-666 recorded which removal it was. */
  it("keeps the old wording for a row that does not say which removal it was", () => {
    useNotification.mockReturnValue(row({}));
    render(<DecisionClient id="7" />);

    expect(screen.getByText("Dit opslag blev fjernet af en moderator")).toBeInTheDocument();
  });

  it("leads with the chip to the notifications, above the card", () => {
    useNotification.mockReturnValue(row({}));
    const { container } = render(<DecisionClient id="7" />);

    const back = screen.getByRole("link", { name: "Notifikationer" });
    expect(back.getAttribute("href")).toBe("/notifikationer");
    // Nothing is behind a freshly opened page, so it is a link up, not a "‹" (OSO-1315).
    expect(back.querySelector("polyline")).toBeNull();
    expect(container.firstElementChild!.firstElementChild).toBe(back);
    expect(screen.getAllByRole("link", { name: "Notifikationer" })).toHaveLength(1);
  });

  /** OSO-1595: Theta's team removed it after a report of illegal content. */
  it("says Theta removed it, why and Theta's note, never a group rule, and how to object", () => {
    useNotification.mockReturnValue(
      row({ removal: "hidden", byTheta: true, category: "hate_speech", reviewNote: "Antisemitisme" }),
    );
    render(<DecisionClient id="7" />);

    expect(screen.getByText("Theta har skjult dit opslag")).toBeInTheDocument();
    expect(screen.getByText("Anmeldt til Theta som ulovligt indhold: Hadtale")).toBeInTheDocument();
    expect(screen.getByText("Note fra Theta: Antisemitisme")).toBeInTheDocument();
    expect(screen.queryByText("Se gruppens regler")).toBeNull();
    expect(screen.queryByText(/velkommen til at slå det op igen/)).toBeNull();
    expect(screen.getByText(/svar på mailen, du fik fra Theta/)).toBeInTheDocument();
    // Theta's hide leaves it readable to its author.
    expect(screen.getByText("Se opslaget i tråden")).toBeInTheDocument();
  });

  it("says so when the decision cannot be read", () => {
    useNotification.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    render(<DecisionClient id="7" />);

    expect(screen.getByText("Afgørelsen kunne ikke findes")).toBeInTheDocument();
  });
});
