import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaError } from "@theta/api-client";
import type { UserProfile } from "@theta/api-client";
import {
  ProfileHoverCard,
  ProfileHoverCardPanel,
  HOVER_CARD_OPEN_DELAY,
  computeHoverCardPosition,
} from "../ProfileHoverCard";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  // For the signed-out arm's "Log ind" link (SignInToSee).
  usePathname: () => "/begivenheder/3",
}));

const user = vi.fn<(id: number, init?: { inGroup?: string }) => Promise<UserProfile>>();
const userMessaging = vi.fn<(id: number) => Promise<unknown>>(async () => ({
  canMessage: true,
  reason: null,
  conversationId: 42,
  isRequest: null,
}));
vi.mock("@/lib/api/theta", () => ({
  thetaApi: {
    user: (id: number, init?: { inGroup?: string }) => user(id, init),
    userMessaging: (id: number) => userMessaging(id),
  },
}));

/**
 * The guard that stood here — a mock of `@/lib/api/profiles#getProfile` that
 * threw if the card ever read the legacy username-addressed route — is gone
 * BECAUSE THE MODULE IS. `lib/api/profiles.ts` was deleted with the rest of
 * `/theta/*`, so "the hover card must not read it" is now enforced by there
 * being nothing to read rather than by a spy.
 */

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 181 as UserProfile["id"],
    name: "Asger",
    avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" },
    coverUrl: null,
    bioText: "Cykler og kaffe",
    baseLocation: null,
    createdAt: "2024-03-01T00:00:00.000Z",
    mitIdVerifiedAt: null,
    postCount: 1,
    commentCount: 2,
    groups: [],
    hasMoreGroups: false,
    groupCount: 0,
    membershipInGroup: null,
    affiliation: null,
    can: { edit: false, message: false, block: true, unblock: false },
    isBot: false,
    ...overrides,
  } as UserProfile;
}

/** The card's own height estimate — see `CARD_HEIGHT_ESTIMATE`. */
const CARD_H_ESTIMATE = 260;

function renderPanel(userId: number, categoryId?: number) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProfileHoverCardPanel
        userId={userId}
        categoryId={categoryId}
        coords={{ top: 0, left: 0, maxHeight: CARD_H_ESTIMATE }}
        onMouseEnter={() => {}}
        onMouseLeave={() => {}}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  user.mockReset();
  userMessaging.mockClear();
});

/**
 * THE CARD IS ID-ADDRESSED, SO IT WORKS ON THE /api/v1 FEED
 *
 * It used to read `GET /theta/users/:username/profile`, and `username` is off
 * the v1 wire (O-21) — so on `/grupper/{slug}`, the one surface already
 * migrated, the card had been switched off entirely: no cover, no avatar, no
 * name, no MitID badge, no bio, no role badge, no "Medlem af gruppen siden",
 * no "Send besked", for every author and every viewer. Nothing forced that:
 * every caller has the id, and `GET /api/v1/users/{id}` carries every field
 * the panel renders.
 */
/**
 * OSO-507. The card is placed when it OPENS, before it has rendered, so the
 * side it goes on is decided from an assumed height (`CARD_HEIGHT_ESTIMATE`,
 * 260 — measured on stage). What matters is that the assumed box always lands
 * inside the viewport, whatever the trigger is doing.
 *
 * Until OSO-458 this only clamped horizontally, and a card hanging below the
 * fold was cosmetic because the card was mouse-only. That PR made it open on
 * focus and put a tabbable button inside it, so below the fold became a
 * control a keyboard user could reach and not see.
 */
