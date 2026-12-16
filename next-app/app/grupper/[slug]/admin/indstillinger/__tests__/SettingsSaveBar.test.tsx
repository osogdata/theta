import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ThetaError, type Group } from "@theta/api-client";

/**
 * OSO-1493: while the settings have unsaved changes, a bar at the bottom of
 * the screen holds "Fortryd" and "Gem". Mocks as in SettingsBody.test.tsx.
 */

const group = vi.hoisted(() => ({ value: null as unknown }));
const save = vi.hoisted(() => ({
  mutate: vi.fn(),
  reset: vi.fn(),
  isPending: false,
  isSuccess: false,
  isError: false,
  error: null as unknown,
  variables: undefined as unknown,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/hooks/useGroupPage", () => ({ useV1Group: () => ({ data: group.value, isLoading: false, dataUpdatedAt: 1 }) }));
vi.mock("@/lib/hooks/useGroups", () => ({ useUpdateGroup: () => save, useDeleteGroup: () => save }));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/PlaceField", () => ({ PlaceField: () => null }));
/**
 * The editor as it behaves where it matters here: it draws `value` only when
 * it differs from the display text it last emitted (so a remount is what makes
 * it draw an unchanged text again), its draw reports the markdown it wrote,
 * which is not always the stored text (`* a` comes back `- a`), and an edit
 * reports the display text and the markdown: typing `**x**` is a bold `x`.
 */
vi.mock("@/components/RichTextInput", async () => {
  const { useEffect } = await import("react");
  /** What each editor (by its name) last drew or was typed, as the real one keeps it. */
  const emitted = new Map<string, string>();
  function RichTextInput({ value, onChange, onRawChange, ariaLabel = "" }: {
    value: string;
    onChange: (v: string) => void;
    onRawChange?: (raw: string) => void;
    ariaLabel?: string;
  }) {
    useEffect(() => {
      if (value === emitted.get(ariaLabel)) return;
      emitted.set(ariaLabel, value);
      if (value) onRawChange?.(value.replace(/^\* /gm, "- "));
    });
    useEffect(() => () => void emitted.delete(ariaLabel), [ariaLabel]);
    return (
      <textarea
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => {
          const display = e.target.value.replace(/\*\*/g, "");
          emitted.set(ariaLabel, display);
          onChange(display);
          onRawChange?.(e.target.value);
        }}
      />
    );
  }
  return { RichTextInput };
});
vi.mock("@/components/GroupRulesEditor", () => ({ GroupRulesEditor: () => null }));
vi.mock("@/components/GroupAdminFrame", () => ({ AdminPageTitle: () => null }));
vi.mock("@/components/TwoStepNudgeCard", () => ({ TwoStepNudgeCard: () => null }));
vi.mock("../AudienceSetting", () => ({ AudienceSetting: () => null }));
vi.mock("../MoveSection", () => ({ MoveSection: () => null }));
vi.mock("@/experiments/bob/BobSetting", () => ({ BobSetting: () => null }));

import { SettingsBody } from "../SettingsBody";

function g(over: Partial<Group> = {}): Group {
  return {
    id: 5,
    slug: "udvalg",
    name: "Udvalg",
    description: null,
    depth: 1,
    ancestors: [],
    privacyLevel: "public_group",
    requiresApproval: false,
    applicationQuestions: [],
    sidebarCards: [{ title: "FAQ", body: "Svar", bodyHtml: "<p>Svar</p>", bodyBlocks: [] }],
    can: { administer: true, move: false },
    ...over,
  } as Group;
}

const bar = () => screen.queryByRole("region", { name: "Du har ændringer, der ikke er gemt" });
const nameField = () => screen.getByDisplayValue(/^ ?(Udvalg|Nyt navn)( 2)? ?$/);

describe("the save bar on Indstillinger", () => {
  it("is not there until something changes, and appears for the name", () => {
    group.value = g();
    render(<SettingsBody slug="udvalg" />);
    expect(bar()).not.toBeInTheDocument();
    fireEvent.change(nameField(), { target: { value: "Nyt navn" } });
    expect(bar()).toBeInTheDocument();
    // Changed back by hand, there is nothing to save.
    fireEvent.change(nameField(), { target: { value: "Udvalg" } });
    expect(bar()).not.toBeInTheDocument();
  });

  it("appears for a change to the cards under Om", () => {
    group.value = g();
    render(<SettingsBody slug="udvalg" />);
    fireEvent.change(screen.getByRole("textbox", { name: "Titel på infokort 1" }), { target: { value: "Links" } });
    expect(bar()).toBeInTheDocument();
  });

  it("Fortryd puts back the saved values and goes", () => {
    group.value = g();
    render(<SettingsBody slug="udvalg" />);
    fireEvent.change(nameField(), { target: { value: "Nyt navn" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Titel på infokort 1" }), { target: { value: "Links" } });
    fireEvent.click(within(bar()!).getByRole("button", { name: "Fortryd" }));
    expect(bar()).not.toBeInTheDocument();
    expect(nameField()).toHaveValue("Udvalg");
    expect(screen.getByRole("textbox", { name: "Titel på infokort 1" })).toHaveValue("FAQ");
  });

  it("Gem sends the change, and the bar goes once the group says it is saved", () => {
    save.mutate.mockClear();
    group.value = g();
    const { rerender } = render(<SettingsBody slug="udvalg" />);
    fireEvent.change(nameField(), { target: { value: "Nyt navn" } });
    fireEvent.click(within(bar()!).getByRole("button", { name: "Gem" }));
    expect(save.mutate).toHaveBeenCalledOnce();
    expect(save.mutate.mock.calls[0]![0]).toEqual({ name: "Nyt navn" });

    group.value = g({ name: "Nyt navn" });
    rerender(<SettingsBody slug="udvalg" />);
    expect(bar()).not.toBeInTheDocument();
  });

  /** The server's answer to the first save: `onSuccess`, as the mutation calls it. */
  function answer(over: Partial<Group>) {
    const [sent, options] = save.mutate.mock.calls[0]! as [object, { onSuccess: (g: Group, sent: object) => void }];
    act(() => options.onSuccess(g(over), sent));
  }
  const about = () => screen.getByRole("textbox", { name: "Om gruppen" });
  const cardText = () => screen.getByRole("textbox", { name: "Tekst på infokort 1" });

  it("is clean after a save the server trimmed, from its answer alone", () => {
    save.mutate.mockClear();
    group.value = g({ requiresApproval: true });
    render(<SettingsBody slug="udvalg" />);
    fireEvent.change(nameField(), { target: { value: " Nyt navn " } });
    fireEvent.click(screen.getByRole("button", { name: /Tilføj spørgsmål/ }));
    fireEvent.change(screen.getByPlaceholderText("Spørgsmål 1"), { target: { value: " Hvorfor? " } });
    fireEvent.click(within(bar()!).getByRole("button", { name: "Gem" }));
    expect(save.mutate.mock.calls[0]![0]).toEqual({ name: " Nyt navn ", applicationQuestions: ["Hvorfor?"] });
    answer({ requiresApproval: true, name: "Nyt navn", applicationQuestions: ["Hvorfor?"] });
    expect(bar()).not.toBeInTheDocument();
  });

  it("keeps what is typed while a save is on its way, and still counts it", () => {
    save.mutate.mockClear();
    group.value = g();
    render(<SettingsBody slug="udvalg" />);
    fireEvent.change(nameField(), { target: { value: "Nyt navn" } });
    fireEvent.click(within(bar()!).getByRole("button", { name: "Gem" }));
    fireEvent.change(nameField(), { target: { value: "Nyt navn 2" } });
    answer({ name: "Nyt navn" });
    expect(nameField()).toHaveValue("Nyt navn 2");
    expect(bar()).toBeInTheDocument();
  });

  it("opens clean when the editor draws the description and a card's text in other markdown", () => {
    save.mutate.mockClear();
    group.value = g({
      description: "* en\n* to",
      sidebarCards: [{ kind: "text", title: "FAQ", body: "* svar", bodyHtml: "<ul><li>svar</li></ul>", bodyBlocks: [] }],
    });
    render(<SettingsBody slug="udvalg" />);
    expect(bar()).not.toBeInTheDocument();

    fireEvent.change(about(), { target: { value: "Ny tekst" } });
    fireEvent.click(within(bar()!).getByRole("button", { name: "Gem" }));
    // Only the description: the card was drawn, not changed.
    expect(save.mutate.mock.calls[0]![0]).toEqual({ description: "Ny tekst" });
  });

  it("sees an edit of the description after Fortryd, and after a save", () => {
    save.mutate.mockClear();
    group.value = g({ description: "Hej" });
    render(<SettingsBody slug="udvalg" />);
    fireEvent.change(nameField(), { target: { value: "Nyt navn" } });
    fireEvent.click(within(bar()!).getByRole("button", { name: "Fortryd" }));
    expect(bar()).not.toBeInTheDocument();
    fireEvent.change(about(), { target: { value: "Hej verden" } });
    expect(bar()).toBeInTheDocument();

    fireEvent.click(within(bar()!).getByRole("button", { name: "Gem" }));
    answer({ description: "Hej verden" });
    expect(bar()).not.toBeInTheDocument();
    fireEvent.change(about(), { target: { value: "Hej verden!" } });
    expect(bar()).toBeInTheDocument();
  });

  it("counts a change of formatting alone in a card's text, and sends the cards", () => {
    save.mutate.mockClear();
    group.value = g();
    render(<SettingsBody slug="udvalg" />);
    fireEvent.change(cardText(), { target: { value: "**Svar**" } });
    expect(bar()).toBeInTheDocument();
    fireEvent.click(within(bar()!).getByRole("button", { name: "Gem" }));
    expect(save.mutate.mock.calls[0]![0]).toEqual({ sidebarCards: [{ title: "FAQ", body: "**Svar**" }] });
  });

  it("Fortryd draws a description's saved text again after a change of formatting alone", () => {
    group.value = g({ description: "Hej" });
    render(<SettingsBody slug="udvalg" />);
    const editor = about();
    fireEvent.change(editor, { target: { value: "**Hej**" } });
    expect(bar()).toBeInTheDocument();
    fireEvent.click(within(bar()!).getByRole("button", { name: "Fortryd" }));
    expect(bar()).not.toBeInTheDocument();
    // A new editor: its display text had not moved, so only a fresh one draws "Hej" without the bold.
    expect(about()).not.toBe(editor);
    expect(about()).toHaveValue("Hej");
  });

  it("says why a save failed in the bar, until the form is changed again", () => {
    Object.assign(save, {
      isError: true,
      error: new ThetaError({ code: "validation", message: "Hvert kort skal have en tekst.", status: 422, fields: [] }),
      variables: { name: "Nyt navn" },
    });
    try {
      group.value = g();
      render(<SettingsBody slug="udvalg" />);
      fireEvent.change(nameField(), { target: { value: "Nyt navn" } });
      expect(within(bar()!).getByText("Hvert kort skal have en tekst.")).toBeInTheDocument();
      fireEvent.change(nameField(), { target: { value: "Nyt navn 2" } });
      expect(within(bar()!).queryByText("Hvert kort skal have en tekst.")).not.toBeInTheDocument();
    } finally {
      Object.assign(save, { isError: false, error: null, variables: undefined });
    }
  });
});
