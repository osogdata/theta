import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { UserSummary } from "@/lib/api/messages";

/**
 * OSO-1310, OSO-1563 — Ny besked is Messenger's compose in the inbox's middle
 * pane (`NewConversation`): a To field, and picking never leaves it — the
 * conversation those people have is shown in place, or the first message
 * creates one. Every old way in is an address that still works: `?til-id=` (a
 * profile), `?til-ids=` (several, from "Opret ny gruppechat i stedet"),
 * `?opslag=` (a post's participants), `?gruppe=` (a group's members).
 *
 * OSO-669 still holds inside it: never a second thread with the same people,
 * and a first message to a stranger said to be a request before it is sent.
 */

const { useMeMock, useUserMessagingMock, userMock, push, useV1GroupMock, searchRecipientsMock, useRecipientSearchMock, startConversationMock, renameConversationMock, replace, usePostParticipantsMock } =
  vi.hoisted(() => ({
    useMeMock: vi.fn(),
    usePostParticipantsMock: vi.fn(),
    startConversationMock: vi.fn(),
    renameConversationMock: vi.fn(),
    replace: vi.fn(),
    useUserMessagingMock: vi.fn(),
    userMock: vi.fn(),
    push: vi.fn(),
    useV1GroupMock: vi.fn(),
    searchRecipientsMock: vi.fn(),
    useRecipientSearchMock: vi.fn(),
  }));

let params = new URLSearchParams();

const back = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace, back }),
  useSearchParams: () => params,
  usePathname: () => null,
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
// The card itself is LinkPreview's own business (its tests): here, which link it is given.
vi.mock("@/components/LinkPreview", () => ({
  LinkPreview: ({ url }: { url: string }) => <div data-testid="post-card">{url}</div>,
}));
// The conversation shown in place is ConversationThread's own business (its tests): here, which one.
vi.mock("../ConversationThread", () => ({
  ConversationThread: ({ conversationId, autoFocus }: { conversationId: number; autoFocus?: boolean }) => (
    <div data-testid="thread-in-place" data-autofocus={String(autoFocus)}>
      {conversationId}
    </div>
  ),
}));
// "Tilføj deltagere" is its own business (ConversationInvite.test, ConversationMenu.test): here, that it opens, for which conversation.
vi.mock("../AddParticipantsDialog", () => ({
  AddParticipantsDialog: ({ conversation, linkAtOnce, closeLabel, onClose }: { conversation: { id: number; name: string }; linkAtOnce?: boolean; closeLabel?: string; onClose: () => void }) => (
    <div data-testid="invite-dialog" data-conversation={conversation.id} data-name={conversation.name} data-at-once={String(!!linkAtOnce)}>
      <button type="button" onClick={onClose}>{closeLabel}</button>
    </div>
  ),
}));
const rejoinMock = vi.hoisted(() => vi.fn());
const usersMessagingMock = vi.hoisted(() =>
  vi.fn<(id: number) => { data?: { firstMessageIsRequest: boolean } }>(() => ({ data: undefined })),
);
const withMock = vi.hoisted(() =>
  vi.fn(
    (_ids: number[]): {
      data: { conversationId: number | null; leftConversationId: number | null } | null | undefined;
      failureCount: number;
      isPlaceholderData?: boolean;
    } => ({
      data: null,
      failureCount: 0,
    }),
  ),
);
vi.mock("@/lib/hooks/useConversation", () => ({
  useRejoinConversation: () => ({ mutateAsync: rejoinMock, isPending: false }),
}));
vi.mock("@/lib/hooks/useUserMessaging", () => ({
  useUserMessaging: useUserMessagingMock,
  useConversationsWith: (ids: number[]) => withMock(ids),
  // Each person's own answer, as `useUserMessaging` gives it per id.
  useUsersMessaging: (ids: number[]) => ids.map((id) => usersMessagingMock(id)),
  userMessagingKey: ["v1", "user-messaging"],
}));
vi.mock("@/lib/hooks/useConversations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useConversations")>()),
  useMe: useMeMock,
}));
vi.mock("@/lib/hooks/usePostParticipants", () => ({
  usePostParticipants: usePostParticipantsMock,
}));
vi.mock("@/lib/hooks/useRecipientSearch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useRecipientSearch")>()),
  // The 8th argument (`browses`, the background read of an invitation's list) is the hook's own test's.
  useRecipientSearch: (...args: unknown[]) => useRecipientSearchMock(...args.slice(0, 7)),
}));
vi.mock("@/lib/hooks/useGroupPage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hooks/useGroupPage")>()),
  useV1Group: useV1GroupMock,
}));
vi.mock("@/lib/api/messages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/messages")>()),
  searchRecipients: searchRecipientsMock,
  startConversation: startConversationMock,
  renameConversation: renameConversationMock,
}));
// Only `user` is replaced: `?til-id=`'s resolution is the one call these cases hold open.
vi.mock("@/lib/api/theta", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/theta")>();
  return { ...actual, thetaApi: { ...actual.thetaApi, user: userMock } };
});

