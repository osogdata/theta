import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FeedSortMenu } from "../FeedSortMenu";

describe("FeedSortMenu", () => {
  it("names the current order on its trigger and hands back the one chosen", () => {
    const onChange = vi.fn();
    render(<FeedSortMenu sort="newest" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Sortér opslag: Seneste opslag" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Seneste kommentarer" }));
    expect(onChange).toHaveBeenCalledWith("recent_comments");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("offers the latest posts and the latest comments, not Populært (OSO-1478)", () => {
    render(<FeedSortMenu sort="newest" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Sortér opslag: Seneste opslag" }));
    const rows = screen.getAllByRole("menuitemcheckbox");
    expect(rows.map((item) => item.textContent)).toEqual(["Seneste opslag", "Seneste kommentarer"]);
    // The current order is told to a screen reader, not only by its tick.
    expect(rows.map((item) => item.getAttribute("aria-checked"))).toEqual(["true", "false"]);
  });
});
