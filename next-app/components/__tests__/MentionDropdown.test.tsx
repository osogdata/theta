import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { createRef } from "react";
import { MentionDropdown } from "../MentionDropdown";
import type { UserSummary } from "@theta/api-client";

/**
 * jsdom has no layout engine, so the panel's placement can only be exercised
 * by feeding it the rects a real browser would produce. That's enough to
 * cover the part that broke in OSO-380: the wiring between the measured
 * anchor and the inline styles the panel actually renders with.
 */

/**
 * A candidate is a `UserSummary` — an ID, a display name and an avatar object.
 * `username`, `avatar_template` and `bio` are all off the wire (O-21/O-22), so
 * there is nothing else to feed it.
 */
const USERS: UserSummary[] = Array.from({ length: 6 }, (_, i) => ({
  id: (100 + i) as UserSummary["id"],
  name: `Bruger ${i}`,
  avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" },
  isBot: false,
    nameVerified: false,
}));

/** An iPhone-sized visual viewport, as it looks with the keyboard up. */
const VIEWPORT = { offsetTop: 0, offsetLeft: 0, width: 390, height: 380 };

function renderAt(anchorTop: number) {
  vi.stubGlobal("visualViewport", { ...VIEWPORT, addEventListener: vi.fn(), removeEventListener: vi.fn() });

  const anchor = document.createElement("div");
  document.body.appendChild(anchor);
  anchor.getBoundingClientRect = () =>
    ({ top: anchorTop, bottom: anchorTop + 44, left: 16, right: 374, width: 358, height: 44 }) as DOMRect;

  const ref = createRef<HTMLElement>();
  Object.defineProperty(ref, "current", { value: anchor, writable: true });

  render(<MentionDropdown users={USERS} selectedIndex={0} onSelect={vi.fn()} anchorRef={ref} />);

  const panel = screen.getByText("Bruger 0").closest("div[style]") as HTMLElement;
  return {
    top: parseFloat(panel.style.top),
    left: parseFloat(panel.style.left),
    maxHeight: parseFloat(panel.style.maxHeight),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("MentionDropdown selection", () => {
  /**
   * THE MENTION IS AN ID (O-21a). Ten real accounts carry a numeric username
   * equal to a DIFFERENT user's id, so a handle picked out of this list would
   * have addressed the wrong person for them. The editor writes `@[id]`; the
   * display name is only the label.
   */
  it("hands back the user id and the display name, never a handle", () => {
    const onSelect = vi.fn();
    const ref = createRef<HTMLElement>();
    const anchor = document.createElement("div");
    document.body.appendChild(anchor);
    anchor.getBoundingClientRect = () =>
      ({ top: 300, bottom: 344, left: 16, right: 374, width: 358, height: 44 }) as DOMRect;
    Object.defineProperty(ref, "current", { value: anchor, writable: true });
    vi.stubGlobal("visualViewport", { ...VIEWPORT, addEventListener: vi.fn(), removeEventListener: vi.fn() });

    render(<MentionDropdown users={USERS} selectedIndex={0} onSelect={onSelect} anchorRef={ref} />);
    // WCAG 2.5.2: pressing only keeps the caret; letting go chooses.
    expect(fireEvent.mouseDown(screen.getByText("Bruger 2"))).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Bruger 2"));

    expect(onSelect).toHaveBeenCalledWith({ kind: "user", userId: 102, displayName: "Bruger 2" });
  });

  /**
   * `@alle` (OSO-681) — offered only when the caller says so (the flag is the
   * group's `can.moderate`, checked by `RichTextInput`), and WHERE the caller
   * says: "first" is reserved for the exact query "alle"; a mere prefix ranks
   * it last, so Enter on "@a" can never blast the group when Anna was meant.
   */
  it("offers the @alle row first for allRank=first, and hands back its selection", () => {
    const onSelect = vi.fn();
    const ref = createRef<HTMLElement>();
    const anchor = document.createElement("div");
    document.body.appendChild(anchor);
    anchor.getBoundingClientRect = () =>
      ({ top: 300, bottom: 344, left: 16, right: 374, width: 358, height: 44 }) as DOMRect;
    Object.defineProperty(ref, "current", { value: anchor, writable: true });
    vi.stubGlobal("visualViewport", { ...VIEWPORT, addEventListener: vi.fn(), removeEventListener: vi.fn() });

    render(
      <MentionDropdown users={USERS} allRank="first" selectedIndex={0} onSelect={onSelect} anchorRef={ref} />,
    );
    const panel = screen.getByText("alle").closest("div[style]") as HTMLElement;
    expect(panel.firstElementChild?.textContent).toContain("alle");
    fireEvent.click(screen.getByText("alle"));

    expect(onSelect).toHaveBeenCalledWith({ kind: "all" });
  });

  it("ranks the @alle row after every person for allRank=last", () => {
    const onSelect = vi.fn();
    const ref = createRef<HTMLElement>();
    const anchor = document.createElement("div");
    document.body.appendChild(anchor);
    anchor.getBoundingClientRect = () =>
      ({ top: 300, bottom: 344, left: 16, right: 374, width: 358, height: 44 }) as DOMRect;
    Object.defineProperty(ref, "current", { value: anchor, writable: true });
    vi.stubGlobal("visualViewport", { ...VIEWPORT, addEventListener: vi.fn(), removeEventListener: vi.fn() });

    render(
      <MentionDropdown users={USERS} allRank="last" selectedIndex={0} onSelect={onSelect} anchorRef={ref} />,
    );
    const panel = screen.getByText("alle").closest("div[style]") as HTMLElement;
    // The last row is @alle; index 0 (the Enter default) is a PERSON.
    expect(panel.lastElementChild?.textContent).toContain("Giv alle i gruppen besked");
    expect(panel.firstElementChild?.textContent).toContain("Bruger 0");
    fireEvent.click(screen.getByText("alle"));

    expect(onSelect).toHaveBeenCalledWith({ kind: "all" });
  });

  it("shows no @alle row without a rank", () => {
    const ref = createRef<HTMLElement>();
    const anchor = document.createElement("div");
    document.body.appendChild(anchor);
    anchor.getBoundingClientRect = () =>
      ({ top: 300, bottom: 344, left: 16, right: 374, width: 358, height: 44 }) as DOMRect;
    Object.defineProperty(ref, "current", { value: anchor, writable: true });
    vi.stubGlobal("visualViewport", { ...VIEWPORT, addEventListener: vi.fn(), removeEventListener: vi.fn() });

    render(<MentionDropdown users={USERS} selectedIndex={0} onSelect={vi.fn()} anchorRef={ref} />);

    expect(screen.queryByText("Giv alle i gruppen besked")).toBeNull();
  });
});

describe("MentionDropdown placement", () => {
  it("renders above the input when there is room", () => {
    const { top, maxHeight } = renderAt(300);
    expect(top + maxHeight).toBeLessThanOrEqual(300);
    expect(top).toBeGreaterThanOrEqual(0);
  });

  // The actual OSO-380 report: on iPhone the list rendered off the top edge.
  it("stays on screen when the input sits near the top of the viewport", () => {
    const { top, maxHeight } = renderAt(12);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + maxHeight).toBeLessThanOrEqual(VIEWPORT.height);
  });

  it("never renders taller than the viewport it is in", () => {
    for (const anchorTop of [0, 40, 120, 200, 330]) {
      const { top, maxHeight } = renderAt(anchorTop);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top + maxHeight).toBeLessThanOrEqual(VIEWPORT.height);
      cleanup();
    }
  });
});