describe("computeHoverCardPosition", () => {
  const CARD_W = 300;
  const CARD_H = 260;
  // jsdom's default window, stated rather than assumed.
  const VIEW_W = window.innerWidth;
  const VIEW_H = window.innerHeight;

  /** A trigger at a given place on screen, with the page scrolled or not. */
  function triggerAt(rect: { top: number; bottom: number; left: number; width?: number }) {
    const el = document.createElement("span");
    el.getBoundingClientRect = () =>
      ({ top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width ?? 60 }) as DOMRect;
    return el;
  }

  afterEach(() => {
    window.scrollX = 0;
    window.scrollY = 0;
  });

  it("sits below a trigger with room under it", () => {
    const { top } = computeHoverCardPosition(triggerAt({ top: 100, bottom: 120, left: 40 }));
    expect(top).toBeGreaterThan(120);
  });

  /**
   * OSO-516. The estimate decides the SIDE, not the height: a profile fuller
   * than the common one (badges, affiliation, three-line bio, both "siden"
   * lines — 330–390px on stage) must not get a scrollbar on a screen that has
   * room for it. The first cut of OSO-512 capped every card at the 260px
   * guess, 1080p desktops included.
   */
  it("does not cap a card below its natural height when the viewport has room", () => {
    const { maxHeight } = computeHoverCardPosition(triggerAt({ top: 100, bottom: 120, left: 40 }));
    expect(maxHeight).toBeGreaterThanOrEqual(390);
    expect(maxHeight).toBeLessThanOrEqual(VIEW_H);
  });

  it("flips above a trigger low in the viewport instead of going below the fold", () => {
    const el = triggerAt({ top: VIEW_H - 60, bottom: VIEW_H - 40, left: 40 });

    const { top } = computeHoverCardPosition(el);

    // The whole assumed card is on screen, and it is above the trigger.
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + CARD_H).toBeLessThanOrEqual(VIEW_H);
    expect(top).toBeLessThan(VIEW_H - 60);
  });

  /**
   * ON SCREEN MEANS THE WHOLE CARD, NOT ITS TOP EDGE (OSO-512).
   *
   * This test used to assert `top <= VIEW_H`, which is true of a card hanging
   * 152px below the fold — it measured the value the code happened to produce
   * rather than the property the name claims. The card is capped at
   * `maxHeight` and scrolls inside it, so the box that has to fit is
   * `top + maxHeight`, and that is what the clamp in `anchoredPosition` is
   * computed against.
   */
  it("keeps the card on screen even when neither side has room", () => {
    // A trigger taller than the viewport: both sides are cramped, and the old
    // code would have run straight off the bottom.
    const el = triggerAt({ top: -10, bottom: VIEW_H + 10, left: 40 });

    const { top, maxHeight } = computeHoverCardPosition(el);

    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + maxHeight).toBeLessThanOrEqual(VIEW_H);
  });

  /**
   * The case the old assertion could not see: a viewport short enough that
   * `maxHeight` lands BELOW the card's natural height. Measured before this
   * fix, an iOS viewport with the keyboard up (300px) put 100px of the card
   * off the bottom while the arithmetic said it fitted.
   */
  it("caps the card to the room it has on a short viewport", () => {
    const tall = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { value: 300, configurable: true });
    try {
      const { top, maxHeight } = computeHoverCardPosition(
        triggerAt({ top: 150, bottom: 170, left: 40 }),
      );
      expect(maxHeight).toBeLessThan(CARD_H_ESTIMATE);
      expect(top + maxHeight).toBeLessThanOrEqual(300);
    } finally {
      Object.defineProperty(window, "innerHeight", { value: tall, configurable: true });
    }
  });

  /**
   * The clamp is only true if the card OBEYS it. `computeHoverCardPosition`
   * returning `maxHeight` and the panel ignoring it is the state this bug was
   * in: the arithmetic fitted a box that was never rendered (OSO-512).
   */
  it("renders the card capped to the height it was placed for", () => {
    user.mockResolvedValue(makeProfile());
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ProfileHoverCardPanel
          userId={1}
          coords={{ top: 10, left: 10, maxHeight: 140 }}
          onMouseEnter={() => {}}
          onMouseLeave={() => {}}
        />
      </QueryClientProvider>,
    );
    const card = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(card.style.maxHeight).toBe("140px");
    // Capped without clipping: the overflow has somewhere to go.
    expect(card.style.overflowY).toBe("auto");
  });

  it("still clamps horizontally, against the card's width and not the trigger's", () => {
    const flushRight = computeHoverCardPosition(
      triggerAt({ top: 100, bottom: 120, left: VIEW_W - 20, width: 20 }),
    );
    expect(flushRight.left + CARD_W).toBeLessThanOrEqual(VIEW_W);

    const offLeft = computeHoverCardPosition(triggerAt({ top: 100, bottom: 120, left: -50 }));
    expect(offLeft.left).toBeGreaterThanOrEqual(0);
  });

  it("returns PAGE coordinates, so the card scrolls with its trigger", () => {
    const el = triggerAt({ top: 100, bottom: 120, left: 40 });
    const unscrolled = computeHoverCardPosition(el);

    window.scrollX = 500;
    window.scrollY = 1000;
    const scrolled = computeHoverCardPosition(el);

    // Same place on screen, 1000px further down the document.
    expect(scrolled.top - unscrolled.top).toBe(1000);
    expect(scrolled.left - unscrolled.left).toBe(500);
  });
});

