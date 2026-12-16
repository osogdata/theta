import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";

/**
 * The header's desktop search field is for signed-in visitors only (OSO-498).
 *
 * It sat OUTSIDE the `{user && …}` branch that guards everything else on the
 * right, so a logged-out visitor was offered a field that `GET /search` — which
 * answers for the viewer — could not fill. The mobile search icon was inside
 * that branch all along, which is why only the desktop one was wrong.
 */

const currentUser = vi.hoisted(() => ({ value: null as unknown, loading: false }));
const notifRows = vi.hoisted(() => ({ value: [] as unknown[] }));
const markReadSpy = vi.hoisted(() => vi.fn());
const searchHits = vi.hoisted(() => ({ value: [] as unknown[] }));
const searchArgs = vi.hoisted(() => ({ value: [] as unknown[] }));
const pushSpy = vi.hoisted(() => vi.fn());
const markUnreadSpy = vi.hoisted(() => vi.fn());
const useNotificationsMock = vi.hoisted(() =>
  vi.fn<(options?: { enabled?: boolean }) => { data: undefined }>(() => ({
    data: undefined,
  })),
);

const myGroups = vi.hoisted(() => ({
  value: [] as { id: number; slug: string; name: string; coverImageUrl: string | null; unreadCount: number }[],
}));
const useMyGroupsMock = vi.hoisted(() =>
  vi.fn<(options?: { enabled?: boolean }) => unknown>(() => ({ data: [], isLoading: false })),
);

const pathname = vi.hoisted(() => ({ value: "/" }));
/** The group the cache holds (`useCachedGroup`), by the ref it was asked for. */
const groupDocs = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/hooks/useKnownGroup", () => ({
  useCachedGroup: (ref: string) => groupDocs.value[ref] ?? null,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => pathname.value,
  useRouter: () => ({ push: pushSpy, replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

/** `GET /me` itself, for what only it says: whether you may invite (OSO-1015). */
const me = vi.hoisted(() => ({ value: null as null | { can: { invite: boolean } } }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: currentUser.value, isLoading: currentUser.loading }),
  useMe: () => ({ data: me.value }),
}));

vi.mock("@/lib/hooks/useMyGroups", () => ({
  useMyGroups: (options?: { enabled?: boolean }) => {
    useMyGroupsMock(options);
    return { data: myGroups.value, isLoading: false };
  },
}));

const searchFailure = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@/lib/hooks/useSiteSearch", () => ({
  useSiteSearch: (...args: unknown[]) => {
    searchArgs.value = args;
    return { results: searchHits.value, failure: searchFailure.value };
  },
}));

const counts = vi.hoisted(() => ({ notifications: 0, messages: 0 }));
vi.mock("@/lib/hooks/useNotifications", () => ({
  useNotifications: useNotificationsMock,
  useUnreadNotificationCount: () => counts.notifications,
  useMarkNotificationRead: () => markReadSpy,
  useMarkNotificationUnread: () => markUnreadSpy,
  useMarkAllNotificationsRead: () => ({ mutate: vi.fn() }),
  useDeleteNotification: () => vi.fn(),
  notificationsOf: () => notifRows.value,
  notificationsKey: ["v1", "notifications"],
  bellUnreadKey: ["v1", "notifications", "unread", "bell"],
}));
vi.mock("@/lib/hooks/useNotificationMutes", () => ({
  useNotificationMuteOptions: () => ({ isLoading: true }),
  offersAny: () => true,
}));

const trimmed = vi.hoisted(() => vi.fn());
vi.mock("@/lib/hooks/useTrimPagesOnClose", () => ({
  useTrimPagesOnClose: (...args: unknown[]) => trimmed(...args),
}));

vi.mock("@/lib/hooks/useConversations", () => ({
  useUnreadMessageCount: () => counts.messages,
}));

/**
 * THE DRAWER HOLDS THE SIDE MENU, which `SideMenu.test.tsx` tests on its own;
 * here it is a stand-in that says which variant it was asked for and has one
 * link and one button, so the drawer's own behaviour around it can be seen.
 */
const sideMenuMounts = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/components/SideMenu", () => ({
  SideMenu: ({ variant, onLeave }: { variant?: string; onLeave?: () => void }) => {
    sideMenuMounts.count += 1;
    return (
      <nav aria-label="Hovedmenu" data-variant={variant}>
        <a href="#havegruppen">
          Havegruppen <button type="button">Admin</button>
        </a>
        <button type="button" onClick={() => onLeave?.()}>
          Feedback
        </button>
        <button type="button">Ændr rækkefølgen</button>
      </nav>
    );
  },
}));

vi.mock("@/components/MessagesDropdown", () => ({
  MessagesDropdown: () => null,
}));

const feedback = vi.hoisted(() => ({ available: false, open: vi.fn() }));
vi.mock("@/components/FeedbackButton", () => ({
  FEEDBACK_GLYPH: null,
  useFeedback: () => ({ openFeedback: feedback.open, feedbackAvailable: feedback.available }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn(), clear: vi.fn(), cancelQueries: vi.fn(), removeQueries: vi.fn() }),
}));

const { SiteHeader } = await import("../SiteHeader");

const searchBox = () => document.querySelector('input[type="search"]');

