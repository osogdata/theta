import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen, fireEvent } from "@testing-library/react";
import type {
  GroupNotificationOverride,
  NotificationPreferences,
} from "@/lib/api/notification-preferences";
import { VIEWPORT_MARGIN } from "@/lib/anchoredPosition";
import { GroupNotificationBell } from "../GroupNotificationBell";
import { DrawerHost } from "../ui/Drawer";

/**
 * OSO-395. Two properties this component owes the rest of the app and nothing
 * else does: the icon says what the member actually chose the moment the page
 * renders (OSO-540), and every write is the COMPLETE row (the PUT is an
 * upsert, and an absent field is cleared rather than kept).
 */

const setMutate = vi.fn();
const deleteMutate = vi.fn();
let document: NotificationPreferences | undefined;

vi.mock("@/lib/hooks/useNotificationPreferences", () => ({
  // Faithful to react-query on a COLD cache, which is the state a first group
  // page of a session is in: a query that is not enabled has no data to give.
  // Anything that defers this fetch again therefore turns the icon tests red,
  // which is the whole of OSO-540.
  useNotificationPreferences: (options?: { enabled?: boolean }) => ({
    data: options?.enabled === false ? undefined : document,
  }),
  useSetGroupOverride: () => ({ mutate: setMutate, isPending: false }),
  useDeleteGroupOverride: () => ({ mutate: deleteMutate, isPending: false }),
}));

const feedMutate = vi.fn();
vi.mock("@/lib/hooks/useMembers", () => ({
  useSetHiddenFromFeed: () => ({ mutate: feedMutate, isError: false }),
}));

function prefs(overrides: GroupNotificationOverride[] = []): NotificationPreferences {
  return {
    pushActivity: true,
    pushReactions: true,
    pushMentions: true,
    pushGroups: true,
    pushEvents: true,
    pushModeration: true,
    pushMessages: true,
    pushPosts: false,
    emailActivity: true,
    emailReactions: false,
    emailMentions: true,
    emailGroups: true,
    emailEvents: true,
    emailModeration: true,
    emailMessages: true,
    emailPosts: false,
    dailyDigest: true,
    digestHour: 8,
    quietHoursStart: null,
    quietHoursEnd: null,
    timezone: "Europe/Copenhagen",
    groupOverrides: overrides,
    can: { update: true },
  } as NotificationPreferences;
}

function override(
  over: Partial<GroupNotificationOverride> = {},
): GroupNotificationOverride {
  return {
    groupId: 42,
    group: { id: 42, slug: "nabohaven", name: "Nabohaven" },
    muted: false,
    pushOverride: null,
    emailOverride: null,
    postsOverride: null,
    commentsOverride: null,
    eventsOverride: null,
    digestOverride: null,
    aboutMeOverride: null,
    can: { update: true, remove: true },
    ...over,
  } as GroupNotificationOverride;
}

function renderBell() {
  return render(<GroupNotificationBell groupId={42} groupSlug="nabohaven" />);
}

/**
 * A PREFIX, not the whole name (OSO-546). The button's accessible name carries
 * the setting's name after the colon — the icon has three states for many
 * combinations and this is where it says which one it is drawing — so matching the
 * literal string would find it only before the document lands.
 */
const BELL = /^Notifikationer fra gruppen/;

/** The glyph inside the header button, and nothing else on the page. */
const icon = () => screen.getByRole("button", { name: BELL }).querySelector("svg");

