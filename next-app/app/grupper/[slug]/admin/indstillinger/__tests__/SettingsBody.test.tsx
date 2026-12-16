import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ThetaError, type Group } from "@theta/api-client";

/**
 * The privacy control follows the server's level after a detach (D13,
 * OSO-1361): the move keeps the group's id, so seeding per id alone left
 * the old level highlighted. A sub-group has no privacy control: its one
 * question (AudienceSetting, D17) sets the level.
 */

const group = vi.hoisted(() => ({ value: null as unknown }));
const idle = { mutate: vi.fn(), isPending: false, isSuccess: false, isError: false, error: null as unknown };

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/hooks/useGroupPage", () => ({ useV1Group: () => ({ data: group.value, isLoading: false }) }));
vi.mock("@/lib/hooks/useGroups", () => ({ useUpdateGroup: () => idle, useDeleteGroup: () => idle }));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/PlaceField", () => ({ PlaceField: ({ error }: { error?: string }) => (error ? <p>{error}</p> : null) }));
vi.mock("@/components/RichTextInput", () => ({ RichTextInput: () => null }));
vi.mock("@/components/GroupRulesEditor", () => ({ GroupRulesEditor: () => null }));
vi.mock("@/components/GroupAdminFrame", () => ({ AdminPageTitle: () => null }));
vi.mock("@/components/TwoStepNudgeCard", () => ({ TwoStepNudgeCard: () => null }));
vi.mock("../AudienceSetting", () => ({ AudienceSetting: () => <div data-testid="who" /> }));
vi.mock("../MoveSection", () => ({ MoveSection: () => null }));
vi.mock("@/experiments/bob/BobSetting", () => ({ BobSetting: () => null }));

import { SettingsBody } from "../SettingsBody";

function g(over: Partial<Group> = {}): Group {
  return {
    id: 5,
    slug: "udvalg",
    name: "Udvalg",
    description: null,
    depth: 2,
    privacyLevel: "private_group",
    requiresApproval: false,
    applicationQuestions: [],
    sidebarCards: [],
    ancestors: [{ id: 1, slug: "horne", name: "Horne Land", depth: 1 }],
    can: { administer: true, move: true },
    ...over,
  } as Group;
}

describe("the privacy control in Settings", () => {
  it("shows the level the server answers after a detach changed it, under the same id", () => {
    group.value = g();
    const { rerender } = render(<SettingsBody slug="udvalg" />);
    // A sub-group answers its one question instead (D17).
    expect(screen.getByTestId("who")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Privat" })).not.toBeInTheDocument();

    // The detach's refetch: same group, now top level and Offentlig.
    group.value = g({ depth: 1, ancestors: [], privacyLevel: "public_group" });
    rerender(<SettingsBody slug="udvalg" />);
    expect(screen.queryByTestId("who")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Offentlig" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Privat" })).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the plain warning for a top-level group", () => {
    group.value = g({ depth: 1, ancestors: [] });
    render(<SettingsBody slug="udvalg" />);
    fireEvent.click(screen.getByRole("button", { name: "Offentlig" }));
    expect(within(screen.getByRole("dialog")).getByText(
      "Gruppen bliver offentlig. Alle kan nu se og deltage i gruppen uden godkendelse.",
    )).toBeInTheDocument();
  });
});

describe("Kræver godkendelse on a sub-group (D17)", () => {
  const approval = () => screen.queryByRole("switch", { name: "Kræver godkendelse" });

  it("shows the server's value again after the level changed and came back (review #908)", () => {
    group.value = g({ audience: "members_only", privacyLevel: "public_group", requiresApproval: false });
    const { rerender } = render(<SettingsBody slug="udvalg" />);
    expect(approval()).toHaveAttribute("aria-checked", "false");
    // "efter godkendelse": the server forces approval on.
    group.value = g({ audience: "members_only", privacyLevel: "private_group", requiresApproval: true });
    rerender(<SettingsBody slug="udvalg" />);
    // Back to a public answer with approval left on (an older client's PATCH): the switch says so.
    group.value = g({ audience: "members_only", privacyLevel: "public_group", requiresApproval: true });
    rerender(<SettingsBody slug="udvalg" />);
    expect(approval()).toHaveAttribute("aria-checked", "true");
  });

  it("is a choice while one of the two public answers is saved", () => {
    for (const audience of ["members_only", "open"] as const) {
      group.value = g({ audience, privacyLevel: "public_group" });
      const { unmount } = render(<SettingsBody slug="udvalg" />);
      expect(approval()).toBeInTheDocument();
      unmount();
    }
  });

  it("is not shown for an answer that always approves, nor the top-level note about it", () => {
    for (const privacyLevel of ["private_group", "secret_group"] as const) {
      group.value = g({ audience: "members_only", privacyLevel });
      const { unmount } = render(<SettingsBody slug="udvalg" />);
      expect(approval()).not.toBeInTheDocument();
      expect(screen.queryByText(/Godkendelse er påkrævet/)).not.toBeInTheDocument();
      unmount();
    }
  });
});

