import { beforeEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render as rtlRender } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";

const group = vi.hoisted(() => ({ value: null as unknown }));
const mutate = vi.hoisted(() => vi.fn());
const chat = vi.hoisted(() => ({ value: undefined as unknown }));
const deleteMutate = vi.hoisted(() => vi.fn());
const deleting = vi.hoisted(() => ({ isError: false, error: null as unknown }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/useGroupPage", () => ({ useV1Group: () => ({ data: group.value, isLoading: false }) }));
vi.mock("@/lib/hooks/useGroups", () => ({
  useUpdateGroup: () => ({ mutate }),
  groupUpdateKey: (ref: string) => ["v1", "group-update", ref],
}));
vi.mock("@/lib/hooks/useGroupChat", () => ({
  useGroupChat: () => ({
    data: chat.value,
    isLoading: false,
  }),
  fetchGroupChatCount: () => Promise.resolve(chat.value),
  useCreateGroupChat: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useDeleteGroupChat: () => ({ mutate: deleteMutate, isPending: false, ...deleting }),
}));
vi.mock("@/components/GroupAdminFrame", () => ({ AdminCard: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { GroupChatBody } from "../GroupChatBody";

const base = {
  slug: "haven",
  name: "Haven",
  can: { administer: true },
  sharePostsInChat: false,
  shareEventsInChat: false,
};

beforeEach(() => {
  mutate.mockClear();
  deleteMutate.mockClear();
  deleting.isError = false;
  deleting.error = null;
  chat.value = undefined;
});

/** The page reads the saves still out from the mutation cache; these tests send none. */
const render = (ui: ReactElement) =>
  rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

const POSTS = "Del alle nye opslag i gruppechatten";
const EVENTS = "Del alle nye begivenheder i gruppechatten";

describe("a group's Gruppechat admin page (OSO-1634)", () => {
  it("has the posts and the events switch, each on its own, once the group has its chat", () => {
    group.value = { ...base, sharePostsInChat: true };
    chat.value = { conversationId: 31, can: { create: false } };
    const { getByRole } = render(<GroupChatBody slug="haven" />);
    const posts = getByRole("switch", { name: POSTS });
    const events = getByRole("switch", { name: EVENTS });
    expect(posts).toBeChecked();
    expect(events).not.toBeChecked();
    fireEvent.click(posts);
    expect(mutate).toHaveBeenLastCalledWith({ sharePostsInChat: false });
    fireEvent.click(events);
    expect(mutate).toHaveBeenLastCalledWith({ shareEventsInChat: true });
  });

  it("says a single post can always be shared from its menu", () => {
    group.value = base;
    chat.value = { conversationId: 31, can: { create: false } };
    const { getByText } = render(<GroupChatBody slug="haven" />);
    expect(getByText(/"Del i gruppechatten" i opslagets menu/)).toBeTruthy();
  });

  it("has only the chat's own switch while the group has no chat", () => {
    group.value = base;
    chat.value = { conversationId: null, can: { create: true } };
    const { getByRole, queryByRole } = render(<GroupChatBody slug="haven" />);
    expect(getByRole("switch", { name: "Gruppechat" })).not.toBeChecked();
    expect(queryByRole("switch", { name: POSTS })).toBeNull();
    expect(queryByRole("switch", { name: EVENTS })).toBeNull();
  });

  it("tells an admin without a seat why they cannot turn it on", () => {
    group.value = base;
    chat.value = { conversationId: null, can: { create: false } };
    const { getByRole, getByText } = render(<GroupChatBody slug="haven" />);
    expect(getByRole("switch", { name: "Gruppechat" })).toBeDisabled();
    expect(getByText(/selv er medlem af gruppen/)).toBeTruthy();
  });
});

describe("deleting the group chat (OSO-1693)", () => {
  it("asks once, without a name, when the chat is empty", async () => {
    group.value = base;
    chat.value = { conversationId: 31, messageCount: 0, can: { create: false } };
    const { getByRole, findByRole, queryByRole } = render(<GroupChatBody slug="haven" />);
    fireEvent.click(getByRole("switch", { name: "Gruppechat" }));
    const dialog = await findByRole("dialog", { name: "Slet gruppechatten?" });
    expect(dialog).toHaveAccessibleDescription(/forsvinder for alle gruppens medlemmer/);
    expect(queryByRole("textbox")).toBeNull();
    fireEvent.click(getByRole("button", { name: "Slet gruppechat" }));
    expect(deleteMutate).toHaveBeenCalledTimes(1);
  });

  it("says how many messages go, and holds the button until the group's name is typed", async () => {
    group.value = base;
    chat.value = { conversationId: 31, messageCount: 1200, can: { create: false } };
    const { getByRole, findByRole } = render(<GroupChatBody slug="haven" />);
    fireEvent.click(getByRole("switch", { name: "Gruppechat" }));
    expect(await findByRole("dialog")).toHaveAccessibleDescription(/1\.200 beskeder\. De bliver alle slettet/);
    const button = getByRole("button", { name: "Slet gruppechat" });
    expect(button).toBeDisabled();
    const name = getByRole("textbox", { name: "Skriv gruppens navn, Haven, for at slette" });
    fireEvent.change(name, { target: { value: "Have" } });
    expect(button).toBeDisabled();
    fireEvent.change(name, { target: { value: " haven " } });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(deleteMutate).toHaveBeenCalledTimes(1);
  });

  it("shows the server's reason when it refuses", async () => {
    const { ThetaError } = await import("@theta/api-client");
    group.value = base;
    chat.value = { conversationId: 31, messageCount: 0, can: { create: false } };
    deleting.isError = true;
    deleting.error = new ThetaError({ code: "conflict", message: "Nogen har anmeldt beskeder i gruppechatten.", status: 409 });
    const { getByRole, findByRole } = render(<GroupChatBody slug="haven" />);
    fireEvent.click(getByRole("switch", { name: "Gruppechat" }));
    expect(await findByRole("alert")).toHaveTextContent("Nogen har anmeldt beskeder i gruppechatten.");
  });

  it("asks for the name when the count is not known", async () => {
    group.value = base;
    chat.value = { conversationId: 31, can: { create: false } };
    const { getByRole, findByRole } = render(<GroupChatBody slug="haven" />);
    fireEvent.click(getByRole("switch", { name: "Gruppechat" }));
    await findByRole("dialog");
    expect(getByRole("button", { name: "Slet gruppechat" })).toBeDisabled();
    expect(getByRole("textbox", { name: /Skriv gruppens navn/ })).toBeTruthy();
  });
});