/**
 * jsdom ships no IntersectionObserver, and the popover now observes the bell
 * for as long as it is open (see the OSO-761 dismissal block at the bottom), so
 * every test that opens it needs one. This records the instances and lets a
 * test report what a real browser would have reported — the same shape
 * `PostCard.reads.test.tsx` and `useThreadFocus.test.tsx` install.
 */
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback;
    this.options = options;
    FakeIntersectionObserver.instances.push(this);
  }

  observe() {}
  unobserve() {}
  disconnect() {
    FakeIntersectionObserver.instances = FakeIntersectionObserver.instances.filter(
      (instance) => instance !== this,
    );
  }

  /** What the browser would call back with once the bell scrolls in or out. */
  report(isIntersecting: boolean) {
    this.callback(
      [{ isIntersecting } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}

beforeEach(() => {
  setMutate.mockReset();
  deleteMutate.mockReset();
  feedMutate.mockReset();
  document = prefs();
  FakeIntersectionObserver.instances = [];
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
});

describe("the group header's notification bell", () => {
  it("fills the bell for a followed group before anything is opened", () => {
    // OSO-540: the icon used to be drawn from an empty cache, because the
    // document was not asked for until the popover was opened — so a member
    // who had chosen to follow the group was shown the same outline bell as
    // one who had chosen nothing, for the whole visit.
    document = prefs([override({ postsOverride: true })]);
    renderBell();

    expect(screen.queryByRole("dialog")).toBe(null);
    expect(icon()?.getAttribute("fill")).toBe("currentColor");
  });

  it("reads the account-wide answer for a group with no row of its own", () => {
    // Nothing stored for this group, posts on account-wide: the bell is filled
    // because posts DO arrive from here. The stored row is not the setting —
    // the resolved one is.
    document = { ...prefs(), pushPosts: true };
    renderBell();

    expect(icon()?.getAttribute("fill")).toBe("currentColor");
  });

  it("leaves it outline for a group the member hears nothing group-wide from", () => {
    document = { ...prefs([override({ postsOverride: false, commentsOverride: false })]), pushPosts: true };
    renderBell();

    expect(icon()?.getAttribute("fill")).toBe("none");
    expect(icon()?.querySelector("line")).toBe(null);
  });

  it("opens the popover on the button", () => {
    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("writes the COMPLETE row when a switch is touched", () => {
    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    fireEvent.click(screen.getByRole("switch", { name: "Ved alle nye opslag" }));

    expect(setMutate).toHaveBeenCalledTimes(1);
    expect(setMutate.mock.calls[0][0]).toEqual({
      ref: "nabohaven",
      input: {
        muted: false,
        postsOverride: true,
        commentsOverride: null,
        eventsOverride: null,
        digestOverride: null,
        aboutMeOverride: null,
        pushOverride: null,
        emailOverride: null,
      },
    });
  });

  it("keeps every switch steady while a save is on its way", () => {
    // `mutate` never settles here, so the save stays in flight.
    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    fireEvent.click(screen.getByRole("switch", { name: "Ved alle nye opslag" }));

    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(5);
    for (const s of switches) expect(s).not.toBeDisabled();
    expect(screen.getByRole("switch", { name: "Ved alle nye opslag" })).toHaveAttribute("aria-checked", "true");
  });

  it("shows the group's stored answer, not the account default", () => {
    document = prefs([override({ aboutMeOverride: false })]);
    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));

    expect(
      screen.getByRole("switch", { name: "Når det angår mig" }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("strikes the bell through for a muted group", () => {
    document = prefs([override({ muted: true })]);
    renderBell();
    expect(icon()?.querySelector("line")).not.toBe(null);
  });

  it("strikes it through when all four switches are off", () => {
    document = prefs([override({ aboutMeOverride: false })]);
    renderBell();
    expect(icon()?.querySelector("line")).not.toBe(null);
    expect(
      screen.getByRole("button", { name: BELL }).getAttribute("aria-label"),
    ).toBe("Notifikationer fra gruppen: Lydløs");
  });

  it("draws a plain bell while the document is still in flight", () => {
    document = undefined;
    renderBell();
    expect(icon()?.querySelector("line")).toBe(null);
    expect(icon()?.getAttribute("fill")).toBe("none");
  });

  /**
   * OSO-546. Three glyphs cover many settings, and "kun når det angår mig" and
   * "ingen holdning" share the outline one — decided deliberately, because an
   * untouched group IS that setting. So the button says which state it is in
   * instead of drawing a fourth icon.
   */
  it("names the chosen setting on the button", () => {
    document = prefs([override({ postsOverride: false, commentsOverride: false })]);
    renderBell();
    expect(
      screen.getByRole("button", { name: BELL }).getAttribute("aria-label"),
    ).toBe("Notifikationer fra gruppen: Kun når det angår mig");
  });

  it("names it for a group with no row of its own too", () => {
    // The two the icon cannot tell apart, told apart in words — and they read
    // the same, on purpose: for the shipped defaults they ARE the same
    // setting, which is the decision this ticket closed.
    renderBell();
    expect(
      screen.getByRole("button", { name: BELL }).getAttribute("aria-label"),
    ).toBe("Notifikationer fra gruppen: Kun når det angår mig");
  });

  it("claims no setting before the document lands", () => {
    document = undefined;
    renderBell();
    expect(
      screen.getByRole("button", { name: BELL }).getAttribute("aria-label"),
    ).toBe("Notifikationer fra gruppen");
  });

  it("clears the row back to inherit on Nulstil", () => {
    document = prefs([override({ postsOverride: true })]);
    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    fireEvent.click(screen.getByRole("button", { name: "Nulstil" }));
    expect(deleteMutate).toHaveBeenCalledWith({ ref: "nabohaven", groupId: 42 });
  });

  it("asks whether the group is in the home feed, and writes the membership, not the row", () => {
    render(<GroupNotificationBell groupId={42} groupSlug="nabohaven" hiddenFromFeed={false} />);
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    const feed = screen.getByRole("switch", { name: "Ja, vis opslag fra gruppen i mit feed" });
    expect(feed.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(feed);
    expect(feedMutate).toHaveBeenCalledWith(true, expect.anything());
    expect(setMutate).not.toHaveBeenCalled();
    // The new position at once, while the save is on its way.
    expect(feed.getAttribute("aria-checked")).toBe("false");
  });

  it("asks the feed question first, before the notification switches", () => {
    render(<GroupNotificationBell groupId={42} groupSlug="nabohaven" hiddenFromFeed={false} />);
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    // First in the panel: the panel is capped to the room below the bell, and
    // on a laptop its bottom is below the fold.
    const [first, ...rest] = screen.getAllByRole("switch");
    expect(rest.length).toBeGreaterThan(0);
    expect(first).toBe(
      screen.getByRole("switch", { name: "Ja, vis opslag fra gruppen i mit feed" }),
    );
  });

  it("shows a hidden group's switch off, and no feed question where none was given", () => {
    render(<GroupNotificationBell groupId={42} groupSlug="nabohaven" hiddenFromFeed />);
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    expect(screen.getByRole("switch", { name: "Ja, vis opslag fra gruppen i mit feed" }).getAttribute("aria-checked")).toBe("false");
    act(() => fireEvent.click(screen.getByRole("button", { name: BELL })));
    cleanup();

    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    expect(screen.queryByRole("switch", { name: "Ja, vis opslag fra gruppen i mit feed" })).toBe(null);
  });

  it("offers no reset for a group with nothing saved", () => {
    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    expect(screen.queryByRole("button", { name: "Nulstil" })).toBe(null);
  });
});

/**
 * OSO-761 — THE POPOVER ON A PHONE.
 *
 * It was `absolute left-0 top-full` with a `max-w-[calc(100vw-2rem)]` cap. The
 * cap narrowed the box; it could not MOVE it, and `left-0` pins the panel's
 * left edge to a bell that sits at the right-hand end of the group header. On
 * a 390px screen the radio labels ran off the right edge and were unreadable.
 *
 * jsdom has no layout engine, so the bell has to be handed the rect a real
 * browser would produce, and `window.inner*` the phone's viewport — the
 * fallback `visualViewportRect()` reads when there is no visual viewport.
 */
describe("the popover stays inside the viewport (OSO-761)", () => {
  const originalRect = Element.prototype.getBoundingClientRect;
  const originalWidth = window.innerWidth;
  const originalHeight = window.innerHeight;

  function setViewport(width: number, height: number) {
    Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: height, configurable: true });
  }

  /** The bell, near the right-hand end of a group header. */
  function stubBellRect(left: number, top = 64) {
    Element.prototype.getBoundingClientRect = function (this: Element) {
      return {
        top,
        bottom: top + 38,
        left,
        right: left + 42,
        width: 42,
        height: 38,
      } as DOMRect;
    };
  }

  function openPopover() {
    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    return screen.getByRole("dialog");
  }

  afterEach(() => {
    Element.prototype.getBoundingClientRect = originalRect;
    setViewport(originalWidth, originalHeight);
  });

  it("pulls the panel back on screen when the bell is at the right edge", () => {
    setViewport(390, 780);
    stubBellRect(330);

    const panel = openPopover();

    // `left-0` would have put it at 330 and run 262px past the edge.
    expect(panel.style.position).toBe("fixed");
    const left = Number.parseFloat(panel.style.left);
    const width = Number.parseFloat(panel.style.width);
    expect(left).toBeGreaterThanOrEqual(VIEWPORT_MARGIN);
    expect(left + width).toBeLessThanOrEqual(390 - VIEWPORT_MARGIN);
    // And it opened DOWNWARD from the bell, which is the half of the answer
    // that keeps `PANEL_HEIGHT_ESTIMATE` safe: an upward flip hangs the panel
    // from a `top` computed out of that estimate, so the estimate has to be the
    // real collapsed height. Below, the panel simply grows into the room it has.
    expect(Number.parseFloat(panel.style.top)).toBeGreaterThan(64 + 38);
  });

  it("narrows the panel to fit a viewport thinner than it is", () => {
    setViewport(300, 780);
    stubBellRect(200);

    const panel = openPopover();

    expect(panel.style.width).toBe(`${300 - VIEWPORT_MARGIN * 2}px`);
    expect(panel.style.left).toBe(`${VIEWPORT_MARGIN}px`);
  });

  it("keeps its own scrolling to itself", () => {
    // Without this the flick that ends the inner list chains to the document,
    // the page moves, the bell crosses the observer's band and the popover
    // closes under the finger — a dismissal the panel inflicted on itself.
    setViewport(390, 780);
    stubBellRect(330);

    // The site's own scroll area does it: its viewport carries the rule.
    const viewport = openPopover().querySelector(".overflow-y-auto")!;
    expect(viewport.className).toContain("overscroll-contain");
  });

  it("caps the height and scrolls when neither side has room", () => {
    // A phone in landscape: the settings are taller than the whole viewport.
    setViewport(740, 390);
    stubBellRect(600);

    const panel = openPopover();

    const maxHeight = Number.parseFloat(panel.style.maxHeight);
    const top = Number.parseFloat(panel.style.top);
    expect(top + maxHeight).toBeLessThanOrEqual(390 - VIEWPORT_MARGIN);
    // The panel is a column; the site's own scroll area inside it scrolls.
    expect(panel.className).toContain("flex-col");
    expect(panel.querySelector(".overflow-y-auto")).not.toBeNull();
  });
});

/**
 * OSO-761 follow-up — THE POPOVER MUST NOT OUTLIVE ITS ANCHOR.
 *
 * `fixed` is what made this a question. The old `absolute` panel sat in page
 * coordinates and scrolled away with the group header; a fixed one does not
 * move, and the placement maths clamps it INTO the viewport rather than
 * letting it follow the bell off the top — so scrolling the feed left the
 * panel parked against the top edge, over the sticky `SiteHeader`, attached to
 * nothing. `useDismissable` is mousedown and Escape only and closed none of it.
 */
describe("the popover closes when the bell scrolls out of view (OSO-761)", () => {
  function openPopover() {
    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));
    return screen.getByRole("dialog");
  }

  /**
   * THE OCCLUDED CASE, which the first version of this fix missed entirely.
   *
   * IntersectionObserver models clipping, never occlusion. A bell 40px up the
   * page has gone behind the sticky `SiteHeader` — 57px of it, one `h-14` row
   * plus its `border-b` — and cannot be seen, but it is still inside the
   * viewport and still reported as intersecting, so a DEFAULT root closes
   * nothing and the panel is placed at `bell.bottom + GAP` straight across the
   * header band: the exact state this whole effect exists to prevent.
   *
   * jsdom lays nothing out, so no fake can DERIVE the occlusion; what is
   * assertable is the configuration that makes the browser report it, and it
   * is not a restatement of the component — a default root, or a margin
   * shallower than the header, is a live bug that this fails on.
   */
  it("measures against the band below the site header, not the raw viewport", () => {
    openPopover();

    const { options } = FakeIntersectionObserver.instances[0]!;
    // `SiteHeader`'s real box: one `h-14` row plus its `border-b`. NOT the
    // 4.5rem sticky offset layouts use to clear it — that is 15px of breathing
    // room, and shrinking the root by it closed the popover while the bell was
    // still fully visible.
    expect(options?.rootMargin).toBe("-57px 0px 0px 0px");
    expect(options?.threshold).toBe(0);
  });

  it("closes when the bell is hidden behind the site header, not only past it", () => {
    openPopover();
    expect(FakeIntersectionObserver.instances).toHaveLength(1);

    // What a browser reports for a bell inside the viewport but outside the
    // margin-shrunk root: still on the page, no longer visible. A bell scrolled
    // clean off the top reports the same thing, so it is the same test.
    act(() => FakeIntersectionObserver.instances[0]!.report(false));

    expect(screen.queryByRole("dialog")).toBe(null);
  });

  it("leaves it open while any part of the bell is still showing", () => {
    openPopover();

    act(() => FakeIntersectionObserver.instances[0]!.report(true));

    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("watches nothing while the popover is shut", () => {
    renderBell();
    expect(FakeIntersectionObserver.instances).toHaveLength(0);
  });

  it("stops watching once it closes again", () => {
    openPopover();
    fireEvent.click(screen.getByRole("button", { name: BELL }));

    expect(screen.queryByRole("dialog")).toBe(null);
    expect(FakeIntersectionObserver.instances).toHaveLength(0);
  });
});

/**
 * OSO-761 round 5. Two properties the popover owes that nothing else asserts:
 * it survives a runtime with no IntersectionObserver, and it does not reserve
 * the loaded panel's height for the one-line box it draws while waiting.
 */
describe("the popover's remaining edges (OSO-761)", () => {
  const originalRect = Element.prototype.getBoundingClientRect;
  const originalWidth = window.innerWidth;
  const originalHeight = window.innerHeight;

  function stubBellRect(top: number) {
    Element.prototype.getBoundingClientRect = function (this: Element) {
      return {
        top,
        bottom: top + 38,
        left: 40,
        right: 82,
        width: 42,
        height: 38,
      } as DOMRect;
    };
  }

  afterEach(() => {
    Element.prototype.getBoundingClientRect = originalRect;
    Object.defineProperty(window, "innerWidth", { value: originalWidth, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: originalHeight, configurable: true });
  });

  it("still opens where the runtime has no IntersectionObserver", () => {
    // jsdom ships none and `vitest.setup.ts` stubs only ResizeObserver, so
    // without the guard `GroupHeader`'s own suite is one click from a
    // ReferenceError. Degrading to "no scroll-dismiss" is the right failure.
    vi.stubGlobal("IntersectionObserver", undefined);
    renderBell();

    expect(() =>
      fireEvent.click(screen.getByRole("button", { name: BELL })),
    ).not.toThrow();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("reserves one line, not the whole panel, while the document is in flight", () => {
    // 150px of room below the bell holds the "Henter indstillinger …" box
    // easily and the loaded panel not at all. Claiming the loaded height here
    // flips a one-line box ABOVE the bell and hangs it 300px clear, where it
    // then jumps down as the settings land.
    document = undefined;
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    stubBellRect(600);
    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));

    // Below the bell, which is where it fits.
    expect(Number.parseFloat(screen.getByRole("dialog").style.top)).toBeGreaterThan(638);
  });

  it("does not draw the loading box over the bell in the band below the floor", () => {
    // 90px of room: more than the one-line box needs, less than
    // `computeAnchoredPosition`'s own 96px floor. Reserve 96 in 90 and the
    // bottom-edge clamp pulls `top` back up over the anchor — a 12px-wide band
    // where the popover covers the button that opened it.
    document = undefined;
    Object.defineProperty(window, "innerHeight", { value: 740, configurable: true });
    stubBellRect(600);
    renderBell();
    fireEvent.click(screen.getByRole("button", { name: BELL }));

    // The bell's bottom edge. Anything less is drawn on top of it.
    expect(
      Number.parseFloat(screen.getByRole("dialog").style.top),
    ).toBeGreaterThanOrEqual(638);
  });
});

describe("GroupNotificationBell — on a phone", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("opens the switches in the drawer from the bottom, not by the bell", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    render(
      <>
        <GroupNotificationBell groupId={42} groupSlug="nabohaven" />
        <DrawerHost />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: BELL }));

    const drawer = await screen.findByTestId("drawer");
    expect(drawer).toBeVisible();
    // The one drawer, named by the group's notifications; no popover beside it.
    expect(drawer).toHaveAccessibleName("Notifikationer fra gruppen");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });
});