/** OSO-594: the cards under Om are saved whole with the rest, and only when they changed. */
describe("Infokort under Om", () => {
  const card = { kind: "text" as const, title: "Nyttige links", body: "[Kort](https://ogtal.dk)", bodyHtml: "<p>x</p>", bodyBlocks: [] };

  it("sends the edited list, and leaves an unchanged one out", () => {
    idle.mutate.mockClear();
    group.value = g({ depth: 1, ancestors: [], sidebarCards: [card] });
    render(<SettingsBody slug="udvalg" />);
    const save = () => fireEvent.click(screen.getByRole("button", { name: "Gem indstillinger" }));
    save();
    expect(idle.mutate.mock.calls[0]![0]).not.toHaveProperty("sidebarCards");

    fireEvent.change(screen.getByRole("textbox", { name: "Titel på infokort 1" }), { target: { value: "FAQ" } });
    save();
    expect(idle.mutate.mock.calls[1]![0]).toMatchObject({ sidebarCards: [{ title: "FAQ", body: card.body }] });

    fireEvent.click(screen.getByRole("button", { name: "Fjern infokort 1" }));
    save();
    expect(idle.mutate.mock.calls[2]![0]).toMatchObject({ sidebarCards: [] });
  });

  it("a save of another field never sends the cards, even from a copy that lacks them", () => {
    for (const sidebarCards of [[card], undefined]) {
      idle.mutate.mockClear();
      group.value = g({ depth: 1, ancestors: [], sidebarCards });
      const { unmount } = render(<SettingsBody slug="udvalg" />);
      fireEvent.change(screen.getByDisplayValue(g().name), { target: { value: "Nyt navn" } });
      fireEvent.click(screen.getByRole("button", { name: "Gem indstillinger" }));
      expect(idle.mutate.mock.calls[0]![0]).toHaveProperty("name", "Nyt navn");
      expect(idle.mutate.mock.calls[0]![0]).not.toHaveProperty("sidebarCards");
      unmount();
    }
  });

  it("shows and keeps the cards of a group first seeded from a list row", () => {
    idle.mutate.mockClear();
    // A my-groups row carries the cards too (OSO-594 round 2).
    group.value = g({ depth: 1, ancestors: [], sidebarCards: [card] });
    render(<SettingsBody slug="udvalg" />);
    expect(screen.getByRole("textbox", { name: "Titel på infokort 1" })).toHaveValue(card.title);
    fireEvent.click(screen.getByRole("button", { name: /Tilføj infokort/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Titel på infokort 2" }), { target: { value: "FAQ" } });
    fireEvent.click(screen.getByRole("button", { name: "Gem indstillinger" }));
    expect(idle.mutate.mock.calls[0]![0].sidebarCards?.[0]).toEqual({ title: card.title, body: card.body });
  });

  /** OSO-1510: a list card is edited on the group page; here it is left out of the editor and sent back where it was. */
  it("keeps a list card in its place, out of the editor", () => {
    idle.mutate.mockClear();
    const list = { kind: "groups" as const, title: "Anbefalede grupper", body: "", bodyHtml: "", bodyBlocks: [], groupIds: [7 as Group["id"]] };
    group.value = g({ depth: 1, ancestors: [], sidebarCards: [list, card] });
    render(<SettingsBody slug="udvalg" />);
    expect(screen.getByRole("textbox", { name: "Titel på infokort 1" })).toHaveValue(card.title);
    expect(screen.queryByRole("textbox", { name: "Titel på infokort 2" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Titel på infokort 1" }), { target: { value: "FAQ" } });
    fireEvent.click(screen.getByRole("button", { name: "Gem indstillinger" }));
    expect(idle.mutate.mock.calls[0]![0].sidebarCards).toEqual([
      { kind: "groups", title: "Anbefalede grupper", groupIds: [7] },
      { title: "FAQ", body: card.body },
    ]);
  });
});

describe("a refused pin", () => {
  it("is said once, under the place field, not again by the save button", () => {
    const message = "Nålen skal sidde i Danmark.";
    Object.assign(idle, {
      isError: true,
      error: new ThetaError({ code: "pinOutsideDenmark", message: "x", status: 422, fields: [{ path: "point", code: "badRequest", message }] }),
    });
    try {
      group.value = g({ depth: 1, ancestors: [] });
      render(<SettingsBody slug="udvalg" />);
      expect(screen.getAllByText(message)).toHaveLength(1);
    } finally {
      Object.assign(idle, { isError: false, error: null });
    }
  });
});
