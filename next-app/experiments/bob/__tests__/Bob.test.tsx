import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Group } from "@theta/api-client";

const bob = { data: undefined as { granted: boolean; enabled: boolean } | undefined };
const mutate = vi.fn();
const setBob = { mutate, isPending: false, isError: false, variables: undefined as boolean | undefined };

vi.mock("../useBob", async (importActual) => ({
  ...(await importActual<typeof import("../useBob")>()),
  useGroupBob: () => bob,
  useSetGroupBob: () => setBob,
}));

const { BobStage } = await import("../Bob");
const { BobSetting } = await import("../BobSetting");

const group = (administer = false) =>
  ({ id: 101, slug: "haven", can: { administer, readContent: true } }) as unknown as Group;

beforeEach(() => {
  // jsdom draws nothing; Bob's engine treats a missing context as "nothing to draw".
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  localStorage.clear();
  bob.data = undefined;
  mutate.mockReset();
  setBob.isPending = false;
  setBob.isError = false;
});

afterEach(() => vi.restoreAllMocks());

describe("BobStage", () => {
  it("is only the card and its tabs when the group does not have him", () => {
    bob.data = { granted: false, enabled: false };
    render(<BobStage group={group()}><p>kortet</p></BobStage>);
    expect(screen.getByText("kortet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Bob/ })).toBeNull();
  });

  it("comes after the card, so the card is read and tabbed to first", () => {
    bob.data = { granted: true, enabled: true };
    render(<BobStage group={group()}><button type="button">kortet</button></BobStage>);
    const [first, second] = screen.getAllByRole("button");
    expect(first?.textContent).toBe("kortet");
    expect(second?.getAttribute("aria-label")).toMatch(/gruppens fetaost/);
  });

  it("stays away while granted but not switched on", () => {
    bob.data = { granted: true, enabled: false };
    render(<BobStage group={group()}><p>kortet</p></BobStage>);
    expect(screen.queryByRole("button", { name: /Bob/ })).toBeNull();
  });

  it("shows Bob when granted and switched on, and he can be put to bed from his menu", () => {
    bob.data = { granted: true, enabled: true };
    render(<BobStage group={group()}><p>kortet</p></BobStage>);
    const handle = screen.getByRole("button", { name: /gruppens fetaost/ });
    fireEvent.contextMenu(handle, { clientX: 40, clientY: 40 });
    expect(screen.getByRole("menuitem", { name: "Læg Bob i seng" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("sleeps where this browser put him to bed, and wakes from the zzz", () => {
    bob.data = { granted: true, enabled: true };
    localStorage.setItem("theta:bob:asleep:101", "1");
    render(<BobStage group={group()}><p>kortet</p></BobStage>);
    expect(screen.queryByRole("button", { name: /gruppens fetaost/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Væk Bob" }));
    // Focus goes from the zzz to Bob, not to the page.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /gruppens fetaost/ }));
    expect(localStorage.getItem("theta:bob:asleep:101")).toBeNull();
  });
});

describe("BobSetting", () => {
  it("is not there for a group without the grant", () => {
    bob.data = { granted: false, enabled: false };
    const { container } = render(<BobSetting group={group(true)} />);
    expect(container.textContent).toBe("");
  });

  it("is not there for someone who does not administer the group", () => {
    bob.data = { granted: true, enabled: false };
    const { container } = render(<BobSetting group={group(false)} />);
    expect(container.textContent).toBe("");
  });

  it("lets an admin of a granted group switch him on", () => {
    bob.data = { granted: true, enabled: false };
    render(<BobSetting group={group(true)} />);
    expect(screen.getByText("Eksperimenter")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch"));
    expect(mutate).toHaveBeenCalledWith(true);
  });
});
