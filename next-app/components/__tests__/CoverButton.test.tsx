import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { CoverButton, CoverChip } from "../CoverButton";

/** OSO-1698: one "Skift coverbillede" on a group, a profile and an event. */
describe("CoverButton", () => {
  it("is a button named by its words, with the one look", () => {
    const onClick = vi.fn();
    render(<CoverButton label="Skift coverbillede" onClick={onClick} />);
    const button = screen.getByRole("button", { name: "Skift coverbillede" });
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
    for (const c of ["bg-black/60", "text-white", "rounded-[10px]", "high-contrast:bg-black", "high-contrast:border-white", "forced-colors:border"]) {
      expect(button.className).toContain(c);
    }
  });

  it("draws the same chip inside a cover that is itself the button", () => {
    const { container } = render(<CoverChip label="Skift coverbillede" />);
    const chip = container.firstElementChild!;
    expect(chip.tagName).toBe("SPAN");
    expect(chip.className).toContain("rounded-[10px]");
    expect(chip.querySelector("svg")).not.toBeNull();
  });
});