describe("ProfileHoverCardPanel", () => {
  /**
   * A tooltip may not contain anything focusable, and this card carries a
   * "Send besked" button. `ui/Tooltip` is the genuine tooltip in this repo —
   * `pointer-events-none`, plain text — and the two were wearing one role.
   */
  it("is a dialog with a name, not a tooltip", async () => {
    user.mockResolvedValue(makeProfile({ name: "Asger" }));
    renderPanel(181);

    const card = await screen.findByRole("dialog");
    expect(screen.queryByRole("tooltip")).toBeNull();
    // Named before the profile arrives, and by the person once it has.
    expect(card.getAttribute("aria-label")).toBe("Profilkort");
    expect(await screen.findByText("Asger")).toBeDefined();
    expect(card.getAttribute("aria-label")).toBe("Profilkort for Asger");
  });

  it("reads GET /users/{id}, contextual to the group it was opened from", async () => {
    user.mockResolvedValue(
      makeProfile({
        mitIdVerifiedAt: "2025-05-05T00:00:00.000Z",
        membershipInGroup: {
          group: { id: 7, slug: "cykler", name: "Cykler" },
          role: "moderator",
          joinedAt: "2025-01-15T00:00:00.000Z",
        },
        affiliation: { id: 3, slug: "groenne", name: "Grønne Gårdlaug" },
      } as Partial<UserProfile>),
    );

    renderPanel(181, 7);

    expect(await screen.findByText("Asger")).toBeDefined();
    // `inGroup` takes a `{ref}` — id or slug — exactly as a path segment does.
    expect(user).toHaveBeenCalledWith(181, { inGroup: "7" });

    // Every field the panel draws, from the v1 names.
    expect(screen.getByText("Cykler og kaffe")).toBeDefined();
    expect(screen.getByText("Bekræftet person")).toBeDefined();
    expect(screen.getByText("Moderator")).toBeDefined();
    expect(screen.getByText(/Medlem af gruppen siden/)).toBeDefined();
    expect(screen.getByText("Grønne Gårdlaug")).toBeDefined();
  });

  it("falls back to the site-wide join date with no membership", async () => {
    user.mockResolvedValue(makeProfile());
    renderPanel(181);

    expect(await screen.findByText("Asger")).toBeDefined();
    // No `inGroup` at all rather than an undefined one.
    expect(user).toHaveBeenCalledWith(181, {});
    expect(screen.getByText(/^Medlem siden/)).toBeDefined();
    expect(screen.queryByText(/Medlem af gruppen siden/)).toBeNull();
  });

  /**
   * OSO-783: the month is Theta's, not the machine's — the same instant must
   * not read "august" here and "september" on the group's "Oprettet" line.
   * 22:30 UTC on 31 August is 00:30 on 1 September in Copenhagen.
   */
  it("reads the join month in Theta's zone, not the machine's", async () => {
    user.mockResolvedValue(makeProfile({ createdAt: "2026-08-31T22:30:00.000Z" }));
    renderPanel(181);

    expect(await screen.findByText("Medlem siden september 2026")).toBeDefined();
  });

  it("drops the line, rather than crashing, on a date it cannot read", async () => {
    user.mockResolvedValue(makeProfile({ createdAt: "ikke en dato" }));
    renderPanel(181);

    expect(await screen.findByText("Asger")).toBeDefined();
    expect(screen.queryByText(/Medlem siden/)).toBeNull();
  });

  /**
   * `can.message` is the server's own verdict — the same rule
   * `POST /conversations` enforces — so the button is drawn from the document
   * already fetched, and `GET /users/{id}/messaging` is only asked WHERE the
   * button should go.
   */
  it("badges a bot's name, not a person's", async () => {
    user.mockResolvedValue(makeProfile({ name: "VoresAI", isBot: true }));
    renderPanel(181);

    expect(await screen.findByText("VoresAI")).toBeDefined();
    expect(screen.getByTitle("Skrevet af en AI-bot, ikke en person")).toBeInTheDocument();
  });

  it("does not badge a person", async () => {
    user.mockResolvedValue(makeProfile({ name: "Asger", isBot: false }));
    renderPanel(181);

    expect(await screen.findByText("Asger")).toBeDefined();
    expect(screen.queryByTitle("Skrevet af en AI-bot, ikke en person")).toBeNull();
  });

  it("draws Send besked from can.message and resolves the thread by id", async () => {
    user.mockResolvedValue(
      makeProfile({ can: { edit: false, message: true, block: true, unblock: false } }),
    );
    renderPanel(181);

    expect(await screen.findByText("Send besked")).toBeDefined();
    expect(userMessaging).toHaveBeenCalledWith(181);
  });

  it("does not draw it when can.message is false for a reason that is not the person's setting", async () => {
    user.mockResolvedValue(makeProfile());
    userMessaging.mockResolvedValueOnce({ canMessage: false, reason: "no_shared_group", conversationId: null, isRequest: null });
    renderPanel(181);

    expect(await screen.findByText("Asger")).toBeDefined();
    await vi.waitFor(() => expect(userMessaging).toHaveBeenCalledWith(181));
    expect(screen.queryByText("Send besked")).toBeNull();
  });

  it("does not ask about a thread on your own card", async () => {
    user.mockResolvedValue(makeProfile({ can: { edit: true, message: false, block: false, unblock: false } }));
    renderPanel(181);

    expect(await screen.findByText("Asger")).toBeDefined();
    expect(userMessaging).not.toHaveBeenCalled();
  });

  /** OSO-1341, as on the profile page. */
  it("draws Send besked disabled, with the reason, when the person takes messages from shared groups only", async () => {
    user.mockResolvedValue(makeProfile());
    userMessaging.mockResolvedValueOnce({ canMessage: false, reason: "recipient_setting", conversationId: null, isRequest: null });
    renderPanel(181);

    const reason = await screen.findByText("Asger modtager kun beskeder fra sine kontakter og folk i fælles grupper.");
    const button = screen.getByRole("button", { name: "Send besked" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-describedby")).toBe(reason.id);
  });
});

describe("ProfileHoverCard", () => {
  function renderTrigger(userId: number | null) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <ProfileHoverCard userId={userId} categoryId={7}>
          <span>Asger</span>
        </ProfileHoverCard>
      </QueryClientProvider>,
    );
  }

  it("opens a card on hover for an author the feed knows only by id", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      user.mockResolvedValue(makeProfile({ bioText: "Cykler og kaffe" }));
      const { container } = renderTrigger(181);

      fireEvent.mouseEnter(container.querySelector("span.inline-flex")!);
      act(() => {
        vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY + 10);
      });

      expect(await screen.findByRole("dialog")).toBeDefined();
      expect(await screen.findByText("Cykler og kaffe")).toBeDefined();
      expect(user).toHaveBeenCalledWith(181, { inGroup: "7" });
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * A TAP IS NOT A HOVER (2026-12-03). A finger fires pointerdown, then the
   * compatibility mouseenter and focus; the card must not open on those.
   */
  it("stays shut when a finger taps the name", () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { container } = renderTrigger(181);
      const trigger = container.querySelector("span.inline-flex")!;

      fireEvent.pointerDown(trigger, { pointerType: "touch" });
      fireEvent.mouseEnter(trigger);
      fireEvent.focus(trigger.firstChild!);
      act(() => {
        vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY + 10);
      });

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(user).not.toHaveBeenCalled();

      // A mouse afterwards is a mouse again.
      user.mockResolvedValue(makeProfile());
      fireEvent.pointerDown(document.body, { pointerType: "mouse" });
      fireEvent.mouseLeave(trigger);
      fireEvent.mouseEnter(trigger);
      act(() => {
        vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY + 10);
      });
      expect(screen.queryByRole("dialog")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * Null is "there is nobody" — `author_id` is `ON DELETE SET NULL`, and an
   * anonymous post has no author id — not "we could not work out who".
   */
  it("renders the trigger bare, and fetches nothing, when there is no id", () => {
    renderTrigger(null);

    expect(screen.getByText("Asger")).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(user).not.toHaveBeenCalled();
  });

  /**
   * KEYBOARD (OSO-458)
   *
   * Two defects, both pre-existing and both made loud by OSO-397 putting this
   * card on a poll's voters (4 options × 10 votes = 40 triggers):
   *
   *   1. `onFocus` opened with no delay, so tabbing across a dense surface
   *      flashed a 300px card at every stop.
   *   2. The card is portalled to the end of `document.body`, so Tab ran past
   *      it and "Send besked" could only be clicked.
   */
  describe("keyboard", () => {
    function renderFocusable(canMessage: boolean) {
      user.mockResolvedValue(
        makeProfile({ can: { edit: false, message: canMessage, block: true, unblock: false } }),
      );
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = render(
        <QueryClientProvider client={qc}>
          <ProfileHoverCard userId={181} categoryId={7}>
            <a href="#asger">Asger</a>
          </ProfileHoverCard>
          <a href="#efter">Efter</a>
        </QueryClientProvider>,
      );
      return view;
    }

    it("does not open while focus only passes through", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        renderFocusable(true);
        const link = screen.getByText("Asger");

        fireEvent.focusIn(link);
        // A tab-through: focus leaves again well before the open delay.
        act(() => {
          vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY / 4);
        });
        fireEvent.focusOut(link, { relatedTarget: screen.getByText("Efter") });
        act(() => {
          vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY * 2);
        });

        expect(screen.queryByRole("dialog")).toBeNull();
        expect(user).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("opens once focus rests, and hands Tab to the card's button", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        renderFocusable(true);
        const link = screen.getByText("Asger");
        link.focus();

        fireEvent.focusIn(link);
        act(() => {
          vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY + 10);
        });
        expect(await screen.findByRole("dialog")).toBeDefined();

        const button = await screen.findByRole("button", { name: /Send besked/ });

        // Tab from the trigger goes INTO the card, which the portal's place in
        // the document would otherwise make impossible.
        fireEvent.keyDown(link, { key: "Tab" });
        expect(document.activeElement).toBe(button);

        // Moving in is not moving away: the card must not close behind us.
        fireEvent.focusOut(link, { relatedTarget: button });
        act(() => {
          vi.advanceTimersByTime(1000);
        });
        expect(screen.queryByRole("dialog")).not.toBeNull();

        // Shift+Tab hands focus back to where it came from. The event is
        // dispatched INSIDE the portal, and reaches the trigger's handler
        // because React bubbles through its own tree.
        fireEvent.keyDown(button, { key: "Tab", shiftKey: true });
        expect(document.activeElement).toBe(link);
      } finally {
        vi.useRealTimers();
      }
    });

    it("leaves Tab alone when the card holds nothing focusable", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        // `can.message` false — no button, so there is nothing to hand off to
        // and the tab order must not be interfered with.
        renderFocusable(false);
        const link = screen.getByText("Asger");
        link.focus();

        fireEvent.focusIn(link);
        act(() => {
          vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY + 10);
        });
        expect(await screen.findByRole("dialog")).toBeDefined();

        const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
        link.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(link);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

