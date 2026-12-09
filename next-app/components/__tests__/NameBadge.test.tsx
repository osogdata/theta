import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { NameBadge, NameBadgeMark, NameConfirmedPill } from "../NameBadge";
import { axeViolations } from "@/app/__tests__/axe/axe";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/** "Navn bekræftet" (tier 2): the blue ID card beside a name, and its pill on the profile. */
describe("NameBadge", () => {
  it("is nothing for a name that is not confirmed", () => {
    const { container } = render(<NameBadge nameVerified={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is a button named \"Navn bekræftet\", closed, whose tooltip holds no link", () => {
    render(<NameBadge nameVerified />);
    const button = screen.getByRole("button", { name: "Navn bekræftet" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).not.toHaveAttribute("aria-controls");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("opens on a press, says what it promises with Læs mere, and closes on Escape with focus back on it", () => {
    render(<NameBadge nameVerified />);
    const button = screen.getByRole("button", { name: "Navn bekræftet" });
    button.focus();
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById(button.getAttribute("aria-controls")!);
    expect(panel).not.toBeNull();
    expect(panel).toHaveTextContent("Navnet er tjekket mod MitID eller legitimation.");
    const more = screen.getByRole("link", { name: "Læs mere" });
    expect(more).toHaveAttribute("href", "/om/brugervejledning#verificering");
    // The link follows the button, so Tab reaches it; Escape from it goes back.
    more.focus();
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Læs mere" })).toBeNull();
    expect(button).toHaveFocus();
  });

  it("works from the keyboard: Enter and Space are a button's own", () => {
    render(<NameBadge nameVerified />);
    const button = screen.getByRole("button", { name: "Navn bekræftet" });
    // A native <button> turns Enter and Space into a click; jsdom does not, so the click stands for both.
    expect(button.tagName).toBe("BUTTON");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on a press outside, with focus back on the button when it was in the popover", () => {
    render(
      <div>
        <NameBadge nameVerified />
        <p>Udenfor</p>
      </div>,
    );
    const button = screen.getByRole("button", { name: "Navn bekræftet" });
    fireEvent.click(button);
    screen.getByRole("link", { name: "Læs mere" }).focus();
    act(() => {
      fireEvent.pointerDown(screen.getByText("Udenfor"));
    });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });

  it("keeps its press from the card or row around it", () => {
    const onRow = vi.fn();
    render(
      // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a stand-in for a clickable card
      <div onClick={onRow}>
        <NameBadge nameVerified />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Navn bekræftet" }));
    fireEvent.click(screen.getByText(/Navnet er tjekket/));
    expect(onRow).not.toHaveBeenCalled();
  });

  it("finds nothing for axe, closed and open", async () => {
    const { container } = render(
      <p>
        Arne Kristensen <NameBadge nameVerified />
      </p>,
    );
    expect(await axeViolations(container)).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Navn bekræftet" }));
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("NameBadgeMark", () => {
  it("is no button, and reads as part of the name it follows", () => {
    render(
      <button type="button">
        Arne Kristensen
        <NameBadgeMark nameVerified />
      </button>,
    );
    expect(screen.getByRole("button", { name: "Arne Kristensen, navn bekræftet" })).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});

describe("NameConfirmedPill", () => {
  it("shows the full legal name and where it came from, only once pressed", async () => {
    const { container } = render(<NameConfirmedPill verifiedName={{ legalName: "Anna Marie Holm Larsen", source: "theta" }} />);
    const pill = screen.getByRole("button", { name: "Navn bekræftet" });
    expect(pill).toHaveAccessibleDescription("Navnet er bekræftet af Theta ud fra legitimation.");
    expect(screen.queryByText(/Anna Marie Holm Larsen/)).toBeNull();
    fireEvent.click(pill);
    expect(screen.getByText("Fulde navn: Anna Marie Holm Larsen")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Læs mere" })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("says MitID for a name from MitID, and is nothing without one", () => {
    const { rerender, container } = render(<NameConfirmedPill verifiedName={{ legalName: "Ib Ek", source: "mitid" }} />);
    expect(screen.getByRole("button", { name: "Navn bekræftet" })).toHaveAccessibleDescription("Navnet er bekræftet med MitID.");
    rerender(<NameConfirmedPill verifiedName={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
