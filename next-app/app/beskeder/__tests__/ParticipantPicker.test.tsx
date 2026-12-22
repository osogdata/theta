import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import type { UserSummary } from "@/lib/api/messages";

const { useRecipientSearchMock } = vi.hoisted(() => ({
  useRecipientSearchMock: vi.fn(),
}));

// Answered unless a test says otherwise (OSO-1172).
vi.mock("@/lib/hooks/useRecipientSearch", () => ({
  // The 8th argument (`browses`, the background read of an invitation's list) is the hook's own test's.
  useRecipientSearch: (...args: unknown[]) => ({ answered: true, failed: null, ...useRecipientSearchMock(...args.slice(0, 7)) }),
}));

import { ParticipantPicker } from "../ParticipantPicker";

/**
 * THE ADDRESS ROW (OSO-441)
 *
 * The picker searches PEOPLE, scoped to the groups you share
 * (`?messageableBy=me`), so a typed e-mail address can never be a search hit.
 * Group invitations need both roads from one field — a person you share a
 * group with, or an address for somebody the platform has never heard of — so
 * the picker offers the typed address as its own row when, and only when, the
 * caller asked for it.
 *
 * The DM composer does NOT ask for it, and the second test is what keeps that
 * true: there is no such thing as messaging an address, and a row that offered
 * it would be a dead end there.
 */

/** One change event: the picker reads `e.target.value`, not a keystroke stream. */
function type(term: string): HTMLElement {
  // `combobox`, not `textbox`: the field owns a listbox and says so (OSO-710).
  const box = screen.getByRole("combobox");
  fireEvent.change(box, { target: { value: term } });
  return box;
}

/**
 * The row the field says Enter would take — and a check, on every call, that
 * the row ARIA names is the same single row the highlight is drawn on. Two
 * places say "this one" and a test that read only one of them would pass while
 * they disagreed, which is the failure a highlight exists to prevent.
 */
function highlighted(): HTMLElement {
  const id = screen.getByRole("combobox").getAttribute("aria-activedescendant");
  const named = id ? document.getElementById(id) : null;
  if (!named) throw new Error("aria-activedescendant peger ikke på en række");
  const marked = screen
    .getAllByRole("option")
    .filter((row) => row.getAttribute("aria-selected") === "true");
  expect(marked).toEqual([named]);
  return named;
}

function person(id: number, name: string): UserSummary {
  return {
    id,
    name,
    avatar: { small: null, medium: null, large: null },
  } as unknown as UserSummary;
}

beforeEach(() => {
  useRecipientSearchMock.mockReturnValue({ results: [], truncated: false });
});