/**
 * SOMEBODY WHO IS NO LONGER THERE — OSO-620
 *
 * A mention is linkified at WRITE time and stored in `body_html`, so deleting
 * an account leaves a live-looking link behind in every post that named them.
 * Hovering it used to do nothing at all, and the click reached a 404.
 *
 * A 404 from `GET /users/{id}` is deliberately ONE answer for four cases (D7),
 * so the card must say the same thing for all of them and must not hint at
 * which it got.
 */
/**
 * OSO-695: the profile behind the card is signed-in only, and a signed-out
 * reader hovers real triggers — every author name in a public event's
 * discussion is one. The card must answer like the other people-surfaces
 * ("Log ind for at se …"), not skeleton-then-vanish, which is what the bare
 * `if (isError) return null` gave them.
 */
describe("a signed-out reader's hover", () => {
  it("asks them to log in, in the card's own frame, instead of vanishing", async () => {
    user.mockRejectedValue(
      new ThetaError({
        code: "unauthenticated",
        message: "Du skal være logget ind.",
        status: 401,
      }),
    );
    const { container } = renderPanel(181);

    const link = await screen.findByRole("link", { name: "Log ind" });
    expect(link.getAttribute("href")).toBe("/login/log-ind?redirect=%2Fbegivenheder%2F3");
    expect(screen.getByText(/for at se profilen/)).toBeDefined();
    // Positioned like every other return path — not a block at the page foot.
    const panel = container.firstElementChild as HTMLElement;
    expect(panel.style.position).toBe("absolute");
  });
});