import { ThetaError } from "@theta/api-client";
import { NewConversation } from "../NewConversation";
import { newConversationWith, parseRecipientIds } from "../participants";
import NewConversationPage from "../(samtaler)/ny/page";
import { __resetRouteHistory, recordRoute } from "@/lib/routeHistory";

function person(id: number, name: string): UserSummary {
  return {
    id,
    name,
    avatar: { small: null, medium: null, large: null },
  } as unknown as UserSummary;
}

const IDA = person(7, "Ida Nielsen");
const BO = person(9, "Bo Lund");
/** The viewer. The search returns them only because Ny besked asks it to. */
const ME = person(3, "Thea Test");

type Answer = Partial<{
  conversationId: number | null;
  isRequest: boolean | null;
  leftConversationId: number | null;
  canMessage: boolean;
  reason: "no_shared_group" | "recipient_setting" | null;
  recipientSetting: "contacts_and_groups" | "contacts" | null;
  firstMessageIsRequest: boolean;
  recipientReadOnly: boolean;
}>;

/** What `GET /users/{id}/messaging` answers. */
function messagingAnswers(answer: Answer) {
  useUserMessagingMock.mockReturnValue({
    data: {
      canMessage: true,
      reason: null,
      conversationId: null,
      isRequest: null,
      leftConversationId: null,
      firstMessageIsRequest: true,
      recipientReadOnly: false,
      ...answer,
    },
    failureCount: 0,
  });
}

function wrap(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{node}</QueryClientProvider>;
}

/** The new conversation at `/beskeder/ny?<search>`. */
function renderDraft(search = "") {
  const view = render(wrap(<NewConversation search={search} />));
  return { rerender: () => view.rerender(wrap(<NewConversation search={search} />)) };
}

/** `?til-id=` for somebody `GET /users/{id}` resolves. */
function renderTo(user: UserSummary) {
  userMock.mockResolvedValue({ id: user.id, name: user.name, avatar: user.avatar });
  return renderDraft(`til-id=${user.id}`);
}

/** Pick somebody in the picker: the dialog's search, or the To field's. */
function pick(name: string) {
  fireEvent.change(screen.getByRole("combobox"), { target: { value: name } });
  fireEvent.click(screen.getByText(name));
}

const composer = () => screen.queryByLabelText("Skriv en besked");
const REQUEST = /Din første besked er en anmodning\. Ida skal sige ja/;

/** Write in the composer (a contenteditable) and send with Ctrl+Enter (OSO-1525: Enter is a new line). */
function send(text: string) {
  composer()!.textContent = text;
  fireEvent.input(composer()!);
  fireEvent.keyDown(composer()!, { key: "Enter", ctrlKey: true });
}

beforeEach(() => {
  useUserMessagingMock.mockReset();
  useMeMock.mockReset().mockReturnValue({ data: { ...ME }, isPending: false });
  replace.mockClear();
  push.mockClear();
  userMock.mockReset();
  rejoinMock.mockReset();
  usersMessagingMock.mockReset().mockImplementation(() => ({ data: undefined }));
  startConversationMock.mockReset();
  renameConversationMock.mockReset().mockResolvedValue({});
  useRecipientSearchMock.mockReset().mockReturnValue({ results: [IDA, BO], truncated: false });
  useV1GroupMock.mockReset().mockReturnValue({ data: undefined });
  searchRecipientsMock.mockReset().mockResolvedValue({ items: [IDA, BO], hasMore: false });
  withMock.mockImplementation(() => ({ data: null, failureCount: 0 }));
  messagingAnswers({});
  usePostParticipantsMock.mockReset().mockReturnValue({ data: undefined, isPending: false, isError: false });
  params = new URLSearchParams();
});

afterEach(() => {
  // The composer is useDraft-backed, so an untidied body leaks into the next test.
  localStorage.clear();
  __resetRouteHistory();
  window.history.replaceState({}, "", "/");
});