describe("ParticipantPicker", () => {
  it("leaves the viewer out of the search unless it is given them", () => {
    // Invitations, adding people, "Send som besked": no `self`, no flag.
    render(<ParticipantPicker value={[]} onChange={() => {}} />);
    type("bo");
    expect(useRecipientSearchMock).toHaveBeenLastCalledWith("bo", undefined, false, false, false, undefined, undefined);
  });

  it("keeps the search to shared groups when told to (a group invitation, OSO-1576)", () => {
    render(<ParticipantPicker value={[]} onChange={() => {}} sharedGroupsOnly />);
    type("bo");
    expect(useRecipientSearchMock).toHaveBeenLastCalledWith("bo", undefined, false, true, false, undefined, undefined);
  });

  it("draws somebody with no shared group as a name alone", () => {
    useRecipientSearchMock.mockReturnValue({ results: [{ ...person(5, "Bo Fremmed"), sharedGroups: null }], truncated: false });
    render(<ParticipantPicker value={[]} onChange={() => {}} />);
    type("bo");
    expect(screen.getByRole("option", { name: "Bo Fremmed" })).toBeInTheDocument();
  });

  /**
   * OSO-1232: under each name, the groups you share — how many, then two by
   * name, as the search's people (OSO-1427, OSO-1310) — as part of the
   * option's accessible name. Nothing for a person the server sent none for
   * (yourself).
   */
  it("names the groups you share with each person, inside the option", () => {
    const g = (id: number, name: string) => ({ id, slug: String(id), name });
    useRecipientSearchMock.mockReturnValue({
      results: [
        { ...person(1, "Arne Kristensen"), sharedGroups: { groups: [g(10, "Os & Data"), g(11, "Grønne Naboer")], total: 4 } },
        { ...person(2, "Bjarne Schou"), sharedGroups: { groups: [g(10, "Os & Data")], total: 1 } },
        { ...person(3, "Mig Selv"), sharedGroups: null },
      ],
      truncated: false,
    });
    render(<ParticipantPicker value={[]} onChange={() => {}} />);
    type("ar");

    // `\s*`: jsdom trims the space off the hidden ", " between the lines; a browser keeps it.
    expect(screen.getByRole("option", { name: /^Arne Kristensen,\s*4 fælles grupper ·\s*Os & Data, Grønne Naboer$/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /^Bjarne Schou,\s*1 fælles gruppe ·\s*Os & Data$/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Mig Selv" })).toBeTruthy();

    // At phone width the names give way and the count stays: only the names
    // truncate, and the count before them does not shrink.
    const names = screen.getByText("Os & Data, Grønne Naboer");
    expect(names.className).toContain("truncate");
    expect(names.previousElementSibling?.textContent).toMatch(/4 fælles grupper · $/);
    expect(names.previousElementSibling?.className).toContain("shrink-0");
  });

  it("keeps \"(dig)\" on a long name of your own: the name truncates, the marker does not", () => {
    const me = person(9, "Maja Margrethe Kristine Andersen-Holm");
    useRecipientSearchMock.mockReturnValue({ results: [{ ...me, sharedGroups: null }], truncated: false });
    render(<ParticipantPicker value={[]} onChange={() => {}} self={me} />);
    type("maja");

    const marker = screen.getByText("(dig)");
    expect(marker.className).toContain("shrink-0");
    expect(marker.previousElementSibling?.textContent).toBe("Maja Margrethe Kristine Andersen-Holm");
    expect(marker.previousElementSibling?.className).toContain("truncate");
    expect(screen.getByRole("option", { name: /^Maja Margrethe Kristine Andersen-Holm\s*\(dig\)$/ })).toBeTruthy();
  });

  it("offers the typed ADDRESS when the caller asked for one", () => {
    const onSelect = vi.fn();
    render(
      <ParticipantPicker
        value={[]}
        onChange={() => {}}
        emailOption={{
          label: (email) => `Send invitation til ${email}`,
          onSelect,
        }}
      />,
    );

    type("Ny.Person@Example.DK");

    // Not a dead end: the people search cannot answer this term, and saying
    // "Ingen personer fundet" would be the whole feature failing.
    expect(screen.queryByText("Ingen personer fundet")).not.toBeInTheDocument();
    const row = screen.getByRole("option", {
      name: "Send invitation til ny.person@example.dk",
    });
    fireEvent.click(row);
    // LOWER-CASED, as the server stores it.
    expect(onSelect).toHaveBeenCalledWith("ny.person@example.dk");
  });

  it("says nobody only once the search has answered the term (OSO-1172)", () => {
    useRecipientSearchMock.mockReturnValue({ results: [], truncated: false, answered: false });
    render(<ParticipantPicker value={[]} onChange={() => {}} />);
    type("m");
    // Its room is kept, hidden, so the box does not grow when the answer comes.
    expect(screen.getByText("Ingen personer fundet")).toHaveClass("invisible");
  });

  it("says a failed search failed, not that nobody matched", () => {
    useRecipientSearchMock.mockReturnValue({ results: [], truncated: false, answered: false, failed: "offline" });
    render(<ParticipantPicker value={[]} onChange={() => {}} />);
    type("m");
    expect(screen.queryByText("Ingen personer fundet")).not.toBeInTheDocument();
    expect(screen.getByText("Ingen internetforbindelse")).toBeInTheDocument();
  });

  it("offers nothing of the kind when the caller did not — the DM case", () => {
    render(<ParticipantPicker value={[]} onChange={() => {}} />);

    type("ny.person@example.dk");

    expect(screen.getByText("Ingen personer fundet")).toBeInTheDocument();
  });

  it("lets a PERSON win over the address row on Enter", () => {
    useRecipientSearchMock.mockReturnValue({
      results: [person(7, "Bo Jensen")],
      truncated: false,
    });
    const onChange = vi.fn();
    const onSelect = vi.fn();
    render(
      <ParticipantPicker
        value={[]}
        onChange={onChange}
        emailOption={{ label: (email) => `Send invitation til ${email}`, onSelect }}
      />,
    );

    // A term that is both a live search hit (the mock answers anything) and a
    // well-formed address: the person is the better answer, always.
    const box = type("bo@example.dk");
    fireEvent.keyDown(box, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ id: 7 })]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("does not offer a term that is not an address", () => {
    const onSelect = vi.fn();
    render(
      <ParticipantPicker
        value={[]}
        onChange={() => {}}
        emailOption={{ label: (email) => `Send invitation til ${email}`, onSelect }}
      />,
    );

    type("Bo Jensen");

    expect(screen.getByText("Ingen personer fundet")).toBeInTheDocument();
    expect(screen.queryByText(/Send invitation til/)).not.toBeInTheDocument();
  });
});

/**
 * KEYBOARD NAVIGATION (OSO-710)
 *
 * Enter always took the first person; nothing said so on screen and nothing
 * could pick the second. These test the two halves together — where the
 * highlight is, and that Enter takes exactly that row — because a highlight
 * that disagrees with what Enter does is worse than no highlight at all.
 */
describe("ParticipantPicker — tastaturnavigation", () => {
  const three = [person(7, "Bo Jensen"), person(8, "Cille Dam"), person(9, "Ada Holm")];

  function renderPicker(onChange = vi.fn()) {
    render(<ParticipantPicker value={[]} onChange={onChange} />);
    return onChange;
  }

  it("closes the suggestions on Escape, keeping the caret and the typed name", () => {
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    renderPicker();
    const box = type("b");
    box.focus();
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);

    fireEvent.keyDown(box, { key: "Escape" });

    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(document.activeElement).toBe(box);
    expect(box).toHaveValue("b");
  });

  it("highlights the row Enter would take as soon as the list appears", () => {
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    renderPicker();

    type("b");

    expect(highlighted()).toHaveTextContent("Bo Jensen");
  });

  it("takes the row ArrowDown moved the highlight to, not the first one", () => {
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    const onChange = renderPicker();

    const box = type("b");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(highlighted()).toHaveTextContent("Ada Holm");

    fireEvent.keyDown(box, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ id: 9 })]);
  });

  it("wraps at both ends — ArrowUp from the first row lands on the last", () => {
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    renderPicker();

    const box = type("b");
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(highlighted()).toHaveTextContent("Ada Holm");

    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(highlighted()).toHaveTextContent("Bo Jensen");
  });

  it("puts the highlight back on the first row when the term changes", () => {
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    renderPicker();

    const box = type("b");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(highlighted()).toHaveTextContent("Cille Dam");

    type("bo");
    expect(highlighted()).toHaveTextContent("Bo Jensen");
  });

  it("reaches the address row past the people, and only past them", () => {
    useRecipientSearchMock.mockReturnValue({
      results: [person(7, "Bo Jensen")],
      truncated: false,
    });
    const onSelect = vi.fn();
    const onChange = vi.fn();
    render(
      <ParticipantPicker
        value={[]}
        onChange={onChange}
        emailOption={{ label: (email) => `Send invitation til ${email}`, onSelect }}
      />,
    );

    const box = type("bo@example.dk");
    // The person is still what an untouched Enter takes; the address is one
    // step further down, which is the whole of "a person always wins".
    expect(highlighted()).toHaveTextContent("Bo Jensen");

    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(highlighted()).toHaveTextContent("Send invitation til bo@example.dk");

    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("bo@example.dk");
    expect(onChange).not.toHaveBeenCalled();
  });

  /**
   * THE POINTER DOES NOT GET A VOTE UNTIL IT MOVES.
   *
   * The list opens directly under the input, so the pointer that just clicked
   * the field is over the list the moment it appears. Letting `mouseenter`
   * claim the highlight meant somebody who typed a full name and pressed Enter
   * added whoever the cursor happened to be resting on.
   */
  it("ignores a pointer that is merely resting on a row", () => {
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    const onChange = renderPicker();

    const box = type("b");
    fireEvent.mouseEnter(screen.getAllByRole("option")[2]);
    expect(highlighted()).toHaveTextContent("Bo Jensen");

    fireEvent.keyDown(box, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ id: 7 })]);
  });

  /**
   * An arrow key on a list that was dismissed by a click elsewhere means "show
   * it again" and nothing more. Moving the highlight in the same press would
   * spend it on a list nobody had seen yet, so the first row would be skipped
   * before it was ever on screen.
   */
  it("reopens a dismissed list without skipping its first row", () => {
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    const onChange = vi.fn();
    render(
      <div>
        <ParticipantPicker value={[]} onChange={onChange} />
        <button type="button">Udenfor</button>
      </div>,
    );

    const box = type("b");
    fireEvent.mouseDown(screen.getByRole("button", { name: "Udenfor" }));
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.keyDown(box, { key: "ArrowDown" });

    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(highlighted()).toHaveTextContent("Bo Jensen");
  });

  /**
   * The term survives an outside click, but the debounced search may not have
   * answered — so "no rows yet" must not swallow the reopen, and it must not
   * swallow `preventDefault` either: an arrow the field has claimed and then
   * let through moves the caret to the end of the term and scrolls the page.
   */
  it("reopens an empty list too, and never lets the arrow through", () => {
    useRecipientSearchMock.mockReturnValue({ results: [], truncated: false });
    render(
      <div>
        <ParticipantPicker value={[]} onChange={vi.fn()} />
        <button type="button">Udenfor</button>
      </div>,
    );

    const box = type("bo");
    fireEvent.mouseDown(screen.getByRole("button", { name: "Udenfor" }));
    expect(screen.queryByRole("listbox")).toBeNull();

    const arrow = createEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent(box, arrow);

    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(arrow.defaultPrevented).toBe(true);
  });

  /**
   * `aria-activedescendant` is a promise that focus stays in the FIELD — it
   * has to, or the next letter lands somewhere else. Rows that are real
   * buttons break that from the other end: Tab out of the field walked every
   * suggestion, each announced as an option in a listbox nothing was focused
   * inside.
   */
  it("keeps the suggestions out of the tab order", () => {
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    renderPicker();

    type("b");

    for (const row of screen.getAllByRole("option")) {
      expect(row).toHaveAttribute("tabindex", "-1");
    }
  });

  /**
   * THE LIST IS REPLACED UNDER A STANDING INDEX every time the debounced
   * search answers, so "row 5" becomes a different person at a different
   * offset without `active` changing. Keying the correction on the index alone
   * left the highlight outside the `max-h-72` band with nothing to fix it.
   */
  it("re-corrects the scroll when the row under the highlight changes", () => {
    const scrolled: number[] = [];
    // jsdom lays nothing out, so the row is stated to be below the fold and
    // stays there; what is being asserted is that the correction RAN AGAIN.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const below = this.getAttribute("aria-selected") === "true";
        return { top: 0, bottom: below ? 400 : 200, left: 0, right: 0, width: 0, height: 0 } as DOMRect;
      },
    );

    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    const { rerender } = render(<ParticipantPicker value={[]} onChange={vi.fn()} />);
    type("b");
    scrolled.push(screen.getByRole("listbox").closest<HTMLElement>(".overflow-y-auto")!.scrollTop);

    useRecipientSearchMock.mockReturnValue({
      results: [person(11, "Eva Lund"), person(12, "Finn Aas"), person(13, "Gry Holm")],
      truncated: false,
    });
    rerender(<ParticipantPicker value={[]} onChange={vi.fn()} />);
    scrolled.push(screen.getByRole("listbox").closest<HTMLElement>(".overflow-y-auto")!.scrollTop);

    expect(scrolled[1]).toBeGreaterThan(scrolled[0]);
    vi.restoreAllMocks();
  });

  /**
   * THE FIELD ONLY CLAIMS KEYS IT HAS A USE FOR.
   *
   * An empty term has no list and cannot grow one until something is typed —
   * which is the state the field is in when it is autofocused on a new
   * message, and again after every chip. Swallowing the arrow there left it
   * doing nothing at all: no caret movement, no page scroll, no list.
   */
  it("lets an arrow through when there is nothing to open", () => {
    useRecipientSearchMock.mockReturnValue({ results: [], truncated: false });
    renderPicker();

    const box = screen.getByRole("combobox");
    fireEvent.focus(box);
    const arrow = createEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent(box, arrow);

    expect(arrow.defaultPrevented).toBe(false);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  /**
   * ENTER TAKES WHO IS HIGHLIGHTED, NOT WHATEVER IS AT THAT INDEX.
   *
   * The debounced search answers while somebody is reading the list, and the
   * answer can reorder it. With the highlight held as a position, arrowing to
   * Cille and then having the list re-sort meant Enter added whoever had
   * moved into row two — no keystroke in between, and nothing on screen to
   * say it had happened.
   */
  it("keeps the highlight on the PERSON when the list is re-sorted underneath", () => {
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    const onChange = vi.fn();
    const { rerender } = render(<ParticipantPicker value={[]} onChange={onChange} />);

    const box = type("b");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(highlighted()).toHaveTextContent("Cille Dam");

    // The same three people, in a different order — a later, better-ranked
    // answer for a term nobody has changed. Cille moves from row two to row
    // one, so a highlight held as a POSITION would now be on Bo.
    useRecipientSearchMock.mockReturnValue({
      results: [three[1], three[0], three[2]],
      truncated: false,
    });
    rerender(<ParticipantPicker value={[]} onChange={onChange} />);

    expect(highlighted()).toHaveTextContent("Cille Dam");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ id: 8 })]);
  });

  /** And falls back to the top when the highlighted person is gone entirely. */
  it("falls back to the first row when the highlighted person drops out", () => {
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    const { rerender } = render(<ParticipantPicker value={[]} onChange={vi.fn()} />);

    const box = type("b");
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(highlighted()).toHaveTextContent("Cille Dam");

    useRecipientSearchMock.mockReturnValue({
      results: [person(11, "Eva Lund"), person(12, "Finn Aas")],
      truncated: false,
    });
    rerender(<ParticipantPicker value={[]} onChange={vi.fn()} />);

    expect(highlighted()).toHaveTextContent("Eva Lund");
  });

  /**
   * THE LIST DOES NOT CREEP UNDER A HOVERING POINTER.
   *
   * Scrolling to reveal the row the POINTER is on slides a different row under
   * a pointer that is still moving, which moves the highlight, which scrolls
   * again. Only a keyboard-driven change may scroll — the line `MessageBubble`
   * draws for the same reason.
   */
  it("does not scroll the list for a pointer-driven highlight", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        // Every highlighted row is stated to be below the fold, so anything
        // that scrolls at all would show up.
        const active = this.getAttribute("aria-selected") === "true";
        return { top: 0, bottom: active ? 400 : 200, left: 0, right: 0, width: 0, height: 0 } as DOMRect;
      },
    );
    useRecipientSearchMock.mockReturnValue({ results: three, truncated: false });
    renderPicker();
    type("b");

    const scroller = screen.getByRole("listbox").parentElement!;
    const before = scroller.scrollTop;
    fireEvent.mouseMove(screen.getAllByRole("option")[2]);

    expect(highlighted()).toHaveTextContent("Ada Holm");
    expect(scroller.scrollTop).toBe(before);
    vi.restoreAllMocks();
  });

  /**
   * THE COMBOBOX KEEPS ITS NAME ONCE IT HOLDS SOMEBODY.
   *
   * The visible placeholder is blanked as soon as a chip is added — so the
   * only name source disappeared exactly when the field started doing
   * something, and neither caller's "Til" heading is tied to the input. An
   * unnamed `combobox` is worse than the unnamed textbox it replaced, because
   * this one announces a popup it cannot name.
   */
  it("is still named when a chip has taken the placeholder away", () => {
    render(<ParticipantPicker value={[three[0]]} onChange={vi.fn()} />);

    expect(screen.getByRole("combobox")).toHaveAccessibleName("Søg efter en person…");
  });

  it("takes its name from the caller that overrides the placeholder", () => {
    render(
      <ParticipantPicker
        value={[three[0]]}
        onChange={vi.fn()}
        placeholder="Navn eller e-mailadresse…"
      />,
    );

    expect(screen.getByRole("combobox")).toHaveAccessibleName("Navn eller e-mailadresse…");
  });

  /**
   * An OPEN list can still be empty — "Ingen personer fundet", or the
   * debounced search has not answered — and swallowing the arrow there leaves
   * the reader with a key that moves nothing: not the highlight, not the
   * caret, not the page.
   */
  it("lets an arrow through when the open list has no rows", () => {
    useRecipientSearchMock.mockReturnValue({ results: [], truncated: false });
    renderPicker();

    const box = type("bo");
    expect(screen.getByText("Ingen personer fundet")).toBeInTheDocument();

    const arrow = createEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent(box, arrow);

    expect(arrow.defaultPrevented).toBe(false);
  });

  it("still removes the last chip on Backspace in an empty field", () => {
    const onChange = vi.fn();
    render(<ParticipantPicker value={three} onChange={onChange} />);

    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Backspace" });

    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({ id: 7 }),
      expect.objectContaining({ id: 8 }),
    ]);
  });
});

