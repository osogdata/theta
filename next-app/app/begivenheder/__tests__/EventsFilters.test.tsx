import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { __resetBegivenhederUrl } from "@/lib/begivenhederUrl";

/**
 * BEGIVENHEDER'S FILTERS (OSO-2357): where the page starts (address, memory,
 * first visit), what it asks `GET /events` for, and what the bar offers whom.
 */

const session = vi.hoisted(() => ({ data: null as unknown, isLoading: false }));
const nav = vi.hoisted(() => ({ query: "" }));
const mapState = vi.hoisted(() => ({ placeholder: false, capped: false, empty: false }));
const listState = vi.hoisted(() => ({ placeholder: false }));
const calls = vi.hoisted(() => ({ list: [] as Record<string, unknown>[], map: [] as Record<string, unknown>[], cal: [] as Record<string, unknown>[] }));
const page = vi.hoisted(() => ({
  error: null as unknown,
  value: {
    items: [] as unknown[],
    hasMore: false,
    nextCursor: null,
    prevCursor: null,
    origin: null as unknown,
    unplacedCount: null as number | null,
    unplacedMore: false,
  },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.query),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => session }));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/usePlaces", () => ({ usePlaceSearch: () => ({ data: [], isSuccess: true, isFetching: false, error: null }) }));
vi.mock("@/lib/hooks/useEvents", () => ({
  EVENT_MAP_CAP: 300,
  flatEvents: (data: { pages: { items: unknown[] }[] } | undefined) => data?.pages.flatMap((p) => p.items) ?? [],
  useV1Events: (filters: Record<string, unknown>, options: { enabled?: boolean } = {}) => {
    if (options.enabled !== false && !filters.unplaced) calls.list.push(filters);
    return page.error
      ? { data: undefined, isLoading: false, isError: true, error: page.error, refetch: vi.fn() }
      : { data: { pages: [page.value] }, isLoading: false, hasNextPage: false, isPlaceholderData: !filters.limit && listState.placeholder };
  },
  useV1EventMap: (filters: Record<string, unknown>, options: { enabled?: boolean } = {}) => {
    if (options.enabled !== false) calls.map.push(filters);
    return {
      data: { pins: mapState.empty ? [] : [{ id: 1 }], capped: mapState.capped },
      isLoading: false,
      isPending: false,
      isPlaceholderData: mapState.placeholder,
      isError: false,
    };
  },
  useV1EventWindow: (filters: Record<string, unknown>, options: { enabled?: boolean } = {}) => {
    if (options.enabled !== false) calls.cal.push(filters);
    return { data: [], isLoading: false };
  },
}));
vi.mock("@/components/CalendarView", () => ({ CalendarView: () => <div>calendar</div> }));
vi.mock("@/components/EventsMap", () => ({ EventsMap: () => <div>map</div> }));
vi.mock("@/components/EventCard", () => ({ EventCard: () => null }));

const { default: EventsPage } = await import("../page");