describe("Ny besked — the inbox's own, a To field in the middle pane (OSO-1563)", () => {
  it("is no dialog: the page only names the tab, and the pane holds the field", () => {
    render(wrap(<NewConversationPage />));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    cleanup();

    renderDraft();
    expect(screen.getByRole("combobox")).toHaveFocus();
    expect(screen.getByRole("heading", { name: "Ny besked" })).toBeInTheDocument();
  });

  it("shows the conversation you have with the person picked in place, without leaving the screen", async () => {
    messagingAnswers({ conversationId: 42 });
    renderDraft();
    pick("Ida Nielsen");
    expect(await screen.findByTestId("thread-in-place")).toHaveTextContent("42");
    // Its composer leaves the caret in the "Til:" field, for the next name.
    expect(screen.getByTestId("thread-in-place")).toHaveAttribute("data-autofocus", "false");
    expect(replace).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    // Its own composer, inside the thread: not a second one for a new conversation.
    expect(composer()).not.toBeInTheDocument();
    // Still picking: a second person can follow.
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("is a new conversation with the person picked when there is none, the request said", async () => {
    renderDraft();
    pick("Ida Nielsen");
    expect(await screen.findByText(REQUEST)).toBeInTheDocument();
    expect(composer()).toBeInTheDocument();
    expect(screen.queryByTestId("thread-in-place")).not.toBeInTheDocument();
  });

  it("shows the conversation with exactly the people picked in place", async () => {
    withMock.mockImplementation((ids) => ({ data: { conversationId: ids.length > 1 ? 88 : null, leftConversationId: null }, failureCount: 0 }));
    renderDraft();
    pick("Ida Nielsen");
    pick("Bo Lund");
    expect(await screen.findByTestId("thread-in-place")).toHaveTextContent("88");
    expect(replace).not.toHaveBeenCalled();
  });

  it("finds you too, for a note to yourself, and opens the notes you have", async () => {
    renderDraft();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "t" } });
    expect(useRecipientSearchMock).toHaveBeenLastCalledWith("t", undefined, true, false, false, undefined, undefined);

    useRecipientSearchMock.mockReturnValue({ results: [ME], truncated: false });
    messagingAnswers({ conversationId: 55 });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "Thea" } });
    fireEvent.click(screen.getByRole("option", { name: /Thea Test/ }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/beskeder/55"));
  });

  it("says, per person, how many groups you share and names the first", () => {
    const g = (id: number, name: string) => ({ id, slug: String(id), name });
    useRecipientSearchMock.mockReturnValue({
      results: [{ ...IDA, sharedGroups: { groups: [g(1, "Dagens Fugl"), g(2, "Hestebønner")], total: 2 } }],
      truncated: false,
    });
    renderDraft();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "Ida" } });
    expect(screen.getByRole("option", { name: /^Ida Nielsen,\s*2 fælles grupper ·\s*Dagens Fugl, Hestebønner$/ })).toBeInTheDocument();
  });
});

