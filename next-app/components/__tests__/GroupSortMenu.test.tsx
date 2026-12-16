import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const push = vi.hoisted(() => vi.fn());
// The phone drawer reads the page it opened on (components/ui/Drawer.tsx).
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), usePathname: () => "/grupper" }));

import { GroupSortMenu } from "../GroupSortMenu";

describe("GroupSortMenu", () => {
  it("names the current order on its trigger and hands back the one chosen", () => {
    const onChange = vi.fn();
    render(<GroupSortMenu sort="recommended" onChange={onChange} />);
    const trigger = screen.getByRole("button", { name: "Sortér grupper: Anbefalet" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Største" }));
    expect(onChange).toHaveBeenCalledWith("largest");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("offers Anbefalet, Største, Nyeste and Nærmest, and no Mest aktive (OSO-1430)", () => {
    render(<GroupSortMenu sort="newest" onChange={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Sortér grupper: Nyeste" }));
    const orders = screen.getAllByRole("menuitemcheckbox");
    expect(orders.map((row) => row.textContent)).toEqual(["Anbefalet", "Største", "Nyeste", "Nærmest", "Kun offentlige grupper"]);
    // The current order is told to a screen reader, not only by its tick.
    expect(orders.map((row) => row.getAttribute("aria-checked"))).toEqual(["false", "false", "true", "false", "false"]);
    expect(screen.getAllByRole("menuitem").map((row) => row.textContent)).toEqual(["Sådan virker Anbefalet"]);
    expect(screen.queryByText("Mest aktive")).toBeNull();
  });

  it("holds its width with every order's word under the shown one, against the icon", () => {
    render(<GroupSortMenu sort="newest" onChange={() => {}} />);
    const sizer = screen.getByText("Anbefalet");
    expect(sizer.className).toContain("invisible");
    expect(sizer.parentElement!.className).toContain("text-left");
    expect(sizer.parentElement!.textContent).toContain("Største");
    expect(sizer.parentElement!.textContent).toContain("Nærmest");
  });

  it("toggles Kun offentlige as a checkable row, and says so on the trigger while it is on", () => {
    const onPublicOnlyChange = vi.fn();
    const { rerender } = render(<GroupSortMenu sort="recommended" onChange={() => {}} onPublicOnlyChange={onPublicOnlyChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Sortér grupper: Anbefalet" }));
    const row = screen.getByRole("menuitemcheckbox", { name: "Kun offentlige grupper" });
    expect(row).toHaveAttribute("aria-checked", "false");
    fireEvent.click(row);
    expect(onPublicOnlyChange).toHaveBeenCalledWith(true);

    rerender(<GroupSortMenu sort="recommended" onChange={() => {}} publicOnly onPublicOnlyChange={onPublicOnlyChange} />);
    const trigger = screen.getByRole("button", { name: "Sortér grupper: Anbefalet, kun offentlige" });
    expect(screen.getByTestId("public-only-dot")).toBeInTheDocument();
    fireEvent.click(trigger);
    const on = screen.getByRole("menuitemcheckbox", { name: "Kun offentlige grupper" });
    expect(on).toHaveAttribute("aria-checked", "true");
    fireEvent.click(on);
    expect(onPublicOnlyChange).toHaveBeenLastCalledWith(false);
  });

  it("opens the page that explains Anbefalet", () => {
    render(<GroupSortMenu sort="recommended" onChange={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Sortér grupper: Anbefalet" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Sådan virker Anbefalet" }));
    expect(push).toHaveBeenCalledWith("/om/anbefalet");
  });

  it("walks the checkable row with the arrow keys like any other", () => {
    render(<GroupSortMenu sort="recommended" onChange={() => {}} />);
    const trigger = screen.getByRole("button", { name: "Sortér grupper: Anbefalet" });
    fireEvent.keyDown(trigger, { key: "ArrowUp" });
    // ArrowUp opens on the last row; one more up lands on Kun offentlige.
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Sådan virker Anbefalet" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByRole("menuitemcheckbox", { name: "Kun offentlige grupper" }));
  });

  it("on the map: a filter's button with only Kun offentlige and the explainer, and its on-state", () => {
    const onPublicOnlyChange = vi.fn();
    const { rerender } = render(
      <GroupSortMenu sort="largest" onChange={() => {}} orders={false} onPublicOnlyChange={onPublicOnlyChange} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Filtrér grupper" }));
    expect(screen.getAllByRole("menuitem").map((row) => row.textContent)).toEqual(["Sådan virker Anbefalet"]);
    expect(screen.queryByRole("separator")).toBeNull();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Kun offentlige grupper" }));
    expect(onPublicOnlyChange).toHaveBeenCalledWith(true);

    rerender(<GroupSortMenu sort="largest" onChange={() => {}} orders={false} publicOnly onPublicOnlyChange={onPublicOnlyChange} />);
    expect(screen.getByRole("button", { name: "Filtrér grupper: kun offentlige" })).toBeTruthy();
    expect(screen.getByTestId("public-only-dot")).toBeInTheDocument();
  });

  it("on a computer holds the orders only: Kun offentlige and the explainer stand beside it", () => {
    // A computer: wide (`min-width`), and not a phone (`max-width`, lib/hooks/useIsDesktop.ts).
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width"), addEventListener() {}, removeEventListener() {} }));
    try {
      render(<GroupSortMenu sort="recommended" onChange={() => {}} />);
      fireEvent.click(screen.getByRole("button", { name: "Sortér grupper: Anbefalet" }));
      expect(screen.getAllByRole("menuitemcheckbox").map((row) => row.textContent)).toEqual(["Anbefalet", "Største", "Nyeste", "Nærmest"]);
      expect(screen.queryByRole("menuitem")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
