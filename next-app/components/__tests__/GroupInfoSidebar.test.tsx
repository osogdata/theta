import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { GroupInfoSidebar } from "../GroupInfoSidebar";
import type { Group } from "@theta/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { groupDocumentKey } from "@/lib/hooks/useGroupPage";

// Mock next/link to render a plain anchor (no App Router tree here).
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

// The rules hook is react-query; these tests render with no provider, so it
// is stubbed with a settable list (OSO-648).
const rulesMock = vi.hoisted(() => ({
  data: [] as { id: number; position: number; title: string; body: string | null }[],
}));
vi.mock("@/lib/hooks/useGroupRules", () => ({
  useGroupRules: () => ({ data: rulesMock.data }),
  invalidateGroupRules: vi.fn(),
}));

// The card dialog's save (OSO-594): a spy, so a test reads what is sent.
const updateMock = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }));
// The "Anbefalede grupper" picker's search (OSO-1510): what the groups collection answers.
const searchMock = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@/lib/hooks/useGroups", () => ({
  useUpdateGroup: () => updateMock,
  useV1Groups: () => ({ data: { pages: [{ items: searchMock.items }] } }),
  flatGroups: (d: { pages: { items: unknown[] }[] } | undefined) => d?.pages.flatMap((p) => p.items) ?? [],
}));

// A list card's rows read each group whole (OSO-1477): what `GET /groups/{ref}` answers, by slug.
const groupReads = vi.hoisted(() => ({ bySlug: {} as Record<string, unknown>, asked: [] as string[] }));
vi.mock("@/lib/hooks/useGroupPage", async (orig) => ({
  ...(await orig<typeof import("@/lib/hooks/useGroupPage")>()),
  useV1Group: (slug: string) => {
    groupReads.asked.push(slug);
    return { data: groupReads.bySlug[slug] };
  },
}));

/**
 * THE `@theta/api-client` `Group`, not `lib/types.ts`'s. The sidebar was the
 * last consumer of `toLegacyGroup`, and this fixture moving is the proof: the
 * fields it stopped needing (`member_avatars`, `source_member_count`,
 * `current_user_membership`) simply are not here to write.
 */