describe("Ny besked — a group conversation started with nobody in it (OSO-1713)", () => {
  it("creates it as a group with no name at all, and opens Tilføj deltagere with its link at once", async () => {
    startConversationMock.mockResolvedValue({ id: 46, name: null });
    renderDraft();

    // The name is optional: `startAsGroup` makes it a group, not a note to yourself.
    fireEvent.change(screen.getByLabelText("Samtalens navn (valgfrit)"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Opret og inviter" }));

    const dialog = await screen.findByTestId("invite-dialog");
    expect(startConversationMock.mock.calls[0]![0]).toEqual({ recipientUserIds: [], startAsGroup: true });
    expect(dialog.dataset.conversation).toBe("46");
    expect(dialog.dataset.atOnce).toBe("true");
  });

  it("creates it with the name typed, and opens Tilføj deltagere with its link at once", async () => {
    startConversationMock.mockResolvedValue({ id: 45, name: "Fredagsholdet" });
    renderDraft();

    expect(screen.getByText("Vil du skrive med nogen der ikke er på Theta endnu?")).toBeInTheDocument();
    const create = screen.getByRole("button", { name: "Opret og inviter" });
    fireEvent.change(screen.getByLabelText("Samtalens navn (valgfrit)"), { target: { value: " Fredagsholdet " } });
    fireEvent.click(create);

    const dialog = await screen.findByTestId("invite-dialog");
    expect(startConversationMock.mock.calls[0]![0]).toEqual({ recipientUserIds: [], startAsGroup: true, name: "Fredagsholdet" });
    expect(dialog.dataset.conversation).toBe("45");
    expect(dialog.dataset.name).toBe("Fredagsholdet");
    // Started to invite by link: here the link is made at once.
    expect(dialog.dataset.atOnce).toBe("true");
    // Not into the chat until the link has been seen.
    expect(replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Gå til samtalen" }));
    expect(replace).toHaveBeenCalledWith("/beskeder/45");
  });

  it("makes one conversation however fast the button is pressed twice", async () => {
    let answer: (c: { id: number; name: string }) => void = () => {};
    startConversationMock.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    renderDraft();
    fireEvent.change(screen.getByLabelText("Samtalens navn (valgfrit)"), { target: { value: "Fredagsholdet" } });
    const form = screen.getByRole("button", { name: "Opret og inviter" }).closest("form")!;
    // Two submits in one tick: the button has not had a render to disable itself in.
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(startConversationMock).toHaveBeenCalled());
    answer({ id: 45, name: "Fredagsholdet" });
    await screen.findByTestId("invite-dialog");
    expect(startConversationMock).toHaveBeenCalledTimes(1);
  });

  it("says so when it cannot be created, and opens nothing", async () => {
    startConversationMock.mockRejectedValue(new Error("nope"));
    renderDraft();
    fireEvent.change(screen.getByLabelText("Samtalens navn (valgfrit)"), { target: { value: "Fredagsholdet" } });
    fireEvent.click(screen.getByRole("button", { name: "Opret og inviter" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Samtalen kunne ikke oprettes. Prøv igen.");
    expect(screen.queryByTestId("invite-dialog")).toBeNull();
  });

  it("is gone once somebody is picked: that conversation starts with its first message, as before", async () => {
    renderDraft();
    pick("Ida Nielsen");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(screen.queryByText("Vil du skrive med nogen der ikke er på Theta endnu?")).toBeNull();
  });

  it("is not offered when writing to a group's members", () => {
    useV1GroupMock.mockReturnValue({ data: { id: 3, slug: "haven", name: "Haven", memberCount: 5, viewerMembership: { status: "active" } } });
    renderDraft("gruppe=haven");
    expect(screen.queryByText("Vil du skrive med nogen der ikke er på Theta endnu?")).toBeNull();
  });
});

describe("Ny besked — several people picked to start with (?til-ids=, OSO-1563)", () => {
  it("reads the ids in order, each once, and builds the address", () => {
    expect(parseRecipientIds("7,9,7,x,11")).toEqual([7, 9, 11]);
    expect(parseRecipientIds(null)).toEqual([]);
    expect(newConversationWith([7, 9])).toBe("/beskeder/ny?til-ids=7,9");
  });

  it("picks them all, and starts a new conversation with them when they have none", async () => {
    userMock.mockImplementation(async (id: number) => (id === 7 ? IDA : BO));
    startConversationMock.mockResolvedValue({ id: 45 });
    renderDraft("til-ids=7,9");
    await screen.findByRole("button", { name: "Fjern Ida Nielsen" });
    expect(screen.getByRole("button", { name: "Fjern Bo Lund" })).toBeInTheDocument();
    await waitFor(() => expect(composer()).toBeInTheDocument());
    send("Hej I to");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/beskeder/45"));
    expect(startConversationMock.mock.calls[0]![0]).toMatchObject({ recipientUserIds: [7, 9] });
  });

  it("picks them all at once, so a draft written to one of them alone stays theirs", async () => {
    localStorage.setItem("theta:draft:message:new:7", "Kun til Ida");
    let resolveBo!: (u: UserSummary) => void;
    userMock.mockImplementation((id: number) =>
      id === 7 ? Promise.resolve(IDA) : new Promise<UserSummary>((resolve) => (resolveBo = resolve)),
    );
    renderDraft("til-ids=7,9");
    await waitFor(() => expect(userMock).toHaveBeenCalledWith(9));
    expect(screen.queryByRole("button", { name: "Fjern Ida Nielsen" })).not.toBeInTheDocument();
    resolveBo(BO);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(composer()!.textContent).toBe("");
    expect(localStorage.getItem("theta:draft:message:new:7")).toBe("Kun til Ida");
  });

  it("waits through a retried lookup too: a failure that is tried again is not settled", async () => {
    localStorage.setItem("theta:draft:message:new:7", "Kun til Ida");
    let boCalls = 0;
    userMock.mockImplementation((id: number) => {
      if (id === 7) return Promise.resolve(IDA);
      boCalls += 1;
      // A dropped connection first (not a refusal, so `retryUnlessRefused` tries again).
      return boCalls === 1 ? Promise.reject(new Error("network")) : Promise.resolve(BO);
    });
    renderDraft("til-ids=7,9");
    await waitFor(() => expect(boCalls).toBe(1));
    // Bo failed once and is being tried again: nobody is picked yet, not Ida alone.
    expect(screen.queryByRole("button", { name: "Fjern Ida Nielsen" })).not.toBeInTheDocument();
    await screen.findByRole("button", { name: "Fjern Bo Lund" }, { timeout: 4000 });
    expect(screen.getByRole("button", { name: "Fjern Ida Nielsen" })).toBeInTheDocument();
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(composer()!.textContent).toBe("");
    expect(localStorage.getItem("theta:draft:message:new:7")).toBe("Kun til Ida");
  });

  it("shows the conversation they already have in place, rather than opening it", async () => {
    userMock.mockImplementation(async (id: number) => (id === 7 ? IDA : BO));
    withMock.mockImplementation((ids) => ({ data: { conversationId: ids.length > 1 ? 88 : null, leftConversationId: null }, failureCount: 0 }));
    renderDraft("til-ids=7,9");
    expect(await screen.findByTestId("thread-in-place")).toHaveTextContent("88");
    expect(replace).not.toHaveBeenCalled();
  });

  it("opens no 1:1 at once, as ?til-id= does: the screen is for picking", async () => {
    userMock.mockResolvedValue(IDA);
    messagingAnswers({ conversationId: 42 });
    renderDraft("til-ids=7");
    expect(await screen.findByTestId("thread-in-place")).toHaveTextContent("42");
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("Ny besked — to one person (?til-id=, a profile's Send besked)", () => {
  it("opens the conversation you already have with them", async () => {
    messagingAnswers({ conversationId: 42 });
    renderTo(IDA);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/beskeder/42"));
    expect(composer()).not.toBeInTheDocument();
  });

  it("opens it too when they wrote first and it was never answered", async () => {
    messagingAnswers({ conversationId: 42, isRequest: true });
    renderTo(IDA);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/beskeder/42"));
  });

  it("is a new conversation when there is none: the composer, and the request said before the message", async () => {
    startConversationMock.mockResolvedValue({ id: 44 });
    renderTo(IDA);

    expect(await screen.findByText(REQUEST)).toBeInTheDocument();
    expect(useUserMessagingMock).toHaveBeenLastCalledWith(7);
    expect(screen.getByRole("button", { name: "Fjern Ida Nielsen" })).toBeInTheDocument();
    // Of the old help texts, only why there is no attachment button, under the composer.
    expect(screen.getByText("Billeder og filer kan du vedhæfte, når samtalen er accepteret.")).toBeInTheDocument();
    expect(screen.queryByText(/Første besked til/)).not.toBeInTheDocument();

    send("Hej Ida");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/beskeder/44"));
    expect(startConversationMock.mock.calls[0]![0]).toMatchObject({ recipientUserIds: [7], bodyMarkdown: "Hej Ida" });
  });

  it("says so when the person is read-only until verified (OSO-1577), instead of the request note", async () => {
    messagingAnswers({ recipientReadOnly: true });
    renderTo(IDA);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(screen.getByText("Ida er ikke verificeret endnu og kan først svare, når det er sket.")).toBeInTheDocument();
    expect(screen.queryByText(/anmodning/)).not.toBeInTheDocument();
  });

  it("says no request to somebody you already write with in a group chat: the server seats them accepted", async () => {
    messagingAnswers({ firstMessageIsRequest: false });
    renderTo(IDA);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(screen.queryByText(/anmodning/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Billeder og filer/)).not.toBeInTheDocument();
  });

  it("keeps a draft per person: what was written to Ida never waits for Bo", async () => {
    // The old shared draft is not brought back either.
    localStorage.setItem("theta:draft:message:new", "Gammel tekst");
    renderTo(IDA);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(composer()!.textContent).toBe("");
    composer()!.textContent = "Kun til Ida";
    fireEvent.input(composer()!);
    await waitFor(() => expect(localStorage.getItem("theta:draft:message:new:7")).toBe("Kun til Ida"));
    cleanup();

    renderTo(BO);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(composer()!.textContent).toBe("");
  });

  it("keys the draft by who is picked, not the address: Ida swapped for Bo keeps Ida's composer empty", async () => {
    renderTo(IDA);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Fjern Ida Nielsen" }));
    pick("Bo Lund");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    composer()!.textContent = "Kun til Bo";
    fireEvent.input(composer()!);
    await waitFor(() => expect(localStorage.getItem("theta:draft:message:new:9")).toBe("Kun til Bo"));
    expect(localStorage.getItem("theta:draft:message:new:7")).toBeNull();
    cleanup();

    renderTo(IDA);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(composer()!.textContent).toBe("");
  });

  it("waits for the person to resolve before drawing anything", async () => {
    userMock.mockReturnValue(new Promise(() => {}));
    renderDraft("til-id=7");
    await waitFor(() => expect(userMock).toHaveBeenCalledWith(7));
    expect(composer()).not.toBeInTheDocument();
    expect(screen.queryByText(REQUEST)).not.toBeInTheDocument();
  });

  it("holds the composer back until the lookup has answered", async () => {
    useUserMessagingMock.mockReturnValue({ data: undefined, failureCount: 0 });
    renderTo(IDA);
    await screen.findByRole("button", { name: "Fjern Ida Nielsen" });
    expect(composer()).not.toBeInTheDocument();
    expect(screen.queryByText(REQUEST)).not.toBeInTheDocument();
  });

  it("stops waiting once the first attempt has failed, rather than sitting on a skeleton", async () => {
    useUserMessagingMock.mockReturnValue({ data: undefined, failureCount: 1 });
    renderTo(IDA);
    await waitFor(() => expect(composer()).toBeInTheDocument());
  });

  it("offers one you left back, and going back opens it", async () => {
    rejoinMock.mockResolvedValue({});
    messagingAnswers({ leftConversationId: 42 });
    renderTo(IDA);

    fireEvent.click(await screen.findByRole("button", { name: "Deltag igen i samtalen" }));
    expect(composer()).not.toBeInTheDocument();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/beskeder/42"));
    expect(rejoinMock).toHaveBeenCalled();
  });

  it("holds that card as it is from the press until the conversation opens", async () => {
    let finish!: () => void;
    rejoinMock.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
    messagingAnswers({ leftConversationId: 42 });
    const { rerender } = renderTo(IDA);
    fireEvent.click(await screen.findByRole("button", { name: "Deltag igen i samtalen" }));

    // The rejoin's invalidation brings the fresh answer: no longer left.
    messagingAnswers({ conversationId: 42, leftConversationId: null });
    rerender();
    finish();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/beskeder/42"));
    expect(screen.getByRole("button", { name: "Deltag igen i samtalen" })).toBeDisabled();
  });

  it("says so when the server will not let you write to them", async () => {
    messagingAnswers({ canMessage: false, reason: "no_shared_group" });
    renderTo(IDA);
    expect(await screen.findByText("Du kan ikke skrive til Ida")).toBeInTheDocument();
    expect(screen.getByText(/deler mindst én gruppe/)).toBeInTheDocument();
    expect(composer()).not.toBeInTheDocument();
    expect(screen.queryByText(REQUEST)).not.toBeInTheDocument();
  });

  it("names the person's own setting when that is the reason (OSO-1341)", async () => {
    messagingAnswers({ canMessage: false, reason: "recipient_setting", recipientSetting: "contacts_and_groups" });
    renderTo(IDA);
    expect(await screen.findByText("Ida modtager kun beskeder fra sine kontakter og folk i fælles grupper.")).toBeInTheDocument();
  });

  it("says contacts only when that is the person's level (Kontakter R13)", async () => {
    messagingAnswers({ canMessage: false, reason: "recipient_setting", recipientSetting: "contacts" });
    renderTo(IDA);
    expect(await screen.findByText("Ida modtager kun beskeder fra sine kontakter.")).toBeInTheDocument();
  });

  it("writes to yourself with no request said, and opens the notes you already have", async () => {
    renderTo(ME);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(screen.queryByText(/anmodning/)).not.toBeInTheDocument();

    messagingAnswers({ conversationId: 55 });
    renderTo(ME);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/beskeder/55"));
  });
});

describe("Ny besked — more people, for a group conversation", () => {
  it("adds people in the To field, and a group conversation needs no one-person lookup", async () => {
    useUserMessagingMock.mockReturnValue({ data: undefined, failureCount: 0 });
    renderTo(IDA);
    await screen.findByRole("button", { name: "Fjern Ida Nielsen" });
    pick("Bo Lund");

    expect(useUserMessagingMock).toHaveBeenLastCalledWith(null);
    expect(composer()).toBeInTheDocument();
    expect(screen.queryByText(/anmodning/)).not.toBeInTheDocument();
  });

  it("names those the first message reaches as a request (OSO-1576)", async () => {
    usersMessagingMock.mockImplementation((id) => ({ data: { firstMessageIsRequest: id === 7 } }));
    renderTo(IDA);
    await screen.findByRole("button", { name: "Fjern Ida Nielsen" });
    pick("Bo Lund");
    expect(screen.getByText("Ida får beskeden som en anmodning, fordi I ikke har skrevet sammen før.")).toBeInTheDocument();

    usersMessagingMock.mockImplementation(() => ({ data: { firstMessageIsRequest: true } }));
    const CARLA = person(11, "Carla Holm");
    useRecipientSearchMock.mockReturnValue({ results: [IDA, BO, CARLA], truncated: false });
    pick("Carla Holm");
    expect(
      screen.getByText("Ida, Bo og Carla får beskeden som en anmodning, fordi I ikke har skrevet sammen før."),
    ).toBeInTheDocument();
  });

  it("says nothing of requests to people one has written with", async () => {
    usersMessagingMock.mockImplementation(() => ({ data: { firstMessageIsRequest: false } }));
    renderTo(IDA);
    await screen.findByRole("button", { name: "Fjern Ida Nielsen" });
    pick("Bo Lund");
    expect(screen.queryByText(/som en anmodning/)).not.toBeInTheDocument();
  });

  it("carries the text along when a person is added, and leaves it out of the first person's composer", async () => {
    renderTo(IDA);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    composer()!.textContent = "Til jer begge";
    fireEvent.input(composer()!);
    await waitFor(() => expect(localStorage.getItem("theta:draft:message:new:7")).toBe("Til jer begge"));
    pick("Bo Lund");
    await waitFor(() => expect(composer()!.textContent).toBe("Til jer begge"));
    expect(localStorage.getItem("theta:draft:message:new:7,9")).toBe("Til jer begge");
    expect(localStorage.getItem("theta:draft:message:new:7")).toBeNull();
    cleanup();

    renderTo(IDA);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(composer()!.textContent).toBe("");
  });

  it("keeps what was written to Ida with Ida when she is removed and Bo picked", async () => {
    renderTo(IDA);
    await waitFor(() => expect(composer()).toBeInTheDocument());
    composer()!.textContent = "Kun til Ida";
    fireEvent.input(composer()!);
    await waitFor(() => expect(localStorage.getItem("theta:draft:message:new:7")).toBe("Kun til Ida"));
    fireEvent.click(screen.getByRole("button", { name: "Fjern Ida Nielsen" }));
    pick("Bo Lund");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(composer()!.textContent).toBe("");
    expect(localStorage.getItem("theta:draft:message:new:7")).toBe("Kun til Ida");
  });

  it("shows the conversation these people already have in place, without pulling you out of the picking", async () => {
    withMock.mockImplementation((ids) => ({ data: { conversationId: ids.length > 1 ? 88 : null, leftConversationId: null }, failureCount: 0 }));
    renderTo(IDA);
    await screen.findByRole("button", { name: "Fjern Ida Nielsen" });
    pick("Bo Lund");

    expect(screen.getByTestId("thread-in-place")).toHaveTextContent("88");
    expect(replace).not.toHaveBeenCalled();
    expect(composer()).not.toBeInTheDocument();
  });

  it("offers a group conversation you left back", async () => {
    rejoinMock.mockResolvedValue({});
    withMock.mockImplementation((ids) => ({ data: { conversationId: null, leftConversationId: ids.length > 1 ? 77 : null }, failureCount: 0 }));
    renderTo(IDA);
    await screen.findByRole("button", { name: "Fjern Ida Nielsen" });
    pick("Bo Lund");

    fireEvent.click(screen.getByRole("button", { name: "Deltag igen i samtalen" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/beskeder/77"));
  });

  it("never offers the previous people's conversation while the new people's is asked", async () => {
    withMock.mockImplementation((ids) =>
      ids.length === 2
        ? { data: { conversationId: null, leftConversationId: 77 }, failureCount: 0 }
        : { data: { conversationId: null, leftConversationId: 77 }, failureCount: 0, isPlaceholderData: true },
    );
    renderTo(IDA);
    await screen.findByRole("button", { name: "Fjern Ida Nielsen" });
    pick("Bo Lund");
    expect(screen.getByRole("button", { name: "Deltag igen i samtalen" })).toBeInTheDocument();
    const CARLA = person(11, "Carla Holm");
    useRecipientSearchMock.mockReturnValue({ results: [IDA, BO, CARLA], truncated: false });
    pick("Carla Holm");
    expect(screen.queryByRole("button", { name: "Deltag igen i samtalen" })).not.toBeInTheDocument();
  });
});

/** OSO-1047 — a post's "Skriv til deltagerne" arrives as `?opslag=<id>`. */
describe("Ny besked — from a post (?opslag=)", () => {
  function fromPost(answer: { users?: UserSummary[]; total?: number; conversationId?: number | null } | Error) {
    usePostParticipantsMock.mockReturnValue(
      answer instanceof Error
        ? { data: undefined, isPending: false, isError: true, error: answer }
        : { data: { users: [IDA, BO], total: 2, conversationId: null, ...answer }, isPending: false, isError: false },
    );
  }
  const link = () => `${window.location.origin}/opslag/5`;

  it("picks the people the server named, shows the post as a card over the composer and sends it with the text", async () => {
    startConversationMock.mockResolvedValue({ id: 44 });
    fromPost({});
    renderDraft("opslag=5");

    expect(usePostParticipantsMock).toHaveBeenCalledWith(5);
    expect(screen.getByRole("button", { name: "Fjern Ida Nielsen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fjern Bo Lund" })).toBeInTheDocument();
    expect(screen.getByTestId("post-card")).toHaveTextContent(link());
    // The link is the card's, not the draft's.
    expect(composer()!.textContent).toBe("");

    send("Se her");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/beskeder/44"));
    expect(startConversationMock.mock.calls[0]![0]).toMatchObject({
      recipientUserIds: [7, 9],
      bodyMarkdown: `Se her\n\n${link()}`,
    });
  });

  it("sends the post alone when nothing is written", async () => {
    startConversationMock.mockResolvedValue({ id: 45 });
    fromPost({});
    renderDraft("opslag=5");

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(startConversationMock).toHaveBeenCalled());
    expect(startConversationMock.mock.calls[0]![0]).toMatchObject({ bodyMarkdown: link() });
  });

  it("shows the post only over the composer that sends it, not over the conversation they already have", () => {
    withMock.mockImplementation((ids) => ({ data: { conversationId: ids.length > 1 ? 88 : null, leftConversationId: null }, failureCount: 0 }));
    fromPost({});
    renderDraft("opslag=5");
    expect(screen.getByRole("link", { name: "Gå til samtale" })).toBeInTheDocument();
    expect(screen.queryByTestId("post-card")).not.toBeInTheDocument();
  });

  it("says how many did not fit in one conversation", () => {
    fromPost({ total: 103 });
    renderDraft("opslag=5");
    expect(screen.getByText(/101 mere fik ikke plads/)).toBeInTheDocument();
  });

  it("opens the conversation that already has exactly them", () => {
    fromPost({ conversationId: 42 });
    renderDraft("opslag=5");
    expect(replace).toHaveBeenCalledWith("/beskeder/42");
    expect(composer()).not.toBeInTheDocument();
  });

  it("says so when there is nobody to write to", () => {
    fromPost(new ThetaError({ code: "validationFailed", message: "Der er ingen andre i opslaget, du kan skrive til", status: 422 }));
    renderDraft("opslag=5");
    expect(screen.getByRole("alert")).toHaveTextContent("Der er ingen andre i opslaget, du kan skrive til");
  });
});

/** OSO-890 — a group's members, as `?gruppe=<slug>`. */
describe("Ny besked — limited to one group (?gruppe=)", () => {
  function inGroup(memberCount: number, status = "active") {
    useV1GroupMock.mockReturnValue({
      data: { id: 3, name: "Haven", slug: "haven", memberCount, viewerMembership: { status } },
    });
  }
  const selectAll = () => screen.queryByRole("button", { name: "Vælg alle" });

  it("searches only the group's members and says so", () => {
    inGroup(3);
    renderDraft("gruppe=haven");

    expect(useV1GroupMock).toHaveBeenCalledWith("haven");
    // A group's members: you are not offered there.
    expect(useRecipientSearchMock).toHaveBeenLastCalledWith("", "haven", false, false, false, undefined, undefined);
    expect(screen.getByText("Medlemmer af Haven")).toBeInTheDocument();
  });

  it("picks every other member with Vælg alle when the whole group fits (100), bots aside, and names the conversation after the group", async () => {
    startConversationMock.mockResolvedValue({ id: 42 });
    const bot = { ...person(11, "Haven-bot"), isBot: true };
    searchRecipientsMock.mockResolvedValue({ items: [IDA, bot, BO], hasMore: false });
    inGroup(100);
    renderDraft("gruppe=haven");

    fireEvent.click(await screen.findByRole("button", { name: "Vælg alle" }));
    expect(screen.getByRole("button", { name: "Fjern Ida Nielsen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fjern Bo Lund" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fjern Haven-bot" })).not.toBeInTheDocument();
    expect(selectAll()).not.toBeInTheDocument();

    send("Hej alle");
    await waitFor(() => expect(renameConversationMock).toHaveBeenCalledWith(42, "Haven"));
    expect(startConversationMock.mock.calls[0]![0]).toMatchObject({ recipientUserIds: [7, 9] });
  });

  it("leaves a few picked members unnamed: a side conversation is not the group's chat", async () => {
    startConversationMock.mockResolvedValue({ id: 43 });
    searchRecipientsMock.mockResolvedValue({ items: [IDA, BO, person(12, "Kim Holm")], hasMore: false });
    inGroup(4);
    renderDraft("gruppe=haven");

    await screen.findByRole("button", { name: "Vælg alle" });
    pick("Ida Nielsen");
    pick("Bo Lund");
    send("Hej I to");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/beskeder/43"));
    expect(renameConversationMock).not.toHaveBeenCalled();
  });

  it("does not open a member's conversation picked on the way to a group one", async () => {
    messagingAnswers({ conversationId: 42 });
    inGroup(4);
    renderDraft("gruppe=haven");
    pick("Ida Nielsen");
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByTestId("thread-in-place")).toHaveTextContent("42");
  });

  it("offers no Vælg alle when the group is bigger than one conversation (101)", () => {
    inGroup(101);
    renderDraft("gruppe=haven");
    expect(selectAll()).not.toBeInTheDocument();
    expect(searchRecipientsMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a group the viewer is not a member of", () => inGroup(3, "expelled")],
    ["a slug that resolves to nothing", () => {}],
  ])("is the plain search for %s", (_, arrange) => {
    arrange();
    renderDraft("gruppe=findes-ikke");
    expect(useRecipientSearchMock).toHaveBeenLastCalledWith("", undefined, true, false, false, undefined, undefined);
    expect(screen.queryByText(/Medlemmer af/)).not.toBeInTheDocument();
    expect(selectAll()).not.toBeInTheDocument();
  });

  it("leads back to the group, at every width", () => {
    inGroup(3);
    renderDraft("gruppe=haven");
    const link = screen.getByRole("link", { name: "Haven" });
    expect(link.getAttribute("href")).toBe("/grupper/haven");
    expect(link.closest(".lg\\:hidden")).toBeNull();
    expect(screen.queryByRole("link", { name: /Beskeder/ })).not.toBeInTheDocument();
  });

  it("steps back to the group when that is where you came from", () => {
    inGroup(3);
    window.history.replaceState({}, "", "/beskeder/ny");
    recordRoute("/grupper/haven/medlemmer");
    recordRoute("/beskeder/ny");
    const historyBack = vi.spyOn(window.history, "back").mockImplementation(() => {});
    renderDraft("gruppe=haven");
    fireEvent.click(screen.getByRole("link", { name: "Tilbage til Haven" }));
    expect(historyBack).toHaveBeenCalled();
    historyBack.mockRestore();
  });

  it("leads back to Beskeder on a phone otherwise", () => {
    renderTo(IDA);
    expect(screen.getByRole("link", { name: "Beskeder" }).getAttribute("href")).toBe("/beskeder");
  });
});