describe("a mention of an account that is gone", () => {
  function notFound() {
    return new ThetaError({
      code: "notFound",
      message: "Blev ikke fundet.",
      status: 404,
    });
  }

  /**
   * Both callers portal this card into `document.body`. Without the positioning
   * every other return path carries it renders as a block at the foot of the
   * page — which from the outside is indistinguishable from the "hover does
   * nothing" this change is fixing, and is exactly what the first cut shipped.
   */
  it("is positioned beside the mention, not dropped at the end of the page", async () => {
    user.mockRejectedValue(notFound());
    const { container } = renderPanel(404404);
    await screen.findByText("Denne bruger findes ikke længere");

    const panel = container.firstElementChild as HTMLElement;
    expect(panel.style.position).toBe("absolute");
    expect(panel.style.width).not.toBe("");
  });

  it("says so, instead of rendering nothing", async () => {
    user.mockRejectedValue(notFound());
    renderPanel(404404);

    expect(
      await screen.findByText("Denne bruger findes ikke længere"),
    ).toBeVisible();
  });

  it("does not name which of the four cases it was", async () => {
    user.mockRejectedValue(notFound());
    renderPanel(404404);
    await screen.findByText("Denne bruger findes ikke længere");

    const text = document.body.textContent ?? "";
    for (const leak of ["slettet konto", "deaktiveret", "invitation", "spærret"]) {
      expect(text.toLowerCase()).not.toContain(leak);
    }
  });

  it("tells the caller, so the anchor can stop being a link", async () => {
    user.mockRejectedValue(notFound());
    const onMissing = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ProfileHoverCardPanel
          userId={404404}
          coords={{ top: 0, left: 0, maxHeight: CARD_H_ESTIMATE }}
          onMouseEnter={() => {}}
          onMouseLeave={() => {}}
          onMissing={onMissing}
        />
      </QueryClientProvider>,
    );

    await screen.findByText("Denne bruger findes ikke længere");
    expect(onMissing).toHaveBeenCalledWith(404404);
  });
});
