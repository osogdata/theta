import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ActionMenu, ActionMenuItem, ActionMenuNote } from "@/components/ui/ActionMenu";
import { Switch } from "@/components/ui/Switch";
import { axeViolations } from "./axe";

/** The ⋮ menu, open, and a settings switch, on and off (as ui/__tests__ render them). */
describe("axe: controls", () => {
  it("does find a break: a picture with no alt, a button with no name, a hidden file picker left alone", async () => {
    const { container } = render(
      <div>
        {/* eslint-disable-next-line jsx-a11y/alt-text, @next/next/no-img-element */}
        <img src="/x.png" />
        <button type="button" />
        <input type="file" className="hidden" />
      </div>,
    );
    const found = await axeViolations(container);
    expect(found.map((v) => v.split(" ")[0])).toEqual(["button-name", "image-alt"]);
  });

  it("finds nothing in the ⋮ menu, open", async () => {
    const { container } = render(
      <ActionMenu label="Handlinger for opslag fra Peter">
        <ActionMenuItem onSelect={() => {}}>Redigér</ActionMenuItem>
        <ActionMenuItem onSelect={() => {}} destructive>
          Slet
        </ActionMenuItem>
        <ActionMenuNote>Kun du kan se dette.</ActionMenuNote>
      </ActionMenu>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Handlinger for opslag fra Peter" }));
    expect(screen.getByRole("menuitem", { name: "Redigér" })).toBeVisible();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("finds nothing in a settings switch, on and off", async () => {
    const { container } = render(
      <div>
        <Switch checked={false} onChange={() => {}} aria-label="Push-beskeder" />
        <Switch checked onChange={() => {}} aria-label="E-mail om nye opslag" />
      </div>,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
