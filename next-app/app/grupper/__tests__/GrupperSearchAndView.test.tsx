import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import GrupperPage from "../page";

const params = vi.hoisted(() => ({ value: new URLSearchParams() }));
const discovery = vi.hoisted(() => vi.fn((_props: { q?: string; location?: string; sort?: string; publicOnly?: boolean }) => null));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => params.value,
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/GroupDiscovery", () => ({
  GroupDiscovery: (props: { q?: string; location?: string; sort?: string; publicOnly?: boolean; atEnd?: React.ReactNode }) => {
    discovery(props);
    return <div data-testid="grid">{props.atEnd}</div>;
  },
}));
const countAsked = vi.hoisted(() => vi.fn());
vi.mock("@/lib/hooks/useGroups", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useV1GroupCount: (parent: unknown, q: unknown, opts: { publicOnly?: boolean }) => {
    countAsked(parent, q, opts.publicOnly);
    return { data: { total: 1236, withoutLocation: 1000 }, isPlaceholderData: false };
  },
}));
const nearest = vi.hoisted(() => vi.fn());
vi.mock("../NearestList", () => ({
  NearestList: (p: { q?: string; publicOnly?: boolean }) => {
    nearest(p);
    return <div data-testid="nearest">{p.q}</div>;
  },
}));
const map = vi.fn((_props: { q?: string; publicOnly?: boolean }) => <div data-testid="map" />);
vi.mock("@/components/GroupExploreMap", () => ({ GroupExploreMap: (props: { q?: string; publicOnly?: boolean }) => map(props) }));

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <GrupperPage />
    </QueryClientProvider>,
  );
}

/** jsdom has no IntersectionObserver: this one hands back a trigger. */
let seeHead: ((inView: boolean) => void) | null = null;

beforeEach(() => {
  params.value = new URLSearchParams();
  discovery.mockClear();
  seeHead = null;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        seeHead = (inView) => cb([{ isIntersecting: inView }]);
      }
      observe() {}
      disconnect() {}
    },
  );
});

