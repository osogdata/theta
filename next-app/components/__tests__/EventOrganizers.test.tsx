import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MY_GROUPS_KEY } from "@/lib/hooks/myGroupsKey";
import { ThetaError, type Group } from "@theta/api-client";
import type { ThetaEvent } from "@/lib/hooks/useEvents";

const muteMutate = vi.fn();
const editorMutate = vi.fn();
/** What the two writes report back, beyond `mutate`; a test sets a failure here. */
let muteState: Record<string, unknown> = {};
let editorState: Record<string, unknown> = {};
const searchedIn = vi.fn();
vi.mock("@/lib/hooks/useEventOrganizers", () => ({
  useSetEventMuted: () => ({ mutate: muteMutate, isSuccess: false, isError: false, ...muteState }),
  useSetEventEditor: () => ({ mutate: editorMutate, isPending: false, isError: false, ...editorState }),
}));
vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => true }));
/** "Ny gruppe" (OSO-1385): the create answers with the new group, as the server does. */
const createGroup = vi.fn(
  async (body: { name: string }, options?: { onSuccess?: (group: Group) => void }) => {
    const made = { id: 40, slug: "40", name: body.name } as unknown as Group;
    options?.onSuccess?.(made);
    return made;
  },
);
vi.mock("@/lib/hooks/useGroups", async (orig) => ({
  ...(await orig<typeof import("@/lib/hooks/useGroups")>()),
  useCreateGroup: () => ({ mutateAsync: createGroup, isPending: false, isError: false }),
}));
vi.mock("@/lib/hooks/useUserSearch", () => ({
  useUserSearch: (term: string, groupId: number | undefined, _engaged: boolean, eventId?: number | null) => {
    searchedIn(groupId, eventId ?? null);
    return term ? [{ id: 7, name: "Bo Bendtsen", avatar: { small: "", medium: "", large: "" } }, person(2, "Ada")] : [];
  },
}));

import { EventOrganizers, organizers } from "../EventOrganizers";
import { EventActionsMenu } from "../EventActionsMenu";
import { EventEditorsField, OrganizerField } from "../EventOrganizerFields";

/**
 * WHO ORGANIZES AN EVENT, ON THE WEB (OSO-1228): "Arrangeret af" — the group
 * alone, or the creator and the co-editors — the "…" menu's mute, the
 * Arrangør field's choices, and the Redaktører picker.
 */

function person(id: number, name: string) {
  return { id, name, avatar: { small: "", medium: "", large: "" } };
}

const base = {
  id: 8,
  createdBy: person(2, "Ada"),
  editors: [person(3, "Bo")],
  hostGroup: null,
  muted: false,
  groups: [{ id: 20, slug: "20", name: "Haven" }],
  discussionGroupId: 20,
  can: { manageEditors: true },
} as unknown as ThetaEvent;

const group = (id: number, name: string, role: "admin" | "member") =>
  ({ id, name, viewerMembership: { status: "active", role } }) as unknown as Group;

beforeEach(() => {
  muteMutate.mockReset();
  editorMutate.mockReset();
  searchedIn.mockReset();
  muteState = {};
  editorState = {};
});