function makeGroup(overrides: Partial<Group> = {}): Group {
  return {
    id: 1 as Group["id"],
    point: null,
    name: "Test Group",
    slug: "test-group",
    description: null,
    descriptionHtml: null,
    descriptionBlocks: null,
    privacyLevel: "public_group",
    welcomeGreeting: null,
    requiresApproval: false,
    applicationQuestions: [],
    sidebarCards: [],
    memberCount: 3,
    memberCountBasis: "live",
    coverImageUrl: null,
    coverThumbUrl: null,
    coverThumbUrl2x: null,
    coverSquareUrl: null,
    coverSquareUrl2x: null,
    baseLocation: null,
    parentGroup: null,
    ancestors: [],
    depth: 1,
    audience: null,
    subGroupCount: 0,
    moderationMode: "flag_mode",
    allowAnonymousPosts: false,
    allowPublicPosts: true,
    sharePostsInChat: false,
    shareEventsInChat: false,
    customEmojisEnabled: false,
    customEmojisWhoCanAdd: "admins_only",
    documentsWhoCanUpload: "moderators_only",
    whoCanInvite: "admins",
    documentCount: 0,
    customEmojiCount: 0,
    isFavourite: false,
    unreadCount: 0,
    hiddenTabs: null,
    viewerMembership: null,
    can: {
      readContent: true,
      createPost: false,
      comment: false,
      react: false,
      join: true,
      leave: false,
      withdraw: false,
      uploadDocument: false,
      invite: false,
      moderate: false,
      administer: false,
      createSubGroup: false,
      move: false,
    },
    pendingCounts: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function stubClipboard(writeText: unknown) {
  Object.defineProperty(navigator, "clipboard", {
    value: writeText === undefined ? undefined : { writeText },
    configurable: true,
  });
}

afterEach(() => {
  stubClipboard(undefined);
  rulesMock.data = [];
});

describe("GroupInfoSidebar rules (OSO-648)", () => {
  it("renders no rules card when the group has no rules", () => {
    render(<GroupInfoSidebar group={makeGroup()} />);
    expect(screen.queryByText("Regler")).toBeNull();
  });

  it("renders the numbered list, with a disclosure only where a body exists", () => {
    rulesMock.data = [
      { id: 1, position: 1, title: "Vær venlig", body: null },
      { id: 2, position: 2, title: "Ingen reklamer", body: "Heller ikke i kommentarer." },
    ];
    render(<GroupInfoSidebar group={makeGroup()} />);
    expect(screen.getByText("Regler")).toBeDefined();
    expect(screen.getByText(/Vær venlig/)).toBeDefined();
    expect(screen.getByText(/Ingen reklamer/)).toBeDefined();
    // The body sits inside a <details>, present in the DOM for the browser to unfold.
    expect(screen.getByText("Heller ikke i kommentarer.")).toBeDefined();
  });
});

describe("GroupInfoSidebar", () => {
  /**
   * The description is markdown (OSO-1226): the card draws the server's
   * rendering, and a long one folds to four lines with the whole of it a
   * click away, its list and all.
   */
  it("draws the rendered description, folded when it is long", () => {
    const html = `<h2>Om os</h2>\n<p>${"Vi bytter planter i Aarhus. ".repeat(10)}</p>\n<ul>\n<li>Tirsdage</li>\n</ul>`;
    render(<GroupInfoSidebar group={makeGroup({ description: "…", descriptionHtml: html })} />);
    expect(screen.getByRole("heading", { name: "Om os" }).closest("[class*=line-clamp-4]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Vis mere" }));
    expect(within(screen.getByRole("dialog")).getByRole("listitem").textContent).toBe("Tirsdage");
  });

  /** OSO-594: each of the admin's own cards is its own card, under Om, in their order. */
  it("draws the group's own cards after Om, each under its title", () => {
    const card = (title: string, bodyHtml: string) => ({ kind: "text" as const, title, body: "…", bodyHtml, bodyBlocks: [] });
    render(
      <GroupInfoSidebar
        group={makeGroup({
          descriptionHtml: "<p>Om gruppen.</p>",
          sidebarCards: [card("Nyttige links", '<p><a href="https://ogtal.dk">Kort</a></p>'), card("FAQ", "<p>Tirsdag.</p>")],
        })}
      />,
    );
    const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(titles.slice(0, 3)).toEqual(["Beskrivelse", "Nyttige links", "FAQ"]);
    expect(screen.getByRole("link", { name: "Kort" })).toHaveAttribute("href", "https://ogtal.dk");
    expect(screen.getByText("Tirsdag.")).toBeInTheDocument();
  });

  /** A copy cached before the cards existed (OSO-594): the shell draws without them rather than throwing. */
  it("draws a group read without its cards", () => {
    render(<GroupInfoSidebar group={makeGroup({ descriptionHtml: "<p>Om gruppen.</p>", sidebarCards: undefined })} />);
    expect(screen.getAllByRole("heading", { level: 3 })[0]!.textContent).toBe("Beskrivelse");
  });

  /**
   * The member count is ONE number now (G1). `displayMemberCount`'s
   * `Math.max(member_count, source_member_count)` is gone — the server
   * reconciles the live and imported figures and `?sort=largest` orders by the
   * same one — so what is left to check is the Danish label around it.
   */
  it("labels the member count from the one figure on the document", () => {
    render(<GroupInfoSidebar group={makeGroup({ memberCount: 1234 })} />);
    expect(screen.getByText("1.234 medlemmer")).toBeDefined();
  });

  it("uses the singular for a group of one", () => {
    render(<GroupInfoSidebar group={makeGroup({ memberCount: 1 })} />);
    expect(screen.getByText("1 medlem")).toBeDefined();
  });

  /**
   * "Oprettet <måned år>" is the group's age (OSO-762), and the month is read
   * in Theta's zone, not the machine's — this component is server-rendered
   * from the group layout's seed and hydrated again in the browser.
   */
  it("prints the month the group was created", () => {
    render(<GroupInfoSidebar group={makeGroup({ createdAt: "2024-03-15T12:00:00Z" })} />);
    expect(screen.getByText("Oprettet marts 2024")).toBeDefined();
  });

  /**
   * NOTHING HERE IS GATED ON `can`, and the Om tab depends on that: a
   * non-member of a private group gets this component beside the "Privat
   * gruppe" card on desktop, and `GroupHeader` now gives them the Om tab so
   * the same thing is reachable on a phone. If a `can.readContent` check ever
   * grows into this file, both surfaces go blank for the reader who most
   * needs to know what the group is before asking to join.
   */
  it("shows the description and the rules to a reader who may not see the content", () => {
    rulesMock.data = [{ id: 1, position: 1, title: "Vær venlig", body: null }];
    const base = makeGroup();
    render(
      <GroupInfoSidebar
        group={makeGroup({
          privacyLevel: "private_group",
          description: "Vi bytter planter i Aarhus.",
          descriptionHtml: "<p>Vi bytter planter i Aarhus.</p>",
          can: { ...base.can, readContent: false },
        })}
      />,
    );

    expect(screen.getByText("Vi bytter planter i Aarhus.")).toBeDefined();
    expect(screen.getByText("Regler")).toBeDefined();
    expect(screen.getByText(/Vær venlig/)).toBeDefined();
  });

  /** Exhaustive by type — a raw token can no longer reach the Danish UI. */
  it("renders the Danish privacy label, never the raw token", () => {
    render(<GroupInfoSidebar group={makeGroup({ privacyLevel: "secret_group" })} />);
    expect(screen.getByText("Skjult")).toBeDefined();
    expect(screen.queryByText("secret_group")).toBeNull();
  });
});

describe("GroupInfoSidebar moderation (OSO-1389)", () => {
  it("says a group approves posts before they appear", () => {
    render(<GroupInfoSidebar group={makeGroup({ moderationMode: "approval_mode" })} />);
    expect(screen.getByText("Opslag godkendes, før de vises")).toBeDefined();
    expect(screen.getByText(/indtil en admin eller moderator har godkendt dem/)).toBeDefined();
  });

  it("says nothing of it for a group that publishes at once", () => {
    render(<GroupInfoSidebar group={makeGroup({ moderationMode: "flag_mode" })} />);
    expect(screen.queryByText("Opslag godkendes, før de vises")).toBeNull();
  });
});

describe("GroupInfoSidebar share link", () => {
  it("copies the group URL and confirms it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    render(<GroupInfoSidebar group={makeGroup()} />);

    fireEvent.click(screen.getByText("Del link til gruppe"));

    await waitFor(() => expect(screen.getByText("Link kopieret!")).toBeDefined());
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/grupper/test-group`);
  });

  /**
   * ONLY A SKJULT GROUP GETS A NOTE (OSO-932; OSO-394 before it, when the
   * note said a secret group's link was dead). Its link opens the shell for
   * the stranger it is sent to, like a private group's — and it is the only
   * way anybody finds the group, which is what the note says.
   */
  it("notes that a Skjult group is found by its link only, and says nothing for other kinds", () => {
    const { rerender } = render(
      <GroupInfoSidebar group={makeGroup({ privacyLevel: "secret_group" })} />,
    );
    expect(screen.getByText("Gruppen vises ikke i søgning og forslag — kun dem med linket kan finde den.")).toBeDefined();

    for (const level of ["public_group", "private_group"] as const) {
      rerender(<GroupInfoSidebar group={makeGroup({ privacyLevel: level })} />);
      expect(screen.queryByText("Gruppen vises ikke i søgning og forslag — kun dem med linket kan finde den.")).toBeNull();
    }
  });

  // A rejected clipboard write used to still claim success (and leave the
  // rejection unhandled) — the label must report the failure instead.
  it("reports a failed copy instead of claiming success", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error("NotAllowedError")));
    render(<GroupInfoSidebar group={makeGroup()} />);

    fireEvent.click(screen.getByText("Del link til gruppe"));

    await waitFor(() => expect(screen.getByText("Kunne ikke kopiere linket")).toBeDefined());
    expect(screen.queryByText("Link kopieret!")).toBeNull();
  });
});

/**
 * OSO-594, Niels' feedback: whoever may edit the group's settings adds a card
 * from the dashed box under the others, and edits or deletes one from its
 * pencil. Each save sends the whole list, as Gruppeindstillinger does.
 */
describe("cards from the group page", () => {
  const card = (title: string, body: string, bodyHtml = `<p>${body}</p>`) => ({ kind: "text" as const, title, body, bodyHtml, bodyBlocks: [] });
  const cards = [card("Nyttige links", "Hjemmeside"), card("FAQ", "Tirsdag")];
  const admin = (over: Partial<Group> = {}) =>
    makeGroup({ sidebarCards: cards, can: { ...makeGroup().can, administer: true }, ...over });
  const client = new QueryClient();
  const tree = (group: Group) => (
    <QueryClientProvider client={client}>
      <GroupInfoSidebar group={group} />
    </QueryClientProvider>
  );
  const renderSidebar = (group: Group) => render(tree(group));
  /** The top dialog: the editor is loaded on the click (next/dynamic), and Slet's confirm stacks over it. */
  const top = async () => within((await screen.findAllByRole("dialog")).at(-1)!);
  const sent = () => updateMock.mutate.mock.calls.at(-1)![0];
  afterEach(() => updateMock.mutate.mockReset());

  it("offers nothing to a reader who cannot edit the settings, nor on a copy without its cards", () => {
    renderSidebar(makeGroup({ sidebarCards: cards }));
    expect(screen.queryByRole("button", { name: "+ Tilføj infokort" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Redigér FAQ" })).toBeNull();
    renderSidebar(admin({ sidebarCards: undefined }));
    expect(screen.queryByRole("button", { name: "+ Tilføj infokort" })).toBeNull();
  });

  it("adds a card at the end of the list", async () => {
    renderSidebar(admin());
    fireEvent.click(screen.getByRole("button", { name: "+ Tilføj infokort" }));
    const dialog = await top();
    expect(dialog.getByRole("button", { name: "Gem" })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText("Titel"), { target: { value: " Åbningstider " } });
    const editor = dialog.getByRole("textbox", { name: "Tekst" });
    editor.innerHTML = "<ul><li>Mandag</li><li>Torsdag</li></ul>";
    fireEvent.input(editor);
    fireEvent.click(dialog.getByRole("button", { name: "Gem" }));
    expect(sent()).toEqual({
      sidebarCards: [
        { title: "Nyttige links", body: "Hjemmeside" },
        { title: "FAQ", body: "Tirsdag" },
        { title: "Åbningstider", body: "- Mandag\n- Torsdag" },
      ],
    });
  });

  it("edits a card in its place, prefilled, and deletes one after asking", async () => {
    renderSidebar(admin());
    fireEvent.click(screen.getByRole("button", { name: "Redigér FAQ" }));
    let dialog = await top();
    expect(dialog.getByLabelText("Titel")).toHaveValue("FAQ");
    fireEvent.change(dialog.getByLabelText("Titel"), { target: { value: "Spørgsmål" } });
    fireEvent.click(dialog.getByRole("button", { name: "Gem" }));
    expect(sent().sidebarCards).toEqual([
      { title: "Nyttige links", body: "Hjemmeside" },
      { title: "Spørgsmål", body: "Tirsdag" },
    ]);

    fireEvent.click(dialog.getByRole("button", { name: "Slet" }));
    dialog = await top();
    expect(dialog.getByText("Slet infokortet FAQ?")).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Slet" }));
    expect(sent().sidebarCards).toEqual([{ title: "Nyttige links", body: "Hjemmeside" }]);
  });

  /** Review round 1: the confirm used to replace the editor, which came back from its display text. */
  it("keeps the markdown when Slet is backed out of", async () => {
    const md = "- **Mandag**\n- Torsdag";
    renderSidebar(admin({ sidebarCards: [card("Tider", md, "<ul><li><strong>Mandag</strong></li><li>Torsdag</li></ul>")] }));
    fireEvent.click(screen.getByRole("button", { name: "Redigér Tider" }));
    // An edit first: from here the editor's `value` is its display text, which holds no markers.
    const editor = (await top()).getByRole("textbox", { name: "Tekst" });
    editor.querySelector("ul")!.append(Object.assign(document.createElement("li"), { textContent: "Fredag" }));
    fireEvent.input(editor);
    fireEvent.click((await top()).getByRole("button", { name: "Slet" }));
    // The confirm is the dialog's next step; its ‹ goes back to the editor.
    fireEvent.click((await top()).getByRole("button", { name: "Tilbage" }));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.click((await top()).getByRole("button", { name: "Gem" }));
    expect(sent().sidebarCards).toEqual([{ title: "Tider", body: `${md}\n- Fredag` }]);
  });

  /** Review round 1: a refetch while the dialog is open moves or removes the card it edits. */
  it("saves to the card it opened on, wherever it moved, and refuses one that is gone", async () => {
    const { rerender } = renderSidebar(admin());
    fireEvent.click(screen.getByRole("button", { name: "Redigér FAQ" }));
    const dialog = await top();
    fireEvent.change(dialog.getByLabelText("Titel"), { target: { value: "Spørgsmål" } });
    rerender(tree(admin({ sidebarCards: [card("Ny", "Først"), ...cards] })));
    fireEvent.click(dialog.getByRole("button", { name: "Gem" }));
    expect(sent().sidebarCards).toEqual([
      { title: "Ny", body: "Først" },
      { title: "Nyttige links", body: "Hjemmeside" },
      { title: "Spørgsmål", body: "Tirsdag" },
    ]);

    updateMock.mutate.mockReset();
    rerender(tree(admin({ sidebarCards: [cards[0]!] })));
    fireEvent.click(dialog.getByRole("button", { name: "Gem" }));
    expect(dialog.getByRole("alert")).toHaveTextContent("Infokortet findes ikke længere.");
    fireEvent.click(dialog.getByRole("button", { name: "Slet" }));
    fireEvent.click((await top()).getByRole("button", { name: "Slet" }));
    expect(updateMock.mutate).not.toHaveBeenCalled();
  });

  /**
   * OSO-1510: the list is written whole, so a list card goes back with its
   * kind and its picks whenever another card is saved; a new card can be
   * either list, its title prefilled with the kind's name.
   */
  describe("list cards", () => {
    const summary = (id: number, name: string) => ({ id: id as Group["id"], slug: String(id), name });
    const subgroups = { kind: "subgroups" as const, title: "Undergrupper", body: "", bodyHtml: "<ul><li>x</li></ul>", bodyBlocks: [], groups: [summary(4, "Bede")] };
    const picked = { ...subgroups, kind: "groups" as const, title: "Anbefalede grupper", groups: [summary(7, "Haven")], groupIds: [7, 8] as Group["id"][] };

    it("sends a list card back as it is when another card is edited", async () => {
      renderSidebar(admin({ sidebarCards: [cards[1]!, subgroups, picked] }));
      fireEvent.click(screen.getByRole("button", { name: "Redigér FAQ" }));
      const dialog = await top();
      fireEvent.change(dialog.getByLabelText("Titel"), { target: { value: "Spørgsmål" } });
      fireEvent.click(dialog.getByRole("button", { name: "Gem" }));
      expect(sent().sidebarCards).toEqual([
        { title: "Spørgsmål", body: "Tirsdag" },
        { kind: "subgroups", title: "Undergrupper" },
        { kind: "groups", title: "Anbefalede grupper", groupIds: [7, 8] },
      ]);
    });

    it("adds an Undergrupper card, titled for it and with no text to write", async () => {
      renderSidebar(admin());
      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj infokort" }));
      const dialog = await top();
      fireEvent.click(dialog.getByRole("radio", { name: "Undergrupper" }));
      expect(dialog.getByLabelText("Titel")).toHaveValue("Undergrupper");
      expect(dialog.queryByRole("textbox", { name: "Tekst" })).toBeNull();
      fireEvent.click(dialog.getByRole("button", { name: "Gem" }));
      expect(sent().sidebarCards.at(-1)).toEqual({ kind: "subgroups", title: "Undergrupper" });
    });

    it("offers no Undergrupper card at the bottom level", async () => {
      renderSidebar(admin({ depth: 3 }));
      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj infokort" }));
      const dialog = await top();
      expect(dialog.queryByRole("radio", { name: "Undergrupper" })).toBeNull();
      expect(dialog.getByRole("radio", { name: "Anbefalede grupper" })).toBeInTheDocument();
    });

    it("adds Anbefalede grupper from a search, and keeps a pick it cannot name when editing", async () => {
      searchMock.items = [{ ...summary(5, "Strikkeklubben"), memberCount: 3 }];
      renderSidebar(admin());
      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj infokort" }));
      let dialog = await top();
      fireEvent.click(dialog.getByRole("radio", { name: "Anbefalede grupper" }));
      expect(dialog.getByRole("button", { name: "Gem" })).toBeDisabled();
      fireEvent.focus(dialog.getByRole("combobox", { name: "Find en gruppe" }));
      fireEvent.click(dialog.getByRole("option", { name: /Strikkeklubben/ }));
      fireEvent.click(dialog.getByRole("button", { name: "Gem" }));
      expect(sent().sidebarCards.at(-1)).toEqual({ kind: "groups", title: "Anbefalede grupper", groupIds: [5] });

      renderSidebar(admin({ sidebarCards: [picked] }));
      fireEvent.click(screen.getAllByRole("button", { name: "Redigér Anbefalede grupper" }).at(-1)!);
      dialog = await top();
      fireEvent.click(dialog.getByRole("button", { name: "Fjern Haven" }));
      fireEvent.click(dialog.getByRole("button", { name: "Gem" }));
      expect(sent().sidebarCards).toEqual([{ kind: "groups", title: "Anbefalede grupper", groupIds: [8] }]);
    });

    it("keeps a picked group's chip across a change of kind and back", async () => {
      searchMock.items = [{ ...summary(5, "Strikkeklubben"), memberCount: 3 }];
      renderSidebar(admin());
      fireEvent.click(screen.getByRole("button", { name: "+ Tilføj infokort" }));
      const dialog = await top();
      fireEvent.click(dialog.getByRole("radio", { name: "Anbefalede grupper" }));
      fireEvent.focus(dialog.getByRole("combobox", { name: "Find en gruppe" }));
      fireEvent.click(dialog.getByRole("option", { name: /Strikkeklubben/ }));
      searchMock.items = [];
      fireEvent.click(dialog.getByRole("radio", { name: "Tekst" }));
      fireEvent.click(dialog.getByRole("radio", { name: "Anbefalede grupper" }));
      expect(dialog.getByRole("button", { name: "Fjern Strikkeklubben" })).toBeInTheDocument();
    });

    it("draws its groups as compact rows, not a list of links, without reading them (OSO-1477)", () => {
      groupReads.asked = [];
      renderSidebar(makeGroup({ sidebarCards: [picked] }));
      const row = screen.getByRole("link", { name: /Haven/ });
      expect(row).toHaveAttribute("href", "/grupper/7");
      // The server's rendered list stands for clients that only know text cards.
      expect(screen.queryByText("x")).toBeNull();
      expect(groupReads.asked).toEqual([]);
    });

    it("fills a row in from a group this browser already has", () => {
      client.setQueryData(groupDocumentKey("9"), makeGroup({ id: 9 as Group["id"], slug: "9", name: "Bede", memberCount: 12 }));
      renderSidebar(makeGroup({ sidebarCards: [{ ...picked, groups: [summary(9, "Bede")] }] }));
      expect(screen.getByRole("link", { name: /Bede/ })).toHaveTextContent("12 medlemmer");
    });

    it("opens the group's card on hover, and on focus for a keyboard", async () => {
      groupReads.bySlug["7"] = makeGroup({ id: 7 as Group["id"], slug: "7", name: "Haven", descriptionHtml: "<p>Vi dyrker grøntsager.</p>" });
      renderSidebar(makeGroup({ sidebarCards: [picked] }));
      const row = screen.getByRole("link", { name: /Haven/ });
      fireEvent.focus(row);
      const card = await screen.findByRole("dialog", { name: "Gruppekort for Haven" });
      expect(within(card).getByText("Vi dyrker grøntsager.")).toBeInTheDocument();
      expect(within(card).getByRole("link")).toHaveAttribute("href", "/grupper/7");
      fireEvent.blur(row);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      fireEvent.mouseEnter(row.parentElement!);
      expect(await screen.findByRole("dialog", { name: "Gruppekort for Haven" })).toBeInTheDocument();
    });

    it("tells an admin a list card has nothing to show yet", () => {
      renderSidebar(admin({ sidebarCards: [{ ...subgroups, bodyHtml: "", groups: [] }] }));
      expect(screen.getByText("Ingen grupper at vise endnu.")).toBeInTheDocument();
    });
  });

  it("styles a card's links as running text's links, as Om's", () => {
    renderSidebar(makeGroup({ descriptionHtml: '<p><a href="https://a.dk">A</a></p>', sidebarCards: [card("Links", '<a href="https://b.dk">B</a>')] }));
    for (const name of ["A", "B"]) expect(screen.getByRole("link", { name }).closest(".prose")!.className).toContain("[&_a]:text-primary");
  });
});