const lastList = () => calls.list.at(-1)!;
const chip = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}$`) });

beforeEach(() => {
  __resetBegivenhederUrl();
  localStorage.clear();
  calls.list = [];
  calls.map = [];
  calls.cal = [];
  nav.query = "";
  page.value = { ...page.value, origin: null, unplacedCount: null, unplacedMore: false };
  page.error = null;
  Object.assign(mapState, { placeholder: false, capped: false, empty: false });
  listState.placeholder = false;
  window.history.replaceState(null, "", "/begivenheder");
  Object.assign(session, { data: null, isLoading: false });
});

describe("Begivenheder: where the page starts", () => {
  it("a visitor sees all of Denmark, soonest, with no Mine", () => {
    render(<EventsPage />);
    expect(screen.queryByRole("group", { name: "Vis begivenheder fra" })).toBeNull();
    expect(screen.getByRole("button", { name: /Sted: Overalt/ })).toBeTruthy();
    expect(lastList()).toMatchObject({ mine: false, place: null });
    expect(chip("Alle kommende").getAttribute("aria-pressed")).toBe("true");
  });

  it("a member's first visit is Overalt, Alle kommende, in time order, and writes nothing", () => {
    Object.assign(session, { data: { id: 7 }, isLoading: false });
    render(<EventsPage />);
    expect(lastList()).toMatchObject({ mine: false, place: null, nearest: false });
    expect(screen.getByRole("button", { name: /Sted: Overalt/ })).toBeTruthy();
    expect(chip("Alle kommende").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByLabelText("Sortér")).toBeNull();
    expect(window.location.search).toBe("");
    expect(localStorage.getItem("theta.events.filters")).toBeNull();
  });

  it("the Sted panel offers Overalt as a choice like Nær mig and Mit område", () => {
    Object.assign(session, { data: { id: 7 }, isLoading: false });
    nav.query = "sted=postnummer:8000";
    render(<EventsPage />);
    fireEvent.click(screen.getByRole("button", { name: /^Sted:/ }));
    const overalt = screen.getByRole("button", { name: "Overalt" });
    expect(overalt.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "Mit område" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(overalt);
    expect(lastList()).toMatchObject({ place: null });
    expect(screen.getByRole("button", { name: /Sted: Overalt/ })).toBeTruthy();
  });

  it("a member who chooses Mit område without one is told how to get one", () => {
    Object.assign(session, { data: { id: 7 }, isLoading: false });
    nav.query = "sted=profil";
    render(<EventsPage />);
    expect(screen.getByText(/Din profil har ikke et postnummer eller en kommune/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Gå til din profil" }).getAttribute("href")).toBe("/profil/7");
  });

  it("remembered filters win over a first visit, and an address wins over both", () => {
    Object.assign(session, { data: { id: 7 }, isLoading: false });
    localStorage.setItem("theta.events.filters", "mine=1&tid=weekend&v=1");
    const { unmount } = render(<EventsPage />);
    expect(lastList()).toMatchObject({ mine: true, place: null });
    expect(chip("I weekenden").getAttribute("aria-pressed")).toBe("true");
    unmount();
    nav.query = "sted=postnummer:8000&km=25";
    render(<EventsPage />);
    expect(lastList()).toMatchObject({ mine: false, within: 25 });
    expect((lastList().place as { lat: number }).lat).toBeCloseTo(56.15, 0);
  });
});

describe("Begivenheder: the filters", () => {
  it("Mine asks for mine, and is written to the address and remembered", () => {
    Object.assign(session, { data: { id: 7 }, isLoading: false });
    localStorage.setItem("theta.events.filters", "v=1");
    render(<EventsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Mine" }));
    expect(lastList()).toMatchObject({ mine: true });
    expect(window.location.search).toBe("?mine=1");
    expect(localStorage.getItem("theta.events.filters")).toBe("mine=1&v=1");
  });

  it("a time chip sends its window; Vælg datoer shows the date fields", () => {
    render(<EventsPage />);
    fireEvent.click(chip("Næste 7 dage"));
    const week = lastList();
    expect(Date.parse(week.to as string) - Date.parse(week.from as string)).toBe(7 * 24 * 3600 * 1000);
    expect(chip("Næste 7 dage").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(chip("Tidligere"));
    expect(lastList()).toMatchObject({ past: true });
    fireEvent.click(chip("Vælg datoer"));
    fireEvent.change(screen.getByLabelText("Fra"), { target: { value: "2026-12-20" } });
    expect(lastList().from).toBe("2026-12-19T23:00:00.000Z");
  });

  it("a place chosen in the panel narrows the list and offers Nærmest", () => {
    render(<EventsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Sted: Overalt/ }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "8000" } });
    fireEvent.click(screen.getByRole("option", { name: "8000 Aarhus C" }));
    // A place starts on Nærmest (Niels, 2026-12-18), and the address leaves the default out.
    expect(lastList()).toMatchObject({ within: 10, nearest: true });
    expect(screen.getByRole("button", { name: "Sted: 8000 Aarhus C, 10 km. Vælg sted" })).toBeTruthy();
    expect((screen.getByLabelText("Sortér") as HTMLSelectElement).value).toBe("nearest");
    expect(window.location.search).toBe("?sted=postnummer:8000");
    fireEvent.change(screen.getByLabelText("Sortér"), { target: { value: "soonest" } });
    expect(lastList()).toMatchObject({ nearest: false });
    expect(window.location.search).toBe("?sted=postnummer:8000&sort=tidligst");
    // Tidligere keeps a hand-picked order, and without one stays newest first.
    fireEvent.click(chip("Tidligere"));
    expect(lastList()).toMatchObject({ past: true, nearest: false });
  });

  it("says how many events have no place, and lists them on Vis dem", () => {
    nav.query = "sted=postnummer:8000";
    page.value = { ...page.value, origin: { point: { lat: 56.15, lng: 10.2 }, label: "8000 Aarhus C", approximate: false }, unplacedCount: 100, unplacedMore: true };
    render(<EventsPage />);
    expect(screen.getByText(/100\+ begivenheder uden sted er ikke med\./)).toBeTruthy();
    const show = screen.getByRole("button", { name: "Vis dem" });
    fireEvent.click(show);
    expect(show.getAttribute("aria-expanded")).toBe("true");
  });

  it("Nær mig refused says how to allow it or search instead, and keeps the place", () => {
    const getCurrentPosition = vi.fn((_ok: PositionCallback, fail: PositionErrorCallback) => fail({ code: 1 } as GeolocationPositionError));
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition }, configurable: true });
    render(<EventsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Sted: Overalt/ }));
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Nær mig" }));
    });
    expect(screen.getByRole("alert").textContent).toMatch(/Giv siden lov i browserens indstillinger, eller søg efter en by/);
    expect(lastList()).toMatchObject({ place: null });
  });

  it("Nær mig found searches around the position, which never reaches the address", () => {
    const getCurrentPosition = vi.fn((ok: PositionCallback) =>
      ok({ coords: { latitude: 55.67612, longitude: 12.56834 } } as GeolocationPosition),
    );
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition }, configurable: true });
    render(<EventsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Sted: Overalt/ }));
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Nær mig" }));
    });
    expect(lastList()).toMatchObject({ place: { lat: 55.676, lng: 12.568 } });
    expect(window.location.search).toBe("?sted=mig");
  });

  it("a place outside Denmark says so and offers all of Denmark", async () => {
    const { ThetaError } = await import("@theta/api-client");
    page.error = new ThetaError({ code: "validationFailed", message: "x", status: 400, fields: [{ path: "lat", code: "tooBig", message: "x" }] } as never);
    nav.query = "lat=48.85&lng=2.35&sted=Paris";
    render(<EventsPage />);
    expect(screen.getByRole("alert").textContent).toMatch(/uden for Danmark/);
    page.error = null;
    fireEvent.click(screen.getByRole("button", { name: "Vis begivenheder overalt" }));
    expect(lastList()).toMatchObject({ place: null });
  });

  it("Kalender takes Mine and the place but not the time chips", () => {
    Object.assign(session, { data: { id: 7 }, isLoading: false });
    nav.query = "view=calendar&mine=1&sted=postnummer:8000";
    render(<EventsPage />);
    expect(screen.queryByRole("group", { name: "Tidsrum" })).toBeNull();
    expect(calls.cal.at(-1)).toMatchObject({ mine: true, within: 10 });
  });

  it("Kalender says so when the profile has no usable area", () => {
    Object.assign(session, { data: { id: 7 }, isLoading: false });
    nav.query = "view=calendar&sted=profil";
    render(<EventsPage />);
    expect(calls.list.at(-1)).toMatchObject({ place: { near: "profile" }, limit: 1 });
    expect(screen.getByText(/Din profil har ikke et postnummer eller en kommune/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Sted: Overalt/ })).toBeTruthy();
  });

  it("on a phone, Tid is one button whose panel holds the chips", () => {
    render(<EventsPage />);
    const tid = screen.getByRole("button", { name: "Tidsrum: Alle kommende. Vælg tidsrum" });
    fireEvent.click(tid);
    const panel = screen.getByRole("dialog", { name: "Tidsrum" });
    fireEvent.click(within(panel).getByRole("button", { name: "I weekenden" }));
    expect(screen.queryByRole("dialog", { name: "Tidsrum" })).toBeNull();
    expect(lastList().from).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tidsrum: I weekenden. Vælg tidsrum" })).toBeTruthy();
  });

  it("says what was found to a screen reader once it is in", () => {
    const { unmount } = render(<EventsPage />);
    const said = () => screen.getAllByRole("status").map((s) => s.textContent).join("|");
    expect(said()).toMatch(/Ingen kommende begivenheder/);
    unmount();
    page.value = { ...page.value, items: [{ id: 1 }, { id: 2 }] };
    render(<EventsPage />);
    expect(said()).toMatch(/2 begivenheder/);
    page.value = { ...page.value, items: [] };
  });

  it("a remembered Nær mig that cannot be found falls back to Overalt, and says so", async () => {
    localStorage.setItem("theta.events.filters", "sted=mig&v=1");
    Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state: "granted" }) }, configurable: true });
    const getCurrentPosition = vi.fn((_ok: PositionCallback, fail: PositionErrorCallback) => fail({ code: 2 } as GeolocationPositionError));
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition }, configurable: true });
    render(<EventsPage />);
    expect(await screen.findByText("Vi kunne ikke finde din placering, så du ser begivenheder overalt.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Sted: Overalt/ })).toBeTruthy();
    expect(lastList()).toMatchObject({ place: null });
  });

  it("a remembered Nær mig the browser would prompt for waits for a press", async () => {
    localStorage.setItem("theta.events.filters", "sted=mig&v=1");
    Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state: "prompt" }) }, configurable: true });
    const getCurrentPosition = vi.fn((ok: PositionCallback) => ok({ coords: { latitude: 55.676, longitude: 12.568 } } as GeolocationPosition));
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition }, configurable: true });
    render(<EventsPage />);
    expect(await screen.findByText("Tryk Nær mig for at se begivenheder nær dig.")).toBeTruthy();
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(screen.queryByText(/Vi kunne ikke finde/)).toBeNull();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Nær mig" }));
    });
    expect(lastList()).toMatchObject({ place: { lat: 55.676, lng: 12.568 } });
    expect(screen.queryByText("Tryk Nær mig for at se begivenheder nær dig.")).toBeNull();
  });

  it("a remembered Nær mig the browser was told to refuse says so, not that it was lost", async () => {
    localStorage.setItem("theta.events.filters", "sted=mig&v=1");
    Object.defineProperty(navigator, "permissions", { value: { query: async () => ({ state: "denied" }) }, configurable: true });
    render(<EventsPage />);
    expect((await screen.findAllByText(/Theta må ikke se din placering/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Vi kunne ikke finde/)).toBeNull();
    expect(lastList()).toMatchObject({ place: null });
  });

  it("a signed-out visitor is told what they see", () => {
    render(<EventsPage />);
    expect(screen.getByText("Åbne begivenheder fra hele Theta. Find dem nær et sted og i et tidsrum.")).toBeTruthy();
  });

  it("Kort keeps the last answer's markers while loading, but reads nothing else from it", () => {
    Object.assign(mapState, { placeholder: true, capped: true });
    nav.query = "view=map";
    render(<EventsPage />);
    expect(screen.queryByText(/Kortet viser \d+ af/)).toBeNull();
    Object.assign(mapState, { placeholder: false });
    cleanup();
    render(<EventsPage />);
    expect(screen.getByText(/Kortet viser \d+ af begivenhederne/)).toBeTruthy();
  });

  it("Kort takes the time only: no Mine, Sted or order, and asks for the window alone", () => {
    Object.assign(session, { data: { id: 7 }, isLoading: false });
    nav.query = "view=map&tid=weekend&mine=1&sted=postnummer:8000&sort=naermest";
    render(<EventsPage />);
    expect(screen.getByText("map")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Vis begivenheder fra" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Sted:/ })).toBeNull();
    expect(screen.queryByLabelText("Sortér")).toBeNull();
    expect(Object.keys(calls.map.at(-1)!).sort()).toEqual(["from", "to"]);
  });

  it("an old empty answer kept while a new filter loads is not said as the new one's", () => {
    listState.placeholder = true;
    render(<EventsPage />);
    const said = screen.getAllByRole("status").map((el) => el.textContent).join("|");
    expect(said).not.toMatch(/Ingen kommende begivenheder/);
    expect(screen.queryByText("Ingen kommende begivenheder")).toBeNull();
  });

  it("an empty Kort says the map is empty, and where events without a place are", () => {
    mapState.empty = true;
    nav.query = "view=map";
    render(<EventsPage />);
    expect(screen.getByRole("heading", { name: "Ingen begivenheder på kortet i det tidsrum" })).toBeTruthy();
    expect(screen.getByText("Begivenheder uden et sted ses kun i Liste.")).toBeTruthy();
    const said = screen.getAllByRole("status").map((el) => el.textContent).join("|");
    expect(said).toMatch(/Ingen begivenheder på kortet i det tidsrum/);
  });

  it("Overalt has no distance to choose", () => {
    render(<EventsPage />);
    fireEvent.click(screen.getByRole("button", { name: /^Sted:/ }));
    expect(screen.queryByRole("radiogroup", { name: "Afstand" })).toBeNull();
    expect(screen.queryByText("Afstand")).toBeNull();
  });

  it("a new filter keeps the last list on screen, dimmed, and says it is loading", () => {
    listState.placeholder = true;
    page.value = { ...page.value, items: [{ id: 1 }] };
    render(<EventsPage />);
    expect(screen.getByText("Indlæser...")).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy();
    // Not the old filter's emptiness or count.
    expect(screen.queryByText("Ingen kommende begivenheder")).toBeNull();
    page.value = { ...page.value, items: [] };
  });
});