describe("Arrangeret af", () => {
  it("names the creator and the co-editors, each a link to their profile", () => {
    render(<EventOrganizers event={base} />);
    expect(screen.getByText("Arrangeret af")).toBeDefined();
    expect(screen.getByRole("link", { name: "Ada" }).getAttribute("href")).toBe("/profil/2");
    expect(screen.getByRole("link", { name: "Bo" }).getAttribute("href")).toBe("/profil/3");
  });

  it("names only the group when a group organizes it", () => {
    const event = { ...base, hostGroup: { id: 20, slug: "20", name: "Haven", imageUrl: null } } as ThetaEvent;
    render(<EventOrganizers event={event} />);
    expect(screen.getByRole("link", { name: "Haven" }).getAttribute("href")).toBe("/grupper/20");
    expect(screen.queryByText("Ada")).toBeNull();
    expect(organizers(event).map((o) => o.name)).toEqual(["Haven"]);
  });

  it("draws nothing when nobody is left to name", () => {
    const { container } = render(<EventOrganizers event={{ ...base, createdBy: null, editors: [] }} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("the … menu", () => {
  it("switches the notifications off, and on again", () => {
    const { rerender } = render(<EventActionsMenu event={base} />);
    fireEvent.click(screen.getByRole("button", { name: "Handlinger for begivenheden" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Slå notifikationer fra" }));
    expect(muteMutate).toHaveBeenCalledWith(true);

    rerender(<EventActionsMenu event={{ ...base, muted: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Handlinger for begivenheden" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Slå notifikationer til" }));
    expect(muteMutate).toHaveBeenCalledWith(false);
  });

  it("says so when the switch failed (M3)", () => {
    muteState = { isError: true, error: new Error("offline") };
    render(<EventActionsMenu event={base} />);
    expect(screen.getByRole("alert").textContent).toBe("Notifikationerne kunne ikke ændres. Prøv igen.");
  });
});

describe("Arrangør", () => {
  const groups = [group(20, "Haven", "admin"), group(21, "Køkkenet", "member")];
  const field = (props: Partial<React.ComponentProps<typeof OrganizerField>> = {}) => (
    <OrganizerField
      groupId={20 as never}
      onGroupChange={vi.fn()}
      hostGroupId={null}
      onHostChange={vi.fn()}
      myGroups={groups}
      viewerId={2}
      emptyText="Du er ikke medlem af nogen grupper endnu."
      {...props}
    />
  );
  const choices = () => screen.queryAllByRole("radio").map((r) => r.closest("label")!.textContent);

  // An edit's groups in ONE search, the first the Arrangør (OSO-1488).
  it("searches an edit's groups in one field, past the first only those the reader administers", () => {
    const onGroupsChange = vi.fn();
    render(field({ onGroupsChange, groupIds: [20 as never], editEvent: base }));
    const search = screen.getByRole("combobox", { name: "Arrangør *" });
    fireEvent.focus(search);
    const kokkenet = within(screen.getByRole("listbox", { name: "Forslag" })).getByRole("option", { name: /^Køkkenet/ });
    expect(kokkenet).toHaveAttribute("aria-disabled", "true");
    expect(kokkenet).toHaveTextContent("Kun grupper, du er admin af.");
    expect(screen.getByText("Den første gruppe er arrangør. Flere grupper kan kun være nogle, du er admin af.")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Fjern Haven" }));
    expect(onGroupsChange).toHaveBeenCalledWith([]);
  });

  // OSO-1714: a new event's is searched for; a pick takes the chosen one's place, ✕ empties it.
  it("searches a new event's among the reader's groups", () => {
    const onGroupChange = vi.fn();
    const onClear = vi.fn();
    render(field({ onGroupChange, onClear }));
    const search = screen.getByRole("combobox", { name: "Arrangør *" });
    fireEvent.focus(search);
    // Haven is chosen already: only Køkkenet is offered.
    const offered = within(screen.getByRole("listbox", { name: "Forslag" })).getAllByRole("option");
    expect(offered.map((o) => o.textContent)).toEqual([expect.stringContaining("Køkkenet")]);
    fireEvent.click(offered[0]!);
    expect(onGroupChange).toHaveBeenCalledWith(21);

    fireEvent.click(screen.getByRole("button", { name: "Fjern Haven" }));
    expect(onClear).toHaveBeenCalled();
  });

  it("offers Vises som the group or Mig to an admin of it", () => {
    const onHostChange = vi.fn();
    render(field({ onHostChange }));
    expect(screen.getByRole("group", { name: "Vises som" })).toBeDefined();
    expect(choices()).toEqual(["Haven", "Mig"]);
    expect((screen.getByRole("radio", { name: "Mig" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Haven" }));
    expect(onHostChange).toHaveBeenCalledWith(20);
  });

  it("says why there is no choice to a member who is not an admin", () => {
    render(field({ groupId: 21 as never }));
    expect(screen.queryAllByRole("radio")).toEqual([]);
    expect(screen.getByText("Kun admins kan lade gruppen stå som arrangør.")).toBeDefined();
  });

  it("is locked on an organizing group the reader does not administer", () => {
    const event = { ...base, hostGroup: { id: 21, slug: "21", name: "Køkkenet", imageUrl: null } } as ThetaEvent;
    render(field({ groupId: 21 as never, groupIds: [21 as never], hostGroupId: 21 as never, editEvent: event, viewerId: 9 }));
    expect(screen.getByText("Køkkenet", { selector: "span" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Fjern Køkkenet" })).toBeNull();
    expect(screen.getByText("Vises som:").parentElement!.textContent).toBe("Vises som: Køkkenet");
    expect(screen.getByText("Kun gruppens administratorer kan ændre arrangøren.")).toBeDefined();
  });

  it("names an edit's group the reader is not in, and does not let it be moved", () => {
    const event = { ...base, groups: [{ id: 30, slug: "30", name: "Hemmelig" }] } as unknown as ThetaEvent;
    render(field({ groupId: 30 as never, groupIds: [30 as never], editEvent: event }));
    expect(screen.getByText("Hemmelig")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Fjern Hemmelig" })).toBeNull();
  });

  it("says why there is nothing to choose from", () => {
    render(field({ groupId: undefined, myGroups: [] }));
    expect(screen.queryByLabelText("Arrangør *", { selector: "select" })).toBeNull();
    expect(screen.getByText("Du er ikke medlem af nogen grupper endnu.")).toBeDefined();
  });

  // L3: neither a blank choice nor a "Mig" that is not yet known to be true.
  it("names the creator's choice when the creator is gone, and while the reader is loading", () => {
    const optionsFor = (event: ThetaEvent, viewerId: number | undefined) => {
      const { unmount } = render(field({ editEvent: event, viewerId }));
      const texts = choices();
      unmount();
      return texts;
    };
    expect(optionsFor({ ...base, createdBy: null } as ThetaEvent, undefined)).toEqual(["Haven", "Ingen gruppe"]);
    expect(optionsFor(base, undefined)).toEqual(["Haven", "Ada"]);
    expect(optionsFor(base, 2)).toEqual(["Haven", "Mig"]);
  });
});

/**
 * "NY GRUPPE" (OSO-1385): groups stay required for an event, so the Arrangør
 * field makes one in place, in a dialog over the form, and comes back with it
 * chosen. Arne had to leave a half-written event to make a group first.
 */
describe("Arrangør: Ny gruppe", () => {
  const haven = group(20, "Haven", "admin");
  const made = group(40, "Kooperativisme", "admin");
  const UNLISTED = "Gruppen er oprettet, men kunne ikke vælges endnu. Den bliver valgt, så snart listen er hentet.";

  /** `listed`: what Mine grupper reads as after the create. */
  const setup = (props: Partial<React.ComponentProps<typeof OrganizerField>> = {}, listed: Group[] = [haven]) => {
    // No retries: the re-read answers at once, as a failed one would after them.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(MY_GROUPS_KEY, listed);
    const field = (more: Partial<React.ComponentProps<typeof OrganizerField>>) => (
      <QueryClientProvider client={client}>
        <OrganizerField
          groupId={undefined}
          onGroupChange={vi.fn()}
          hostGroupId={null}
          onHostChange={vi.fn()}
          myGroups={[haven]}
          viewerId={2}
          emptyText="Du er ikke medlem af nogen grupper endnu."
          canCreateGroup
          {...props}
          {...more}
        />
      </QueryClientProvider>
    );
    const view = render(field({}));
    return { rerender: (more: Partial<React.ComponentProps<typeof OrganizerField>>) => view.rerender(field(more)) };
  };
  const create = (name: string) => {
    fireEvent.click(screen.getByRole("button", { name: "+ Ny gruppe" }));
    fireEvent.change(screen.getByLabelText("Navn"), { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: "Opret" }));
  };

  beforeEach(() => {
    createGroup.mockClear();
  });

  it("offers Ny gruppe as a button under the search, not in it", () => {
    const onGroupChange = vi.fn();
    setup({ onGroupChange });
    fireEvent.focus(screen.getByRole("combobox", { name: "Arrangør *" }));
    expect(screen.queryByRole("option", { name: /Ny gruppe/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "+ Ny gruppe" }));
    expect(screen.getByRole("dialog", { name: "Ny gruppe" })).toBeDefined();
    expect(onGroupChange).not.toHaveBeenCalled();
  });

  it("on a new event, chooses the group it made in the search's chip", async () => {
    const onGroupChange = vi.fn();
    const { rerender } = setup({ onGroupChange }, [haven, made]);
    expect(screen.getByRole("combobox", { name: "Arrangør *" })).toBeDefined();
    create("Kooperativisme");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    rerender({ onGroupChange, myGroups: [haven, made] });
    expect(onGroupChange).toHaveBeenCalledWith(40);
    rerender({ onGroupChange, myGroups: [haven, made], groupId: 40 as never });
    expect(within(screen.getByRole("combobox", { name: "Arrangør *" }).parentElement!).getByText("Kooperativisme")).toBeDefined();
  });

  it("chooses the group it made once the list has it, through that render's handler", async () => {
    const atClick = vi.fn();
    const { rerender } = setup({ onGroupChange: atClick }, [haven, made]);
    create("Kooperativisme");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(createGroup.mock.calls[0]![0]).toMatchObject({ name: "Kooperativisme" });
    // Not before the field can name it.
    expect(atClick).not.toHaveBeenCalled();

    const current = vi.fn();
    rerender({ onGroupChange: current, myGroups: [haven, made] });
    expect(current).toHaveBeenCalledWith(40);
    expect(atClick).not.toHaveBeenCalled();
    expect(screen.queryByText(UNLISTED)).toBeNull();
  });

  it("says so when the list is read again without it, and chooses it once it comes", async () => {
    const onGroupChange = vi.fn();
    const { rerender } = setup({ onGroupChange });
    create("Kooperativisme");
    expect(await screen.findByText(UNLISTED)).toBeDefined();
    expect(onGroupChange).not.toHaveBeenCalled();

    rerender({ myGroups: [haven, made] });
    expect(onGroupChange).toHaveBeenCalledWith(40);
    expect(screen.queryByText(UNLISTED)).toBeNull();
  });

  it("chooses it once: a later change of the Arrangør stands", async () => {
    const onGroupChange = vi.fn();
    const { rerender } = setup({ onGroupChange }, [haven, made]);
    create("Kooperativisme");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    rerender({ myGroups: [haven, made] });
    rerender({ myGroups: [haven, made], groupId: 40 as never });
    rerender({ myGroups: [haven, made], groupId: 20 as never });
    expect(onGroupChange).toHaveBeenCalledTimes(1);
  });

  it("offers it to a reader in no group yet", () => {
    setup({ myGroups: [] });
    fireEvent.click(screen.getByRole("button", { name: "+ Ny gruppe" }));
    expect(screen.getByRole("dialog", { name: "Ny gruppe" })).toBeDefined();
  });

  it("is not offered where the caller does not ask for it", () => {
    setup({ canCreateGroup: false });
    expect(screen.queryByRole("button", { name: "+ Ny gruppe" })).toBeNull();
  });
});

describe("Redaktører", () => {
  it("lists the co-editors, removes one, and adds a member found by name", () => {
    render(<EventEditorsField event={base} myGroups={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Fjern Bo som redaktør" }));
    expect(editorMutate).toHaveBeenCalledWith({ userId: 3, editor: false });

    fireEvent.change(screen.getByLabelText("Find et medlem"), { target: { value: "bo" } });
    // The creator is an organizer already, and is not offered.
    expect(screen.queryByRole("button", { name: "Gør Ada til redaktør" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Gør Bo Bendtsen til redaktør" }));
    expect(editorMutate).toHaveBeenCalledWith({ userId: 7, editor: true }, expect.anything());
  });

  // L1: not the discussion group by default, which may be one they cannot read.
  it("searches a group the manager is a member of until another is picked", () => {
    const event = {
      ...base,
      groups: [{ id: 30, slug: "30", name: "Hemmelig" }, { id: 20, slug: "20", name: "Haven" }],
      discussionGroupId: 30,
    } as unknown as ThetaEvent;
    render(<EventEditorsField event={event} myGroups={[group(20, "Haven", "admin")]} />);
    expect((screen.getByLabelText("Søg blandt medlemmer af") as HTMLSelectElement).value).toBe("20");
    expect(searchedIn).toHaveBeenLastCalledWith(20, null);
    fireEvent.change(screen.getByLabelText("Søg blandt medlemmer af"), { target: { value: "30" } });
    expect(searchedIn).toHaveBeenLastCalledWith(30, null);
  });

  // OSO-1643: an event with no group has no members, only the people coming.
  it("finds a co-organizer of an event with no group among who is coming, and says why another was refused", () => {
    const event = { ...base, groups: [], discussionGroupId: null, groupless: true } as unknown as ThetaEvent;
    editorState = {
      isError: true,
      error: new ThetaError({
        code: "validationFailed",
        message: "x",
        status: 422,
        fields: [{ path: "userId", code: "validationFailed", message: "En medarrangør skal have svaret, at de deltager eller er interesserede." }],
      }),
    };
    render(<EventEditorsField event={event} myGroups={[]} />);
    expect(screen.queryByLabelText("Find et medlem")).toBeNull();
    fireEvent.change(screen.getByLabelText("Find en deltager"), { target: { value: "bo" } });
    expect(searchedIn).toHaveBeenLastCalledWith(undefined, 8);
    expect(screen.getByRole("alert").textContent).toBe(
      "En medarrangør skal have svaret, at de deltager eller er interesserede.",
    );
  });

  // L2: the server's reason, where it gave one.
  it("shows why adding an editor was refused", () => {
    editorState = {
      isError: true,
      error: new ThetaError({ code: "validationFailed", message: "Personen er ikke medlem af en af begivenhedens grupper.", status: 422 }),
    };
    render(<EventEditorsField event={base} myGroups={[]} />);
    expect(screen.getByRole("alert").textContent).toBe("Personen er ikke medlem af en af begivenhedens grupper.");
  });
});
