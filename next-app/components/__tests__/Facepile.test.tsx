import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { UserSummary } from "@theta/api-client";
import { Facepile } from "../Facepile";

/**
 * "+N" HAS TO AGREE WITH THE FACES BESIDE IT
 *
 * The row drops anyone `profileHref` refuses — id `0`, a negative id, a
 * non-safe integer — because ruling O-21a leaves no address to send them to.
 * Neither of today's two callers can send one, but CONVENTIONS.md now points every
 * future caller at this component, and the event serializer already puts an
 * `id: 0` placeholder on the wire for a deleted creator. Counted as drawn and
 * then not drawn, such a person disappears from BOTH halves of the row at
 * once and the remainder reads one short, which is the one failure mode a
 * count-plus-faces widget has.
 */

const person = (id: number, name: string): UserSummary =>
  ({ id, name, avatar: { small: "", medium: "", large: "" } }) as UserSummary;

afterEach(cleanup);

describe("Facepile", () => {
  it("holds the row's place while loading: an empty slot per face to come, and the +N", () => {
    const { container } = render(<Facepile people={[]} total={17} loading />);

    expect(container.querySelectorAll(".invisible > .rounded-full")).toHaveLength(8);
    expect(container.querySelector(".animate-pulse, .bg-muted")).toBeNull();
    expect(screen.getByText("+9")).toBeDefined();
    expect(container.querySelector("a")).toBeNull();
  });

  it("draws only as many placeholders as there are members", () => {
    const { container } = render(<Facepile people={[]} total={3} loading />);

    expect(container.querySelectorAll(".invisible > .rounded-full")).toHaveLength(3);
    expect(screen.queryByText(/^\+/)).toBeNull();
  });

  it("counts a person it could not draw as part of the remainder", () => {
    render(<Facepile people={[person(3, "Ada"), person(0, "Slettet")]} total={5} />);

    expect(screen.getAllByRole("link")).toHaveLength(1);
    // 5 - 1 drawn, not 5 - 2 handed in: "Slettet" is in the +N, not nowhere.
    expect(screen.getByText("+4")).toBeDefined();
  });

  it("still says +1 when the undrawable person is the only one missing", () => {
    // No `total`, i.e. "this is everybody" — and everybody still means three.
    render(<Facepile people={[person(3, "Ada"), person(4, "Bo"), person(0, "Slettet")]} />);

    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(screen.getByText("+1")).toBeDefined();
  });

  it("links +N to the whole set when the caller names one (OSO-765)", () => {
    render(
      <Facepile
        people={[person(3, "Ada")]}
        total={25}
        more={{ href: "/grupper/x/medlemmer", label: (n) => `${n} — se alle medlemmer` }}
      />,
    );

    // The name carries the visible "+24" (WCAG 2.5.3), not just where it goes.
    const link = screen.getByRole("link", { name: "+24 — se alle medlemmer" });
    expect(link.getAttribute("href")).toBe("/grupper/x/medlemmer");
    expect(link.textContent).toBe("+24");
  });

  it("says nothing when every person was drawn", () => {
    render(<Facepile people={[person(3, "Ada"), person(4, "Bo")]} total={2} />);

    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(screen.queryByText(/^\+/)).toBeNull();
  });
});

describe("Facepile as one link", () => {
  it("makes the whole row one link, named for where it goes, with no profile links", () => {
    render(
      <Facepile
        people={[
          { id: 1, name: "Ida", avatar: { small: "", medium: "", large: "" }, isBot: false },
          { id: 2, name: "Bo", avatar: { small: "", medium: "", large: "" }, isBot: false },
        ] as never}
        total={5}
        href="/grupper/aaben/medlemmer"
        label="Medlemmer"
      />,
    );
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName("Medlemmer");
    expect(links[0].getAttribute("href")).toBe("/grupper/aaben/medlemmer");
  });
});