/**
 * WITH NOTHING TYPED (Kontakter, OSO-2340, spec D9): a browsing picker lists
 * what the server offers for an empty term, contacts first, and marks them.
 */
describe("ParticipantPicker — your contacts as the field opens", () => {
  const contact = (id: number, name: string) => ({ ...person(id, name), isContact: true, sharedGroups: null });
  const groupmate = (id: number, name: string) => ({
    ...person(id, name),
    isContact: false,
    sharedGroups: { groups: [{ id: 1, slug: "haven", name: "Haven" }], total: 1 },
  });

  it("asks with an empty term once clicked, not before, and lists them marked Kontakt", () => {
    useRecipientSearchMock.mockReturnValue({ results: [contact(6, "Anna Andersen"), groupmate(7, "Bo Berg")], truncated: false });
    render(<ParticipantPicker value={[]} onChange={() => {}} browse="everyone" />);
    // Not on mount: somebody who types at once never sends the empty search.
    expect(useRecipientSearchMock).toHaveBeenLastCalledWith("", undefined, false, false, false, undefined, undefined);
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(screen.getByRole("combobox"));
    expect(useRecipientSearchMock).toHaveBeenLastCalledWith("", undefined, false, false, true, undefined, undefined);
    // Anna under the "Kontakter" group, which says it for her row.
    const rows = screen.getAllByRole("option").map((o) => o.textContent);
    expect(rows).toEqual(["Anna Andersen", "Bo Berg, 1 fælles gruppe · Haven"]);
  });

  it("does not open over the page on its own focus on arrival", () => {
    useRecipientSearchMock.mockReturnValue({ results: [contact(6, "Anna Andersen")], truncated: false });
    render(<ParticipantPicker value={[]} onChange={() => {}} browse="everyone" autoFocus />);
    const box = screen.getByRole("combobox");
    expect(document.activeElement).toBe(box);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(useRecipientSearchMock).toHaveBeenLastCalledWith("", undefined, false, false, false, undefined, undefined);
    // ↓ asks.
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    // And a later focus, the reader's own, opens it.
    fireEvent.keyDown(box, { key: "Escape" });
    act(() => box.blur());
    expect(screen.queryByRole("listbox")).toBeNull();
    act(() => box.focus());
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("a focus that is the reader's own opens it, without an autoFocus to skip", () => {
    useRecipientSearchMock.mockReturnValue({ results: [contact(6, "Anna Andersen")], truncated: false });
    render(<ParticipantPicker value={[]} onChange={() => {}} browse="everyone" />);
    act(() => screen.getByRole("combobox").focus());
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("Ny besked's list stays shut after a pick: what is under the field comes next", () => {
    useRecipientSearchMock.mockReturnValue({ results: [contact(6, "Anna Andersen"), contact(8, "Carla Krog")], truncated: false });
    render(<ParticipantPicker value={[]} onChange={() => {}} browse="everyone" />);
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getAllByRole("option")[0]);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("lists only contacts for a contacts picker, until something is typed", () => {
    useRecipientSearchMock.mockReturnValue({ results: [contact(6, "Anna Andersen"), groupmate(7, "Bo Berg")], truncated: true });
    render(<ParticipantPicker value={[]} onChange={() => {}} browse="contacts" sharedGroupsOnly />);
    fireEvent.click(screen.getByRole("combobox"));
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Anna Andersen"]);
    type("b");
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("shows nothing under an empty field with nobody to offer", () => {
    render(<ParticipantPicker value={[]} onChange={() => {}} browse="everyone" />);
    fireEvent.click(screen.getByRole("combobox"));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByText("Ingen personer fundet")).toBeNull();
  });

  it("does not ask with an empty term where the caller has its own list", () => {
    render(<ParticipantPicker value={[]} onChange={() => {}} />);
    expect(useRecipientSearchMock).toHaveBeenLastCalledWith("", undefined, false, false, false, undefined, undefined);
  });

  it("stays shut after a pick in the group invitation too, so the answer under it shows (B1)", () => {
    useRecipientSearchMock.mockReturnValue({ results: [contact(6, "Anna Andersen"), contact(8, "Carla Krog")], truncated: false });
    const picked: number[] = [];
    render(<ParticipantPicker value={[]} onChange={(next) => picked.push(...next.map((u) => u.id))} browse="contacts" sharedGroupsOnly />);
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getAllByRole("option")[0]);
    expect(picked).toEqual([6]);
    expect(screen.queryByRole("listbox")).toBeNull();
    // A click in the field brings it back for the next one.
    fireEvent.click(screen.getByRole("combobox"));
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("a second Enter after a pick takes nobody from the shut list", () => {
    useRecipientSearchMock.mockReturnValue({ results: [contact(6, "Anna Andersen"), contact(8, "Carla Krog")], truncated: false });
    const picked: number[] = [];
    render(<ParticipantPicker value={[]} onChange={(next) => picked.push(...next.map((u) => u.id))} browse="contacts" sharedGroupsOnly />);
    const box = screen.getByRole("combobox");
    fireEvent.click(box);
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(picked).toEqual([6]);
  });

  it("groups the contacts under a Kontakter label, the others after them (N6)", () => {
    useRecipientSearchMock.mockReturnValue({ results: [contact(6, "Anna Andersen"), groupmate(7, "Bo Berg")], truncated: false });
    render(<ParticipantPicker value={[]} onChange={() => {}} browse="everyone" />);
    fireEvent.click(screen.getByRole("combobox"));
    const group = screen.getByRole("group", { name: "Kontakter" });
    expect(group.closest('[role="listbox"]')).toBeTruthy();
    // The group says "Kontakter": its rows do not each say "Kontakt" again.
    expect(Array.from(group.querySelectorAll('[role="option"]')).map((o) => o.textContent)).toEqual(["Anna Andersen"]);
    // Typed, the list is one list again, and a contact's row says so itself.
    type("a");
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.getAllByRole("option")[0].textContent).toBe("Anna Andersen, Kontakt");
  });
});