describe("/grupper — one search above a Gitter / Kort switch", () => {
  it("opens on the grid, and the switch swaps it for the map and back", () => {
    renderPage();
    expect(screen.getByTestId("grid")).toBeTruthy();
    expect(screen.queryByTestId("map")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Kort" }));
    expect(screen.getByTestId("map")).toBeTruthy();
    expect(screen.queryByTestId("grid")).toBeNull();
    expect(screen.getByRole("button", { name: "Kort" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Gitter" }));
    expect(screen.getByTestId("grid")).toBeTruthy();
  });

  it("opens on the map for ?kort=1, the Native app's link", () => {
    params.value = new URLSearchParams("kort=1");
    renderPage();
    expect(screen.getByTestId("map")).toBeTruthy();
  });

  it("hands the grid and the map the debounced search, keeps it across a view change, and the ✕ empties it", () => {
    vi.useFakeTimers();
    try {
      renderPage();
      const field = screen.getByRole("textbox", { name: "Søg efter grupper..." });
      expect(screen.queryByRole("button", { name: "Ryd søgning" })).toBeNull();

      fireEvent.change(field, { target: { value: " aalborg " } });
      act(() => vi.advanceTimersByTime(300));
      expect(discovery.mock.lastCall![0].q).toBe("aalborg");

      fireEvent.click(screen.getByRole("button", { name: "Kort" }));
      // The map shows what the search finds too.
      expect(map.mock.lastCall![0].q).toBe("aalborg");
      fireEvent.click(screen.getByRole("button", { name: "Gitter" }));
      expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe(" aalborg ");
      expect(discovery.mock.lastCall![0].q).toBe("aalborg");

      fireEvent.click(screen.getByRole("button", { name: "Ryd søgning" }));
      expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
      act(() => vi.advanceTimersByTime(300));
      expect(discovery.mock.lastCall![0].q).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the address in step by REPLACING the entry, and a sent link opens the same page", () => {
    vi.useFakeTimers();
    const replace = vi.spyOn(window.history, "replaceState");
    const push = vi.spyOn(window.history, "pushState");
    params.value = new URLSearchParams("q=strik");
    renderPage();
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("strik");

    fireEvent.click(screen.getByRole("button", { name: "Kort" }));
    act(() => vi.advanceTimersByTime(300));
    expect(String(replace.mock.calls.at(-1)?.[2])).toContain("?view=map&q=strik");
    expect(push).not.toHaveBeenCalled();
    replace.mockRestore();
    push.mockRestore();
    vi.useRealTimers();
  });

  it("shows how many groups the search finds, in both views — every place's count and the unplaced, for the search", () => {
    vi.useFakeTimers();
    try {
      renderPage();
      expect(screen.getByRole("status").textContent!.replace(/\u00a0/g, "")).toBe("1.236 grupper");
      // On the map too, without the order — and how many it cannot show.
      fireEvent.click(screen.getByRole("button", { name: "Kort" }));
      expect(screen.getByRole("status").textContent!.replace(/\u00a0/g, "")).toBe("1.236 grupper1.000 har ingen placering");
      // On the map the menu has no orders, only Kun offentlige (OSO-1430).
      expect(screen.queryByRole("button", { name: /^Sortér grupper/ })).toBeNull();
      expect(screen.getByRole("button", { name: "Filtrér grupper" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Gitter" }));
      expect(screen.getByRole("button", { name: /^Sortér grupper/ })).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox", { name: "Søg efter grupper..." }), { target: { value: "strik" } });
      act(() => vi.advanceTimersByTime(300));
      expect(countAsked).toHaveBeenLastCalledWith(undefined, "strik", false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts over when a link to /grupper is followed while on it, not when it writes its own address", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = renderPage();
      const field = () => screen.getByRole("textbox", { name: "Søg efter grupper..." }) as HTMLInputElement;
      fireEvent.change(field(), { target: { value: "strik" } });
      act(() => vi.advanceTimersByTime(300));
      // Its own write, as Next hands it back: the page keeps its state.
      params.value = new URLSearchParams("q=strik");
      rerender(
        <QueryClientProvider client={new QueryClient()}>
          <GrupperPage />
        </QueryClientProvider>,
      );
      expect(field().value).toBe("strik");
      // The side menu's plain /grupper: the page as it starts.
      params.value = new URLSearchParams();
      rerender(
        <QueryClientProvider client={new QueryClient()}>
          <GrupperPage />
        </QueryClientProvider>,
      );
      expect(field().value).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("empties the search on Escape", () => {
    renderPage();
    const field = screen.getByRole("textbox", { name: "Søg efter grupper..." }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "kajak" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(field.value).toBe("");
  });

  it("takes the Native app's search as an event, and writes no address when embedded there", () => {
    vi.useFakeTimers();
    document.documentElement.setAttribute("data-native-embedded", "1");
    const replace = vi.spyOn(window.history, "replaceState");
    try {
      renderPage();
      act(() => {
        window.dispatchEvent(new CustomEvent("theta:grupper-search", { detail: "kor" }));
      });
      act(() => vi.advanceTimersByTime(300));
      expect(discovery.mock.lastCall![0].q).toBe("kor");
      expect(replace).not.toHaveBeenCalled();
    } finally {
      document.documentElement.removeAttribute("data-native-embedded");
      replace.mockRestore();
      vi.useRealTimers();
    }
  });

  it("shows the to-the-top arrow once the head is out of sight, and it scrolls to the top", () => {
    const scroll = vi.fn();
    vi.stubGlobal("scrollTo", scroll);
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    renderPage();
    const arrow = screen.getByLabelText("Til toppen");
    expect(arrow.getAttribute("aria-hidden")).toBe("true");
    expect(arrow.tabIndex).toBe(-1);

    act(() => seeHead!(false));
    expect(arrow.getAttribute("aria-hidden")).toBe("false");
    expect(arrow.tabIndex).toBe(0);
    fireEvent.click(arrow, { detail: 1 });
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));

    act(() => seeHead!(true));
    expect(arrow.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("/grupper — Nærmest", () => {
  it("opens on ?sort=naermest with the nearest list instead of the grid", () => {
    params.value = new URLSearchParams("sort=naermest");
    renderPage();
    expect(screen.queryByTestId("grid")).toBeNull();
    expect(screen.getByTestId("nearest")).toBeTruthy();
  });

  it("choosing Nærmest writes sort=naermest, never a position", () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: /Sortér grupper/ }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Nærmest" }));
    expect(screen.getByTestId("nearest")).toBeTruthy();
    expect(window.location.search).toBe("?sort=naermest");
  });

  it("shows no count in Nærmest and hands the search to the list", () => {
    vi.useFakeTimers();
    try {
      params.value = new URLSearchParams("sort=naermest");
      renderPage();
      expect(screen.queryByRole("status")).toBeNull();
      fireEvent.change(screen.getByRole("textbox", { name: "Søg efter grupper..." }), { target: { value: "strik" } });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(screen.getByTestId("nearest").textContent).toBe("strik");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("/grupper — Anbefalet and Kun offentlige (OSO-1430)", () => {
  it("orders by Anbefalet by default, and reads an old ?sort=favourite as it", () => {
    params.value = new URLSearchParams("sort=favourite");
    renderPage();
    expect(discovery.mock.lastCall![0].sort).toBe("recommended");
    expect(screen.getByRole("button", { name: "Sortér grupper: Anbefalet" })).toBeTruthy();
  });

  it("the menu's Kun offentlige reaches the grid, the count, the map and Nærmest, and the address", () => {
    vi.useFakeTimers();
    try {
      renderPage();
      expect(discovery.mock.lastCall![0].publicOnly).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: /^Sortér grupper/ }));
      fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Kun offentlige grupper" }));
      act(() => vi.advanceTimersByTime(300));
      expect(discovery.mock.lastCall![0].publicOnly).toBe(true);
      expect(countAsked).toHaveBeenLastCalledWith(undefined, undefined, true);
      expect(window.location.search).toBe("?offentlige=1");

      fireEvent.click(screen.getByRole("button", { name: "Kort" }));
      expect(map.mock.lastCall![0].publicOnly).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Gitter" }));

      fireEvent.click(screen.getByRole("button", { name: /^Sortér grupper/ }));
      fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Nærmest" }));
      expect(nearest.mock.lastCall![0].publicOnly).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a ?offentlige=1 map link with the public groups only", () => {
    params.value = new URLSearchParams("view=map&offentlige=1");
    renderPage();
    expect(map.mock.lastCall![0].publicOnly).toBe(true);
  });

  it("turns Kun offentlige on and off from the map's own menu", () => {
    params.value = new URLSearchParams("view=map");
    renderPage();
    expect(map.mock.lastCall![0].publicOnly).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Filtrér grupper" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Kun offentlige grupper" }));
    expect(map.mock.lastCall![0].publicOnly).toBe(true);
    // And off again, from the same menu.
    fireEvent.click(screen.getByRole("button", { name: "Filtrér grupper: kun offentlige" }));
    const row = screen.getByRole("menuitemcheckbox", { name: "Kun offentlige grupper" });
    expect(row).toHaveAttribute("aria-checked", "true");
    fireEvent.click(row);
    expect(map.mock.lastCall![0].publicOnly).toBe(false);
    expect(screen.getByRole("button", { name: "Filtrér grupper" })).toBeTruthy();
  });

  it("takes the Native app's Kun offentlige as an event, and as the value left for it", () => {
    document.documentElement.setAttribute("data-native-embedded", "1");
    (window as unknown as Record<string, unknown>).__thetaGrupperPublic = true;
    try {
      params.value = new URLSearchParams("view=map");
      renderPage();
      expect(map.mock.lastCall![0].publicOnly).toBe(true);
      act(() => {
        window.dispatchEvent(new CustomEvent("theta:grupper-public", { detail: false }));
      });
      expect(map.mock.lastCall![0].publicOnly).toBe(false);
    } finally {
      delete (window as unknown as Record<string, unknown>).__thetaGrupperPublic;
      document.documentElement.removeAttribute("data-native-embedded");
    }
  });

  it("beside the menu on a computer: Kun offentlige grupper under every order, the (i) under Anbefalet only", () => {
    renderPage();
    const info = screen.getByRole("link", { name: "Sådan virker Anbefalet" });
    expect(info).toHaveAttribute("href", "/om/anbefalet");
    expect(screen.getByRole("tooltip").textContent).toBe("Sådan virker Anbefalet");
    const box = screen.getByRole("checkbox", { name: "Kun offentlige grupper" });
    fireEvent.click(box);
    expect(discovery.mock.lastCall![0].publicOnly).toBe(true);
    expect(box).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: /^Sortér grupper/ }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Største" }));
    expect(screen.queryByRole("link", { name: "Sådan virker Anbefalet" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Kun offentlige grupper" })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Kort" }));
    expect(screen.queryByRole("link", { name: "Sådan virker Anbefalet" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Kun offentlige grupper" }));
    expect(map.mock.lastCall![0].publicOnly).toBe(false);
  });
});