describe("SiteHeader search field", () => {
  it("offers no search field to a logged-out visitor", () => {
    currentUser.value = null;
    render(<SiteHeader />);

    expect(searchBox()).toBeNull();
  });

  it("offers it to someone signed in", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    render(<SiteHeader />);

    expect(searchBox()).not.toBeNull();
    expect(screen.getByPlaceholderText("Søg i grupper, opslag, begivenheder og personer")).toBeDefined();
  });

  it("asks for a few of each kind, not one mixed top twenty", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    render(<SiteHeader />);

    expect(searchArgs.value[1]).toBeUndefined();
    expect(searchArgs.value[2]).toEqual({ perType: 4, people: true });
  });

  it("is already there, disabled, while the session loads", () => {
    currentUser.value = null;
    currentUser.loading = true;
    try {
      render(<SiteHeader />);
      expect((searchBox() as HTMLInputElement | null)?.disabled).toBe(true);
    } finally {
      currentUser.loading = false;
    }
  });
});

/**
 * "SØG I {GRUPPE}" (OSO-1282): on a group's pages the field searches that
 * group, with a pill in front of it; its × or Backspace in the empty field
 * makes the search global again.
 */
describe("SiteHeader search inside a group", () => {
  const member = { status: "active" };
  afterEach(() => {
    pathname.value = "/";
    groupDocs.value = {};
  });
  function onGroupPage(path = "/grupper/strik/opslag/7", viewerMembership: unknown = member) {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    pathname.value = path;
    groupDocs.value = { strik: { id: 42, slug: "strik", name: "Strikkeklubben", viewerMembership } };
    return render(<SiteHeader />);
  }

  it("searches only the group, says so in a pill and in the field's name", () => {
    onGroupPage();
    expect(searchArgs.value[2]).toEqual({ perType: 4, inGroup: 42, people: true });
    expect(screen.getByText("Søg i Strikkeklubben")).toBeDefined();
    expect(screen.getByRole("combobox", { name: "Søg i Strikkeklubben" })).toBeDefined();
    // The phone's magnifier opens /soeg in the same group.
    expect(screen.getByTitle("Søg i Strikkeklubben").getAttribute("href")).toBe("/soeg?gruppe=42");
  });

  it("carries the group to /soeg", () => {
    onGroupPage();
    // Any row will do: the link under the rows is what is looked at.
    searchHits.value = [
      { resultType: "group", id: 1, title: "Opskrift", permalink: "/grupper/a", privacyLevel: "public_group", createdAt: "2026-09-01T10:00:00Z" },
    ];
    try {
      fireEvent.change(searchBox() as HTMLInputElement, { target: { value: "sokker" } });
      expect(screen.getByRole("link", { name: "Vis alle resultater" }).getAttribute("href")).toBe("/soeg?q=sokker&gruppe=42");
    } finally {
      searchHits.value = [];
    }
  });

  it("searches everywhere again when the × is pressed, and keeps the focus in the field", () => {
    onGroupPage();
    fireEvent.click(screen.getByRole("button", { name: "Fjern afgrænsningen til Strikkeklubben" }));
    expect(screen.queryByText("Søg i Strikkeklubben")).toBeNull();
    expect(searchArgs.value[2]).toEqual({ perType: 4, people: true });
    expect(document.activeElement).toBe(searchBox());
  });

  it("lets Backspace in the empty field remove the pill, and only there", () => {
    onGroupPage();
    const box = searchBox() as HTMLInputElement;
    fireEvent.change(box, { target: { value: "s" } });
    fireEvent.keyDown(box, { key: "Backspace" });
    expect(screen.getByText("Søg i Strikkeklubben")).toBeDefined();
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.keyDown(box, { key: "Backspace" });
    expect(screen.queryByText("Søg i Strikkeklubben")).toBeNull();
  });

  it("offers no pill to someone who is not a member, nor off the group's pages", () => {
    onGroupPage("/grupper/strik", null).unmount();
    expect(screen.queryByText("Søg i Strikkeklubben")).toBeNull();
    onGroupPage("/feed");
    expect(screen.queryByText("Søg i Strikkeklubben")).toBeNull();
    expect(searchArgs.value[2]).toEqual({ perType: 4, people: true });
  });
});

/**
 * OSO-739. The suggestions are a combobox: focus stays in the field, the
 * arrows move a highlight a screen reader hears through
 * `aria-activedescendant`, Enter follows it and Escape closes the list.
 */
describe("SiteHeader search — no answer and no match", () => {
  afterEach(() => {
    searchHits.value = [];
    searchFailure.value = null;
  });

  it("says nothing matched, when nothing did", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    render(<SiteHeader />);
    fireEvent.change(searchBox() as HTMLInputElement, { target: { value: "qq" } });
    expect(screen.getByText(/Ingen resultater for/)).toBeDefined();
  });

  it("says the search failed rather than that nothing matched", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    searchFailure.value = new Error("boom");
    render(<SiteHeader />);
    fireEvent.change(searchBox() as HTMLInputElement, { target: { value: "x" } });
    expect(screen.getByText("Noget gik galt, og vi ved ikke hvorfor. Vi beklager.")).toBeDefined();
    expect(screen.queryByText(/Ingen resultater/)).toBeNull();
  });
});

