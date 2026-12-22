import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import SearchPage from "../page";
import { ThetaError } from "@theta/api-client";

/**
 * OSO-506 — the search term belongs in the URL.
 *
 * It used to live only in `useState`, so `/soeg?q=nabo` opened an empty page,
 * the URL never named the search on screen, and following a result and pressing
 * Back returned you to a blank box instead of your results.
 */

const replace = vi.fn();
let params = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace, back: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => params,
  usePathname: () => "/soeg",
}));

// The page under test is the URL wiring, not the fetching.
const searched = vi.fn();
let found: unknown[] = [];
let slow = false;
let failure: unknown = null;
vi.mock("@/lib/hooks/useSiteSearch", () => ({
  useSiteSearch: (...args: unknown[]) => {
    searched(...args);
    return { results: found, isSearching: slow, isSlow: slow, failure, retry: vi.fn(), hasMore: false, isLoadingMore: false, loadMore: vi.fn() };
  },
}));

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

/** The group `?gruppe=` names, as `useV1Group` answers it: by id, or not at all. */
let groupDoc: { data?: unknown; isError?: boolean } = {};
const groupRefs: string[] = [];
vi.mock("@/lib/hooks/useGroupPage", () => ({
  useV1Group: (ref: string) => {
    groupRefs.push(ref);
    return ref ? groupDoc : {};
  },
}));

/** Who is looking: signed in unless a test says otherwise. */
let me: { data: unknown; isPending: boolean } = { data: { id: 1 }, isPending: false };
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => me }));

/** Put the jsdom URL where a real visit would have left it. */
function visit(search: string) {
  params = new URLSearchParams(search);
  window.history.replaceState({}, "", `/soeg${search ? `?${search}` : ""}`);
}

/** Past the 300ms the term is debounced by before it reaches the URL. */
function settle() {
  act(() => {
    vi.advanceTimersByTime(400);
  });
}

