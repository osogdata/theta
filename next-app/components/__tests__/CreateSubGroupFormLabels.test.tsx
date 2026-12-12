import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { ThetaError } from "@theta/api-client";
import { CreateSubGroupForm } from "../SubGroups";

const mutate = vi.hoisted(() => vi.fn());
const failure = vi.hoisted(() => ({ error: null as unknown }));
vi.mock("@/lib/hooks/useGroups", () => ({
  useCreateGroup: () => ({ mutateAsync: mutate, isPending: false, isError: failure.error != null, error: failure.error }),
}));

// Ids are branded (`EntityId<"group">`); a literal needs the cast.
type ParentId = NonNullable<ComponentProps<typeof CreateSubGroupForm>["parentId"]>;

beforeEach(() => {
  failure.error = null;
  mutate.mockReset();
  mutate.mockResolvedValue({});
});

/** The lock lets go when the create settles. */
const settle = () => act(async () => {});

describe("CreateSubGroupForm", () => {
  // 2026-12-10: the daily cap on new groups read as "Prøv igen", which was not what to do.
  it("shows the server's words for a refusal, and the generic text for a crash", () => {
    const cap = "Du kan højst oprette 10 offentlige eller private grupper i døgnet. Prøv igen senere.";
    failure.error = new ThetaError({ code: "rateLimited", message: cap, status: 429 });
    const { unmount } = render(<CreateSubGroupForm parentId={1 as unknown as ParentId} onClose={() => {}} />);
    expect(screen.getByText(cap)).toBeInTheDocument();
    unmount();
    failure.error = new ThetaError({ code: "internalError", message: "HTTP 500", status: 500 });
    render(<CreateSubGroupForm parentId={1 as unknown as ParentId} onClose={() => {}} />);
    expect(screen.getByText("Kunne ikke oprette undergruppe. Prøv igen.")).toBeInTheDocument();
  });

  it("ties each label to its field, so a screen reader names them", () => {
    render(<CreateSubGroupForm parentId={1 as unknown as ParentId} onClose={() => {}} />);
    expect(screen.getByLabelText("Navn").tagName).toBe("INPUT");
    expect(screen.getByLabelText("Beskrivelse (valgfri)").tagName).toBe("INPUT");
  });

  it("asks one question instead of Synlighed, the parent's members first (D17, D5)", () => {
    render(<CreateSubGroupForm parentId={1 as unknown as ParentId} parentName="Horne Land" onClose={() => {}} />);
    expect(screen.queryByLabelText("Synlighed")).not.toBeInTheDocument();
    const group = screen.getByRole("group", { name: "Hvem kan finde og blive medlem?" });
    const answers = [
      "Medlemmer af Horne Land",
      "Medlemmer af Horne Land, efter godkendelse",
      "Alle på Theta",
      "Alle på Theta, efter godkendelse",
      "Kun inviterede",
    ];
    expect(within(group).getAllByRole("radio")).toEqual(answers.map((name) => screen.getByRole("radio", { name })));
    expect(screen.getByRole("radio", { name: "Medlemmer af Horne Land" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Medlemmer af Horne Land" })).toHaveAccessibleDescription(
      "De kan finde gruppen, læse med og blive medlem.",
    );
    // No approval switch in the create form, as before.
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("sends each answer as its audience and level", async () => {
    render(<CreateSubGroupForm parentId={1 as unknown as ParentId} parentName="Horne Land" onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("Navn"), { target: { value: "Grill" } });
    const cases = [
      ["Medlemmer af Horne Land", "members_only", "public_group"],
      ["Medlemmer af Horne Land, efter godkendelse", "members_only", "private_group"],
      ["Alle på Theta", "open", "public_group"],
      ["Alle på Theta, efter godkendelse", "open", "private_group"],
      ["Kun inviterede", "members_only", "secret_group"],
    ] as const;
    for (const [answer, audience, privacyLevel] of cases) {
      fireEvent.click(screen.getByRole("radio", { name: answer }));
      fireEvent.click(screen.getByRole("button", { name: "Opret" }));
      expect(mutate.mock.calls.at(-1)![0]).toEqual({ name: "Grill", description: null, parentGroupId: 1, audience, privacyLevel });
      await settle();
    }
  });

  // OSO-1385: the same new group as Opret gruppe's on the web and in the app (CREATE_DEFAULTS).
  it("keeps Synlighed for a new top-level group, at Privat, and sends Opret gruppe's defaults", async () => {
    render(<CreateSubGroupForm onClose={() => {}} />);
    expect(screen.getByLabelText("Synlighed").tagName).toBe("SELECT");
    const options = within(screen.getByLabelText("Synlighed")).getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["Offentlig", "Privat", "Skjult"]);
    expect((screen.getByLabelText("Synlighed") as HTMLSelectElement).value).toBe("private_group");
    fireEvent.change(screen.getByLabelText("Navn"), { target: { value: " Klub " } });
    fireEvent.click(screen.getByRole("button", { name: "Opret" }));
    expect(mutate.mock.calls.at(-1)![0]).toEqual({
      name: "Klub",
      description: null,
      privacyLevel: "private_group",
      // A Privat group approves its members.
      requiresApproval: true,
      coverImageUploadId: null,
      parentGroupId: null,
      baseLocation: null,
      hiddenTabs: ["dokumenter", "undergrupper"],
    });
    await settle();
  });

  it("starts with the caret in Navn, and sends one create for a double click", async () => {
    render(<CreateSubGroupForm parentId={1 as unknown as ParentId} parentName="Horne Land" onClose={() => {}} />);
    expect(screen.getByLabelText("Navn")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Navn"), { target: { value: "Grill" } });
    const opret = screen.getByRole("button", { name: "Opret" });
    fireEvent.click(opret);
    fireEvent.click(opret);
    expect(mutate).toHaveBeenCalledTimes(1);
    await settle();
    // A failed or finished create lets go: the next press is a new create.
    fireEvent.click(opret);
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  it("does not ask a new top-level group who it is for (channel mode)", () => {
    render(<CreateSubGroupForm onClose={() => {}} />);
    expect(screen.queryByRole("group", { name: "Hvem kan finde og blive medlem?" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Navn"), { target: { value: "Klub" } });
    fireEvent.click(screen.getByRole("button", { name: "Opret" }));
    expect(mutate.mock.calls.at(-1)![0]).not.toHaveProperty("audience");
  });
});