describe("SiteHeader search suggestions by keyboard", () => {
  const hits = ["a", "b", "c"].map((s, i) => ({
    resultType: "group",
    id: i + 1,
    title: `Gruppe ${s}`,
    permalink: `/grupper/${s}`,
    privacyLevel: "public_group",
    createdAt: "2026-09-01T10:00:00Z",
  }));

  function open() {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    searchHits.value = hits;
    render(<SiteHeader />);
    const box = searchBox() as HTMLInputElement;
    fireEvent.change(box, { target: { value: "gr" } });
    return box;
  }
  const active = (box: HTMLElement) => box.getAttribute("aria-activedescendant");
  const selected = () =>
    screen.getAllByRole("option").map((o) => o.getAttribute("aria-selected"));

  afterEach(() => {
    searchHits.value = [];
    pushSpy.mockClear();
  });

  it("moves the highlight with the arrows, wrapping at both ends", () => {
    const box = open();
    expect(box.getAttribute("role")).toBe("combobox");
    expect(active(box)).toBeNull();

    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(active(box)).toBe(screen.getAllByRole("option")[0].id);
    expect(selected()).toEqual(["true", "false", "false"]);

    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(selected()).toEqual(["false", "false", "true"]);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(selected()).toEqual(["true", "false", "false"]);
  });

  it("starts from the last row when Up is the first key", () => {
    const box = open();
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(selected()).toEqual(["false", "false", "true"]);
  });

  it("follows the highlighted result on Enter and closes", () => {
    const box = open();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(pushSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(pushSpy).toHaveBeenCalledWith("/grupper/b");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box.value).toBe("");
  });

  it("ranks the people in among the rest, with the groups you share, and the highlight runs straight through (OSO-1427)", () => {
    const person = (id: number, name: string, shared: { groups: { id: number; slug: string; name: string }[]; total: number } | null) => ({
      resultType: "user",
      id,
      title: name,
      user: { id, name, avatar: { small: "", medium: "", large: "" }, isBot: false },
      sharedGroups: shared,
      permalink: `/profil/${id}`,
    });
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    searchHits.value = [
      person(7, "Asger Sand", { groups: [{ id: 1, slug: "1", name: "Dagens Fugl" }, { id: 2, slug: "2", name: "Hestebønner" }], total: 2 }),
      hits[0],
      person(8, "Asta Holm", null),
    ];
    render(<SiteHeader />);
    const box = searchBox() as HTMLInputElement;
    fireEvent.change(box, { target: { value: "as" } });

    // The server's one rank order, with no block of their own.
    expect(screen.queryByRole("group", { name: "Personer" })).toBeNull();
    const rows = screen.getAllByRole("option");
    expect(rows.map((r) => r.getAttribute("href"))).toEqual(["/profil/7", hits[0]!.permalink, "/profil/8"]);
    expect(rows[0]!.textContent).toContain("2 fælles grupper");
    expect(rows[0]!.textContent).toContain("Dagens Fugl, Hestebønner");
    expect(rows[2]!.textContent).toContain("Person");

    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(selected()).toEqual(["false", "false", "true"]);
  });

  it("ends with a link to every result on /soeg for the typed term", () => {
    open();
    const link = screen.getByRole("link", { name: "Vis alle resultater" });
    expect(link.getAttribute("href")).toBe("/soeg?q=gr");
    expect(screen.getByRole("listbox").contains(link)).toBe(false);
  });

  it("closes on Escape, and Down brings the list back", () => {
    const box = open();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box.getAttribute("aria-expanded")).toBe("false");

    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeDefined();
  });

  /** The cache hands the same term back as the same list; the highlight must not survive. */
  it("drops the highlight on Escape and on typing, even when the list comes back unchanged", () => {
    const box = open();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Escape" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(active(box)).toBeNull();

    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.change(box, { target: { value: "gru" } });
    fireEvent.change(box, { target: { value: "gr" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(pushSpy).not.toHaveBeenCalled();
    expect(selected()).toEqual(["false", "false", "false"]);
  });

  it("opens the highlighted result in a new tab on Ctrl/Cmd+Enter", () => {
    const open_ = vi.spyOn(window, "open").mockReturnValue(null);
    const box = open();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    expect(open_).toHaveBeenCalledWith("/grupper/a", "_blank");
    expect(pushSpy).not.toHaveBeenCalled();
    open_.mockRestore();
  });

  it("moves the highlight to the row under the pointer", () => {
    const box = open();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.mouseEnter(screen.getAllByRole("option")[2]);
    expect(selected()).toEqual(["false", "false", "true"]);
  });

  it("ignores keys that finish an IME composition", () => {
    const box = open();
    fireEvent.keyDown(box, { key: "ArrowDown", keyCode: 229 });
    expect(active(box)).toBeNull();
  });

  it("drops the highlight when the results change", () => {
    const box = open();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    searchHits.value = hits.slice(1);
    fireEvent.change(box, { target: { value: "gru" } });
    expect(active(box)).toBeNull();
    expect(selected()).toEqual(["false", "false"]);
  });
});

/**
 * OSO-575. The header is on `/login`, `/om` and the open invite link — every
 * page a signed-out visitor can reach — and `GET /notifications` is the one
 * read with no anonymous answer: it 401s, and the hook asked again five
 * seconds later for as long as the tab was open.
 */
describe("SiteHeader notification polling", () => {
  it("does not ask for notifications when nobody is signed in", () => {
    currentUser.value = null;
    useNotificationsMock.mockClear();
    render(<SiteHeader />);

    expect(useNotificationsMock).toHaveBeenCalledWith({ enabled: false });
  });

  it("asks for them when somebody is", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    useNotificationsMock.mockClear();
    render(<SiteHeader />);

    expect(useNotificationsMock).toHaveBeenCalledWith({ enabled: true });
  });
});

describe("SiteHeader bell dropdown", () => {
  const row = (isRead: boolean) => ({
    id: 5,
    groupedIds: [5],
    isRead,
    unreadCount: isRead ? 0 : 1,
    can: { markRead: !isRead },
    href: "/grupper/x/opslag/1",
    text: "Ida svarede dig",
    excerpt: null,
    createdAt: "2026-09-28T10:00:00Z",
    actor: null,
    otherActors: [],
  });

  it("marks an unread row with the dot and a bold time line, and no envelope", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    notifRows.value = [row(false)];
    render(<SiteHeader />);

    fireEvent.click(screen.getAllByTitle("Notifikationer").find((el) => el.tagName === "BUTTON")!);
    expect(screen.getByRole("img", { name: "Ulæst" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Markér som læst" })).toBeNull();
    expect(screen.getByText("Ida svarede dig").parentElement!.querySelector("time")!.parentElement!.className).toContain("font-semibold");
    notifRows.value = [];
  });

  it("shows every loaded row, not ten, and gives the shared list its pages back on closing (OSO-1448)", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    notifRows.value = Array.from({ length: 12 }, (_, i) => ({ ...row(true), id: i + 1, text: `Række ${i + 1}` }));
    render(<SiteHeader />);
    expect(trimmed).toHaveBeenLastCalledWith(false, ["v1", "notifications"]);

    const bell = screen.getAllByTitle("Notifikationer").find((el) => el.tagName === "BUTTON")!;
    fireEvent.click(bell);
    expect(screen.getByText("Række 12")).toBeDefined();
    expect(trimmed).toHaveBeenLastCalledWith(true, ["v1", "notifications"]);
    fireEvent.click(bell);
    expect(trimmed).toHaveBeenLastCalledWith(false, ["v1", "notifications"]);
    notifRows.value = [];
  });

  it("lists the unread rows first, and keeps a row in place when it is read while open", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    notifRows.value = [
      { ...row(true), id: 3, groupedIds: [3], text: "Nyest, læst" },
      { ...row(false), id: 2, groupedIds: [2], text: "Ældre, ulæst" },
    ];
    const { rerender } = render(<SiteHeader />);

    fireEvent.click(screen.getAllByTitle("Notifikationer").find((el) => el.tagName === "BUTTON")!);
    const order = () => [...document.querySelectorAll("[data-notification-list] a")].map((a) => a.textContent);
    expect(order()[0]).toContain("Ældre, ulæst");
    expect(order()[1]).toContain("Nyest, læst");

    notifRows.value = [
      { ...row(true), id: 3, groupedIds: [3], text: "Nyest, læst" },
      { ...row(true), id: 2, groupedIds: [2], text: "Ældre, ulæst" },
    ];
    rerender(<SiteHeader />);
    expect(order()[0]).toContain("Ældre, ulæst");
    notifRows.value = [];
  });

  /** OSO-1640: in place, and the dropdown stays open; only "Vis mig mindre som dette" leaves it. */
  it("a row's ⋯ acts in place and leaves the dropdown open; Escape closes the ⋯ alone", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    notifRows.value = [row(true)];
    markUnreadSpy.mockClear();
    render(<SiteHeader />);

    fireEvent.click(screen.getAllByTitle("Notifikationer").find((el) => el.tagName === "BUTTON")!);
    const trigger = screen.getByRole("button", { name: "Handlinger for notifikationen: Ida svarede dig" });
    fireEvent.click(trigger);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByText("Ida svarede dig")).toBeDefined();

    fireEvent.click(trigger);
    const item = screen.getByRole("menuitem", { name: "Markér som ulæst" });
    fireEvent.mouseDown(item);
    fireEvent.click(item);
    expect(markUnreadSpy).toHaveBeenCalledWith(5, [5]);
    expect(screen.getByText("Ida svarede dig")).toBeDefined();
    notifRows.value = [];
  });

  it("Vis mig mindre som dette closes the dropdown and opens its dialog", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    notifRows.value = [{ ...row(true), can: { markRead: false, delete: true, muteOptions: true } }];
    render(<SiteHeader />);

    fireEvent.click(screen.getAllByTitle("Notifikationer").find((el) => el.tagName === "BUTTON")!);
    fireEvent.click(screen.getByRole("button", { name: "Handlinger for notifikationen: Ida svarede dig" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Vis mig mindre som dette" }));
    expect(screen.queryByText("Ida svarede dig")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Vis mig mindre som dette" })).toBeDefined();
    notifRows.value = [];
  });

  it("shows a read row with neither dot, envelope nor bold", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    notifRows.value = [row(true)];
    render(<SiteHeader />);

    fireEvent.click(screen.getAllByTitle("Notifikationer").find((el) => el.tagName === "BUTTON")!);
    expect(screen.queryByRole("img", { name: "Ulæst" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Markér som ulæst" })).toBeNull();
    expect(screen.getByText("Ida svarede dig").parentElement!.querySelector("time")!.parentElement!.className).not.toContain("font-semibold");
    notifRows.value = [];
  });
});

/**
 * Under `lg` the group sidebar is `hidden`, so before this the hamburger led
 * only to `/grupper` — discovery — and a member could not reach a group they
 * had already joined.
 */
describe("SiteHeader mobile group list", () => {
  const ida = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
  const group = (id: number, name: string, slug: string) => ({
    id,
    name,
    slug,
    coverImageUrl: null,
    unreadCount: 0,
  });

  function openDrawer() {
    fireEvent.click(screen.getByLabelText("Menu"));
  }

  it("holds the side menu, in its drawer form", () => {
    currentUser.value = ida;
    render(<SiteHeader />);
    openDrawer();

    expect(
      screen.getByRole("navigation", { name: "Hovedmenu" }).getAttribute("data-variant"),
    ).toBe("drawer");
    expect(screen.queryByText("Mine grupper")).toBeNull();
    expect(screen.queryByText("Opret gruppe")).toBeNull();
  });

  it("asks for nothing until the drawer is open", () => {
    currentUser.value = ida;
    sideMenuMounts.count = 0;
    render(<SiteHeader />);

    expect(sideMenuMounts.count).toBe(0);
    openDrawer();
    expect(sideMenuMounts.count).toBeGreaterThan(0);
  });
});

/**
 * OSO-637. The avatar button opened its dropdown from `onMouseEnter` alone —
 * no `onClick`, no key handler, no ARIA. On desktop that menu is the ONLY
 * route to Profil, Indstillinger, Om Theta, Admin and Log ud, so a reader
 * without a mouse could reach none of the five. Its accessible name was "S",
 * the letter avatar's initial.
 *
 * Click is now the only opener, matching messages and notifications.
 */
describe("SiteHeader user menu", () => {
  const ida = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
  const trigger = () => screen.getByRole("button", { name: "Din konto og indstillinger" });

  it("opens and closes on the trigger, and says which it is", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Profil")).toBeNull();

    fireEvent.click(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Profil")).toBeDefined();
    expect(screen.getByText("Log ud")).toBeDefined();

    fireEvent.click(trigger());
    expect(screen.queryByText("Profil")).toBeNull();
  });

  it("does not open on hover — click only, like the bell", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    fireEvent.mouseEnter(trigger().parentElement!);
    fireEvent.mouseOver(trigger());
    expect(screen.queryByText("Profil")).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("on a phone, links the avatar straight to your profile", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    const link = screen.getByRole("link", { name: "Profil" });
    expect(link.getAttribute("href")).toBe("/profil/1");
    expect(link.className).toContain("lg:hidden");
    expect(trigger().parentElement!.className).toContain("hidden lg:block");
  });

  it("no longer lists Beskeder in the menu", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    fireEvent.click(trigger());
    const menu = document.getElementById("brugermenu")!;
    expect(menu.textContent).toContain("Indstillinger");
    expect(menu.textContent).not.toContain("Beskeder");
  });

  it("gives an admin Admin in the menu, and no shield in the header (OSO-1014)", () => {
    currentUser.value = { ...ida, admin: true };
    render(<SiteHeader />);

    expect(document.querySelector('a[href="/admin"]')).toBeNull();

    fireEvent.click(trigger());
    const row = document.getElementById("brugermenu")!.querySelector('a[href="/admin"]')!;
    expect(row.textContent).toBe("Administration af Theta");
  });

  it("lists Om Theta for everyone, and no Admin for a non-admin (OSO-1014)", () => {
    currentUser.value = ida;
    feedback.available = true;
    render(<SiteHeader />);

    fireEvent.click(trigger());
    const menu = document.getElementById("brugermenu")!;
    expect(menu.querySelector('a[href="/om"]')!.textContent).toBe("Om Theta");
    expect(menu.querySelector('a[href="/admin"]')).toBeNull();
    // Giv feedback is the header's bulb, not a row here.
    expect(within(menu).queryByRole("button", { name: "Giv feedback" })).toBeNull();
    feedback.available = false;
  });

  it("puts Feedback in the header on a computer and floating on a phone, each a menu of Ofte stillede spørgsmål, then Giv feedback", () => {
    currentUser.value = ida;
    feedback.available = true;
    feedback.open.mockClear();
    render(<SiteHeader />);

    const [inHeader, floating] = screen.getAllByRole("button", { name: "Feedback" });
    // First in the header's row, from a computer's width up …
    expect(inHeader.closest("header")).not.toBeNull();
    expect(inHeader.parentElement!.className).toContain("hidden lg:block");
    // … and at the bottom right of a phone, out of the header (which slides
    // away on scroll), giving way to a page's own bar at the bottom.
    expect(floating.closest("header")).toBeNull();
    expect(floating.parentElement!.className).toContain("lg:hidden");
    expect(floating.parentElement!.className).toContain("fixed");
    expect(floating.parentElement!.className).toContain("[body:has([data-bottom-bar])_&]:hidden");

    for (const [bulb, id] of [[inHeader, "feedbackmenu"], [floating, "feedbackmenu-flydende"]] as const) {
      expect(bulb).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(bulb);
      expect(bulb).toHaveAttribute("aria-expanded", "true");
      const menu = document.getElementById(id)!;
      expect(within(menu).queryByRole("heading")).toBeNull();
      const rows = menu.querySelectorAll("a, button");
      expect(rows[0].getAttribute("href")).toBe("/om/greatest-feedback");
      expect(rows[0].textContent).toBe("Ofte stillede spørgsmål");
      expect(rows[1].textContent).toBe("Giv feedback");
      fireEvent.click(within(menu).getByRole("button", { name: "Giv feedback" }));
      expect(document.getElementById(id)).toBeNull();
    }
    expect(feedback.open).toHaveBeenCalledTimes(2);
    feedback.available = false;
  });

  it("offers Inviter en ven only to a member who may invite (OSO-1015)", () => {
    currentUser.value = ida;
    me.value = { can: { invite: false } };
    const { unmount } = render(<SiteHeader />);
    fireEvent.click(trigger());
    expect(document.querySelector('#brugermenu a[href="/inviter"]')).toBeNull();
    unmount();

    me.value = { can: { invite: true } };
    render(<SiteHeader />);
    fireEvent.click(trigger());
    expect(document.querySelector('#brugermenu a[href="/inviter"]')!.textContent).toBe("Inviter en ven");
    me.value = null;
  });

  it("has no separate house button — the logo is Home", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    expect(screen.queryByTitle("Hjem")).toBeNull();
    const logo = screen.getByAltText("Theta").closest("a")!;
    expect(logo.getAttribute("href")).toBe("/feed");
    // On a phone too — beside the burger, in the icons' 40px box.
    expect(logo.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(logo.previousElementSibling).toBe(screen.getByRole("button", { name: "Menu" }));
  });

  it("points at the panel it controls", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    fireEvent.click(trigger());
    const controls = trigger().getAttribute("aria-controls");
    expect(controls).toBe("brugermenu");
    expect(document.getElementById(controls!)).not.toBeNull();
  });

  /**
   * The focus half is the point. Closing alone would return a keyboard reader
   * to the top of the document, which is the same walk the skip link (OSO-635)
   * exists to spare them.
   */
  it("closes on Escape and hands focus back to the trigger", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    fireEvent.click(trigger());
    expect(screen.getByText("Profil")).toBeDefined();

    fireEvent.keyDown(screen.getByText("Profil"), { key: "Escape" });

    expect(screen.queryByText("Profil")).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });
});

/**
 * OSO-638. The drawer is the primary navigation on a phone and was an overlay
 * with no keyboard contract: focus stayed on the hamburger OUTSIDE it, Tab
 * walked into the page behind the backdrop, Escape did nothing, and the `nav`
 * announced itself as nothing at all. The only dismissal was a tap on the
 * backdrop `div`.
 */
describe("SiteHeader mobile drawer", () => {
  const ida = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
  // Both the trigger and the drawer are named "Menu" — one opens the other —
  // so these must be asked for by role, not by label alone.
  const hamburger = () => screen.getByRole("button", { name: "Menu" });
  const drawer = () => screen.getByRole("dialog", { name: "Menu" });

  it("announces itself as a named modal", () => {
    currentUser.value = ida;
    myGroups.value = [];
    render(<SiteHeader />);

    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();

    fireEvent.click(hamburger());

    expect(drawer().getAttribute("aria-modal")).toBe("true");
  });

  it("moves focus into the drawer, not onto the trigger behind it", () => {
    currentUser.value = ida;
    myGroups.value = [];
    render(<SiteHeader />);

    fireEvent.click(hamburger());

    expect(drawer().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(hamburger());
  });

  it("closes on Escape and hands focus back to the hamburger", () => {
    currentUser.value = ida;
    myGroups.value = [];
    render(<SiteHeader />);

    // Focused first, because that is what opening it actually looks like — a
    // real click focuses the button and Enter obviously does. `fireEvent.click`
    // alone does not, and the hook restores focus to whatever HELD it when the
    // drawer opened; with nothing focused that is `document.body`, which is
    // correct behaviour for an impossible situation.
    hamburger().focus();
    fireEvent.click(hamburger());
    expect(screen.queryByRole("dialog", { name: "Menu" })).not.toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
    expect(document.activeElement).toBe(hamburger());
  });

  /**
   * The half that made Tab useless before: the drawer is `fixed` over the
   * page, so every stop in the header behind it was still reachable.
   */
  it("keeps Tab inside the drawer", () => {
    currentUser.value = ida;
    myGroups.value = [];
    render(<SiteHeader />);

    fireEvent.click(hamburger());
    const panel = drawer();

    // Land on the last stop inside, then Tab: the trap must wrap to the first
    // rather than let focus out into the header.
    const stops = panel.querySelectorAll<HTMLElement>("a[href], button:not([disabled])");
    stops[stops.length - 1].focus();
    fireEvent.keyDown(document, { key: "Tab" });

    expect(panel.contains(document.activeElement)).toBe(true);
  });

  it("has no Beskeder or Søg of its own", () => {
    currentUser.value = ida;
    myGroups.value = [];
    render(<SiteHeader />);

    fireEvent.click(hamburger());
    const labels = [...drawer().querySelectorAll("a")].map((a) => a.textContent?.trim());

    expect(labels.some((l) => l?.startsWith("Beskeder"))).toBe(false);
    expect(labels).not.toContain("Søg");
  });

  it("slides out before it goes: inert while closing, gone after 200ms", () => {
    vi.useFakeTimers();
    try {
      currentUser.value = ida;
      myGroups.value = [];
      render(<SiteHeader />);

      fireEvent.click(hamburger());
      expect(drawer().className).toContain("animate-slide-in-left");

      fireEvent.click(screen.getByRole("button", { name: "Luk menu" }));
      const leaving = document.querySelector("nav[aria-label='Menu']")!;
      expect(leaving.className).toContain("animate-slide-out-left");
      expect(leaving.hasAttribute("inert")).toBe(true);
      expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();

      act(() => vi.advanceTimersByTime(200));
      expect(document.querySelector("nav[aria-label='Menu']")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reopens cleanly if tapped again mid-slide-out", () => {
    vi.useFakeTimers();
    try {
      currentUser.value = ida;
      myGroups.value = [];
      render(<SiteHeader />);

      fireEvent.click(hamburger());
      fireEvent.click(screen.getByRole("button", { name: "Luk menu" }));
      act(() => vi.advanceTimersByTime(100));
      fireEvent.click(hamburger());
      act(() => vi.advanceTimersByTime(300));

      expect(drawer().className).toContain("animate-slide-in-left");
      expect(drawer().hasAttribute("inert")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("has no Hjem row — the header logo is Home", () => {
    currentUser.value = ida;
    myGroups.value = [];
    render(<SiteHeader />);

    fireEvent.click(hamburger());
    expect(within(drawer()).queryByRole("link", { name: "Hjem" })).toBeNull();
  });

  it("closes with its arrow, and with a tap on Theta", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    fireEvent.click(hamburger());
    fireEvent.click(within(drawer()).getByRole("button", { name: "Luk menu" }));
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();

    fireEvent.click(hamburger());
    fireEvent.click(within(drawer()).getByText("Theta"));
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  });

  it("holds the page behind still while it is open", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    fireEvent.click(hamburger());
    expect(document.documentElement.style.overflow).toBe("hidden");
    fireEvent.click(within(drawer()).getByRole("button", { name: "Luk menu" }));
    expect(document.documentElement.style.overflow).toBe("");
  });

  it("closes when a link in the menu is followed, or Feedback is opened", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    fireEvent.click(hamburger());
    fireEvent.click(within(drawer()).getByText("Havegruppen"));
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();

    fireEvent.click(hamburger());
    fireEvent.click(within(drawer()).getByRole("button", { name: "Feedback" }));
    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  });

  it("stays open for a button that does not leave, like Ændr rækkefølgen or a row's Admin", () => {
    currentUser.value = ida;
    render(<SiteHeader />);

    fireEvent.click(hamburger());
    fireEvent.click(within(drawer()).getByRole("button", { name: "Ændr rækkefølgen" }));
    expect(screen.queryByRole("dialog", { name: "Menu" })).not.toBeNull();
    // A button inside a row's link: the button is what was pressed.
    fireEvent.click(within(drawer()).getByRole("button", { name: "Admin" }));
    expect(screen.queryByRole("dialog", { name: "Menu" })).not.toBeNull();
  });
});

/**
 * FOUND IN REVIEW of the change above. The drawer is `lg:hidden`, so crossing
 * 1024px while it is open — a rotation, a split-screen change, dragging a
 * desktop window wider — left it `display: none` with `sidebarOpen` still
 * true. The trap kept running over an invisible panel: focus on `body`, every
 * Tab swallowed and redirected into a hidden element that cannot take it, and
 * keyboard navigation dead page-wide with nothing on screen to explain it.
 */
describe("SiteHeader mobile drawer — viewport changes", () => {
  const ida = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };

  /** A controllable `matchMedia`, which jsdom does not provide. */
  function stubMatchMedia(initiallyDesktop: boolean) {
    const listeners: ((e: { matches: boolean }) => void)[] = [];
    const mql = {
      matches: initiallyDesktop,
      addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => listeners.push(fn),
      removeEventListener: (_: string, fn: (e: { matches: boolean }) => void) => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      },
    };
    vi.stubGlobal("matchMedia", vi.fn(() => mql));
    return {
      widen() {
        mql.matches = true;
        for (const fn of [...listeners]) fn({ matches: true });
      },
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("closes when the window grows past the breakpoint", () => {
    const mq = stubMatchMedia(false);
    currentUser.value = ida;
    myGroups.value = [];
    render(<SiteHeader />);

    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    expect(screen.queryByRole("dialog", { name: "Menu" })).not.toBeNull();

    act(() => mq.widen());

    expect(screen.queryByRole("dialog", { name: "Menu" })).toBeNull();
  });
});

/**
 * OSO-821. A page the app pushes under its native header (back button, the
 * page's title) drew this header too, right below it. The app marks such a
 * page `data-native-screen="pushed"`; the header hides under `native-pushed:`,
 * a variant globals.css must define for that attribute, or the class is inert.
 */
describe("SiteHeader in a page the app pushed", () => {
  it("hides under the native-pushed variant, which globals.css ties to the app's marker", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    const { container } = render(<SiteHeader />);
    expect(container.querySelector("header")!.className).toContain("native-pushed:hidden");

    const css = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8");
    expect(css).toMatch(/@custom-variant native-pushed \(&:where\(\[data-native-screen="pushed"\] \*\)\);/);
  });
});

/**
 * A GROUP INVITATION STANDS UNDER THE BAR (2026-12-02). The `/invitationer`
 * pages had no header, but with open sign-up a personal group invitation and
 * an open group link do: the bar says who you are signed in as, or offers a
 * guest "Opret konto" and "Log ind", which there carry the invitation along.
 * The personal invite link and the Messenger one keep their own screens.
 */
describe("SiteHeader on an invitation", () => {
  afterEach(() => {
    pathname.value = "/";
  });
  const header = () => document.querySelector("header");
  function asGuestOn(path: string) {
    currentUser.value = null;
    pathname.value = path;
    render(<SiteHeader />);
  }
  const href = (name: string) => screen.getByRole("link", { name }).getAttribute("href");

  it("is shown on a personal group invitation", () => {
    asGuestOn("/invitationer/abc");
    expect(header()).not.toBeNull();
  });

  it("is shown on an open group link", () => {
    asGuestOn("/invitationer/link/abc");
    expect(header()).not.toBeNull();
  });

  // OSO-1713.
  it("is shown on a group conversation's link, signing up through it and signing in back to it", () => {
    asGuestOn("/invitationer/samtale/abc");
    expect(header()).not.toBeNull();
    expect(href("Opret konto")).toBe("/login/opret-konto?samtale=abc");
    expect(href("Log ind")).toBe("/login/log-ind?redirect=%2Finvitationer%2Fsamtale%2Fabc");
  });

  it("is still hidden on the Messenger invitation and the login", () => {
    for (const path of ["/invitationer/messenger/abc", "/invitationer/link", "/invitationer/samtale", "/login"]) {
      asGuestOn(path);
      expect(header(), path).toBeNull();
    }
  });

  it("is shown on a member's personal link, its Opret konto the sign-up page with the link along (2026-12-04)", () => {
    asGuestOn("/invitationer/personlig/abc");
    expect(header()).not.toBeNull();
    expect(href("Opret konto")).toBe("/login/opret-konto?personlig=abc");
  });

  it("sends a guest's Theta mark to the welcome screen, not into the feed", () => {
    asGuestOn("/invitationer/link/abc");
    expect(screen.getByAltText("Theta").closest("a")!.getAttribute("href")).toBe("/login");
  });

  it("offers a guest Opret konto and Log ind, both back to the page, away from an invitation", () => {
    asGuestOn("/udforsk");
    expect(href("Opret konto")).toBe("/login/opret-konto?redirect=%2Fudforsk");
    expect(href("Log ind")).toBe("/login/log-ind?redirect=%2Fudforsk");
  });

  it("on an open link, signs up through the link and signs in back to it", () => {
    asGuestOn("/invitationer/link/abc");
    expect(href("Opret konto")).toBe("/login/opret-konto?link=abc");
    expect(href("Log ind")).toBe("/login/log-ind?redirect=%2Finvitationer%2Flink%2Fabc");
  });

  it("on a personal invitation, signs up with the invitation and signs in back to it", () => {
    asGuestOn("/invitationer/abc");
    expect(href("Opret konto")).toBe("/login/opret-konto?invite=abc");
    expect(href("Log ind")).toBe("/login/log-ind?redirect=%2Finvitationer%2Fabc");
  });

  it("offers neither to somebody signed in", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    pathname.value = "/invitationer/abc";
    render(<SiteHeader />);
    expect(header()).not.toBeNull();
    expect(screen.queryByRole("link", { name: "Opret konto" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Log ind" })).toBeNull();
  });
});

describe("SiteHeader in English", () => {
  it("names the bar, the account menu and the drawer in English", async () => {
    const { LocaleProvider } = await import("@/lib/i18n/client");
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    myGroups.value = [];
    render(
      <LocaleProvider locale="en" enabled>
        <SiteHeader />
      </LocaleProvider>,
    );

    expect(screen.getByPlaceholderText("Search groups, posts, events and people")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Your account and settings" }));
    expect(screen.getByText("Profile")).toBeDefined();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    expect(screen.getByRole("dialog", { name: "Menu" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Close menu" })).toBeDefined();
  });
});

/**
 * THE COUNTS, FOR A SCREEN READER (OSO-642): the bell and the messages icon are
 * named with their counts, and a rise is said in a polite live region: not on
 * the first load, and at most every few seconds.
 */
describe("SiteHeader unread counts for a screen reader", () => {
  const region = () => document.querySelector('div.sr-only[role="status"]');
  afterEach(() => {
    counts.notifications = 0;
    counts.messages = 0;
    vi.useRealTimers();
  });

  it("names the bell and the messages icon with their counts", () => {
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    counts.notifications = 5;
    counts.messages = 1;
    render(<SiteHeader />);
    expect(screen.getByRole("link", { name: "Notifikationer, 5 ulæste" }).getAttribute("href")).toBe("/notifikationer");
    expect(screen.getByRole("button", { name: "Notifikationer, 5 ulæste" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Beskeder, 1 ulæst samtale" }).getAttribute("href")).toBe("/beskeder");
  });

  it("says a rise, not the first load, and waits a few seconds between two", () => {
    vi.useFakeTimers();
    currentUser.value = { id: 1, name: "Ida", username: "ida", avatar_template: "/avatar/{size}.png" };
    counts.notifications = 2;
    const { rerender } = render(<SiteHeader />);
    expect(region()?.textContent).toBe("");

    counts.notifications = 3;
    rerender(<SiteHeader />);
    expect(region()?.textContent).toBe("Notifikationer, 3 ulæste");

    counts.messages = 2;
    rerender(<SiteHeader />);
    expect(region()?.textContent).toBe("Notifikationer, 3 ulæste");
    act(() => vi.advanceTimersByTime(5000));
    expect(region()?.textContent).toBe("Beskeder, 2 ulæste samtaler");

    // A fall is not news.
    counts.notifications = 0;
    rerender(<SiteHeader />);
    act(() => vi.advanceTimersByTime(5000));
    expect(region()?.textContent).toBe("Beskeder, 2 ulæste samtaler");
  });
});