describe("SearchPage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    replace.mockClear();
    visit("");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("says Søger… with rows drawn grey while a slow search runs", () => {
    slow = true;
    visit("q=x");
    render(<SearchPage />);
    expect(screen.getAllByText("Søger…").length).toBeGreaterThan(0);
    slow = false;
  });

  it("says the ceiling as it is, and offers no Prøv igen: it would take as long again", () => {
    failure = new ThetaError({ status: 503, code: "searchTimedOut", message: "Søgningen tog så lang tid, at vi stoppede den. Vi stopper en søgning efter 30 sekunder, så én langsom søgning ikke gør Theta langsom for alle andre." });
    visit("q=x");
    render(<SearchPage />);
    expect(screen.getAllByText("Søgningen tog så lang tid, at vi stoppede den. Vi stopper en søgning efter 30 sekunder, så én langsom søgning ikke gør Theta langsom for alle andre.").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Prøv igen" })).toBeNull();
    failure = null;
  });

  it("says a search did not finish as it is, never as no results", () => {
    failure = new Error("boom");
    visit("q=x");
    render(<SearchPage />);
    expect(screen.queryByText(/Ingen resultater/)).toBeNull();
    expect(screen.getAllByText("Noget gik galt, og vi ved ikke hvorfor. Vi beklager.").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Prøv igen" })).toBeDefined();
    failure = null;
  });

  it("has no back button — search is a page like the others", () => {
    render(<SearchPage />);

    expect(screen.queryByRole("button", { name: "Tilbage" })).toBeNull();
  });

  it("opens with the term from ?q=, so a shared link is a search", () => {
    visit("q=nabo");

    render(<SearchPage />);

    expect(screen.getByPlaceholderText("Søg i grupper, opslag, begivenheder og personer")).toHaveValue("nabo");
  });

  it("does not navigate when the URL already names the term on screen", () => {
    visit("q=nabo");

    render(<SearchPage />);
    settle();

    expect(replace).not.toHaveBeenCalled();
  });

  it("puts what you type into the URL", () => {
    render(<SearchPage />);

    fireEvent.change(screen.getByPlaceholderText("Søg i grupper, opslag, begivenheder og personer"), {
      target: { value: "nabo" },
    });
    settle();

    expect(replace).toHaveBeenCalledWith("/soeg?q=nabo", { scroll: false });
  });

  it("replaces rather than pushes, so Back is not a way to delete the query letter by letter", () => {
    const { rerender } = render(<SearchPage />);
    const input = screen.getByPlaceholderText("Søg i grupper, opslag, begivenheder og personer");

    for (const value of ["n", "na", "nab", "nabo"]) {
      fireEvent.change(input, { target: { value } });
      settle();
      rerender(<SearchPage />);
    }

    // Every write is a replace; nothing was pushed. `useRouter().push` is not
    // even reachable from this page.
    expect(replace).toHaveBeenCalled();
    expect(replace.mock.calls.every(([, opts]) => opts?.scroll === false)).toBe(true);
  });

  it("escapes a term that would otherwise break the query string", () => {
    render(<SearchPage />);

    fireEvent.change(screen.getByPlaceholderText("Søg i grupper, opslag, begivenheder og personer"), {
      target: { value: "grøn & blå" },
    });
    settle();

    expect(replace).toHaveBeenCalledWith("/soeg?q=gr%C3%B8n%20%26%20bl%C3%A5", { scroll: false });
  });

  it("drops ?q= entirely when the box is cleared", () => {
    visit("q=nabo");

    render(<SearchPage />);
    fireEvent.change(screen.getByPlaceholderText("Søg i grupper, opslag, begivenheder og personer"), {
      target: { value: "" },
    });
    settle();

    expect(replace).toHaveBeenCalledWith("/soeg", { scroll: false });
  });

  // OSO-499: the chips are `?types=`, and live in the URL beside the term.
  it.each([undefined, 42])("restores Posts and the term from the URL (scope %s)", (scope) => {
    visit(`q=nabo&type=posts${scope ? `&gruppe=${scope}` : ""}`);
    render(<SearchPage />);
    expect(searched).toHaveBeenLastCalledWith("nabo", "posts", { inGroup: scope, people: false });
    expect(screen.getByRole("button", { name: "Opslag" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Kommentarer" })).toBeNull();
  });

  it("filters by kind with the chips, and keeps the chip in the URL", () => {
    visit("q=nabo&type=events");

    render(<SearchPage />);
    expect(searched).toHaveBeenLastCalledWith("nabo", "events", { inGroup: undefined, people: false });
    expect(screen.getByRole("button", { name: "Begivenheder" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "Grupper" }));
    expect(searched).toHaveBeenLastCalledWith("nabo", "groups", { inGroup: undefined, people: false });
    settle();
    expect(replace).toHaveBeenCalledWith("/soeg?q=nabo&type=groups", { scroll: false });

    fireEvent.click(screen.getByRole("button", { name: "Alle" }));
    expect(searched).toHaveBeenLastCalledWith("nabo", undefined, { inGroup: undefined, people: true });
  });

  // OSO-1427 (Niels, 11 Nov): people have a chip of their own, like the other kinds.
  it("lists only people under Personer, and keeps that chip in the URL", () => {
    visit("q=nabo");
    render(<SearchPage />);
    fireEvent.click(screen.getByRole("button", { name: "Personer" }));
    expect(searched).toHaveBeenLastCalledWith("nabo", "users", { inGroup: undefined, people: false });
    settle();
    expect(replace).toHaveBeenCalledWith("/soeg?q=nabo&type=users", { scroll: false });

    cleanup();
    visit("q=nabo&type=users");
    render(<SearchPage />);
    expect(screen.getByRole("button", { name: "Personer" })).toHaveAttribute("aria-pressed", "true");
    expect(searched).toHaveBeenLastCalledWith("nabo", "users", { inGroup: undefined, people: false });
  });

  // The server finds people from two characters: one under Personer says so.
  it("asks for a second letter under Personer, and says no results as usual from two", () => {
    found = [];
    visit("q=a&type=users");
    render(<SearchPage />);
    expect(screen.getByRole("status").textContent).toBe("Skriv mindst 2 bogstaver for at finde personer");
    cleanup();
    visit("q=a");
    render(<SearchPage />);
    expect(screen.getByRole("status").textContent).toBe("Ingen resultater for “a”");
    cleanup();
    visit("q=an&type=users");
    render(<SearchPage />);
    expect(screen.getByRole("status").textContent).toBe("Ingen resultater for “an”");
  });

  // The server finds people only for someone signed in.
  it("offers a signed-out visitor no Personer, and reads a link's ?type=users as Alle", () => {
    me = { data: null, isPending: false };
    try {
      visit("q=nabo&type=users");
      render(<SearchPage />);
      expect(screen.queryByRole("button", { name: "Personer" })).toBeNull();
      expect(screen.getByRole("button", { name: "Alle" })).toHaveAttribute("aria-pressed", "true");
      expect(searched).toHaveBeenLastCalledWith("nabo", undefined, { inGroup: undefined, people: true });
    } finally {
      me = { data: { id: 1 }, isPending: false };
    }
  });

  /** "Søg i {gruppe}" (OSO-1282), carried here from the header's pill. */
  describe("inside one group", () => {
    beforeEach(() => {
      groupDoc = { data: { id: 42, slug: "strik", name: "Strikkeklubben" } };
    });
    afterEach(() => {
      groupDoc = {};
    });

    it("searches only the group named by ?gruppe=, and says so in a pill and the field's name", () => {
      visit("q=sokker&gruppe=42");
      render(<SearchPage />);
      expect(groupRefs.at(-1)).toBe("42");
      expect(searched).toHaveBeenLastCalledWith("sokker", undefined, { inGroup: 42, people: true });
      expect(screen.getByText("Søg i Strikkeklubben")).toBeDefined();
      expect(screen.getByRole("textbox", { name: "Søg i Strikkeklubben" })).toBeDefined();
      // Groups and people are not searched inside a group, so their chips are not offered.
      expect(screen.queryByRole("button", { name: "Grupper" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Personer" })).toBeNull();
    });

    it("keeps the group in the URL beside the term", () => {
      visit("gruppe=42");
      render(<SearchPage />);
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "sokker" } });
      settle();
      expect(replace).toHaveBeenCalledWith("/soeg?q=sokker&gruppe=42", { scroll: false });
    });

    it("searches everywhere again when the × is pressed, and drops the group from the URL", () => {
      visit("q=sokker&gruppe=42");
      render(<SearchPage />);
      fireEvent.click(screen.getByRole("button", { name: "Fjern afgrænsningen til Strikkeklubben" }));
      expect(screen.queryByText("Søg i Strikkeklubben")).toBeNull();
      expect(searched).toHaveBeenLastCalledWith("sokker", undefined, { inGroup: undefined, people: true });
      expect(document.activeElement).toBe(screen.getByRole("textbox"));
      settle();
      expect(replace).toHaveBeenCalledWith("/soeg?q=sokker", { scroll: false });
    });

    it("lets Backspace in the empty field remove the pill", () => {
      visit("gruppe=42");
      render(<SearchPage />);
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Backspace" });
      expect(screen.queryByText("Søg i Strikkeklubben")).toBeNull();
    });

    it.each(["groups", "users"])("starts on Alle when ?type=%s comes with a group, and stays there once the pill is gone", (type) => {
      visit(`q=sokker&type=${type}&gruppe=42`);
      render(<SearchPage />);
      expect(screen.getByRole("button", { name: "Alle" })).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(screen.getByRole("button", { name: "Fjern afgrænsningen til Strikkeklubben" }));
      expect(screen.getByRole("button", { name: "Alle" })).toHaveAttribute("aria-pressed", "true");
      expect(searched).toHaveBeenLastCalledWith("sokker", undefined, { inGroup: undefined, people: true });
    });

    it.each(["abc", "-3", "1.5", "1e3", "042", "99999999999999999999"])("is no scope for ?gruppe=%s", (raw) => {
      groupRefs.length = 0;
      visit(`q=sokker&gruppe=${raw}`);
      render(<SearchPage />);
      expect(groupRefs.every((ref) => ref === "")).toBe(true);
      expect(searched).toHaveBeenLastCalledWith("sokker", undefined, { inGroup: undefined, people: true });
    });

    it("searches everywhere when the group does not answer, rather than finding nothing without saying why", () => {
      groupDoc = { isError: true };
      visit("q=sokker&gruppe=42");
      render(<SearchPage />);
      expect(searched).toHaveBeenLastCalledWith("sokker", undefined, { inGroup: undefined, people: true });
      expect(screen.queryByText(/Søg i/)).toBeNull();
    });
  });

  // The answer arrives without a page change, so it is announced — from a
  // region that is there before the answer is.
  it("announces the number of results, and no results, in a live region", () => {
    visit("q=nabo");
    found = [
      { resultType: "group", id: 3, title: "Naboerne", slug: "3", privacyLevel: "public_group", coverImageUrl: null, permalink: "/grupper/3", createdAt: "2026-08-01T09:00:00.000Z" },
    ];
    const { unmount } = render(<SearchPage />);
    expect(screen.getByRole("status")).toHaveTextContent("1 resultat");
    unmount();

    found = [];
    render(<SearchPage />);
    expect(screen.getByRole("status")).toHaveTextContent("Ingen resultater for “nabo”");
  });
});
