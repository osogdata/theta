// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Message } from "@/lib/api/messages";

const m = vi.hoisted(() => ({
  active: { value: true },
  startCall: vi.fn(),
  openLobby: vi.fn(),
  setMinimised: vi.fn(),
  conversation: {} as Record<string, unknown>,
  detail: { value: null as unknown },
  session: null as unknown,
  inApp: { value: false },
}));

vi.mock("@/experiments/core", () => ({ useExperiment: () => ({ granted: m.active.value, active: m.active.value }) }));
vi.mock("../CallProvider", () => ({
  useCalls: () => ({
    session: m.session,
    snapshot: null,
    startCall: m.startCall,
    openLobby: m.openLobby,
    setMinimised: m.setMinimised,
    inApp: m.inApp.value,
  }),
}));
vi.mock("@/lib/hooks/useConversation", () => ({ useConversation: () => ({ data: m.conversation }) }));
vi.mock("../useCallQueries", () => ({ useCallDetail: () => ({ data: m.detail.value }) }));

import { CallLine } from "../CallItem";
import { MissedCallPreview } from "../MissedCallPreview";

function msg(call: Record<string, unknown>): Message {
  return {
    id: 1,
    kind: "system",
    createdAt: "2026-01-01T10:00:00Z",
    author: { id: 1, name: "Mette" },
    call: { id: 5, kind: "direct", media: "video", state: "ended", endReason: "missed", createdBy: 1, participantCount: 0, joined: false, ...call },
  } as unknown as Message;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.active.value = true;
  m.session = null;
  m.inApp.value = false;
  m.detail.value = null;
  m.conversation = {
    id: 7,
    isGroup: false,
    can: { call: true },
    participants: [
      { isSelf: true, user: { id: 2, name: "Mig" } },
      { isSelf: false, user: { id: 1, name: "Mette" } },
    ],
  };
});

describe("CallItem", () => {
  it("missed call shows Ring tilbage and confirming starts a call with the same media", () => {
    render(<CallLine message={msg({})} conversationId={7} fallback="old" />);
    expect(screen.getByText(/Mistet videoopkald/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ring tilbage" }));
    expect(m.startCall).not.toHaveBeenCalled();
    expect(screen.getByText("Ring op?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ring" }));
    expect(m.startCall).toHaveBeenCalledWith(7, "video", false);
  });

  it("tapping the line opens the confirm, and confirming calls with the same media", () => {
    render(<CallLine message={msg({})} conversationId={7} fallback="old" />);
    fireEvent.click(screen.getByText(/Mistet videoopkald/));
    expect(screen.getByText("Ring op?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ring" }));
    expect(m.startCall).toHaveBeenCalledWith(7, "video", false);
  });

  it("inside the Expo app the line keeps its text and has no buttons", () => {
    m.inApp.value = true;
    render(<CallLine message={msg({})} conversationId={7} fallback="old" />);
    expect(screen.getByText(/Mistet videoopkald/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("the button is hidden when the conversation cannot call", () => {
    m.conversation = { ...m.conversation, can: { call: false } };
    render(<CallLine message={msg({})} conversationId={7} fallback="old" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("active group item shows Deltag and opens the lobby; joined shows Tilbage til opkald", () => {
    m.conversation = { ...m.conversation, isGroup: true };
    const live = { kind: "group", state: "active", endReason: null, createdBy: 1, participantCount: 1 };
    const { rerender } = render(<CallLine message={msg(live)} conversationId={7} fallback="old" />);
    fireEvent.click(screen.getByRole("button", { name: "Deltag" }));
    expect(m.openLobby).toHaveBeenCalledWith(7, 5);
    rerender(<CallLine message={msg({ ...live, joined: true })} conversationId={7} fallback="old" />);
    fireEvent.click(screen.getByRole("button", { name: "Tilbage til opkald" }));
    expect(m.setMinimised).toHaveBeenCalledWith(false);
  });

  it("a group call of two while its names load shows who started it, not a nameless line", () => {
    m.conversation = { ...m.conversation, isGroup: true };
    render(<CallLine message={msg({ kind: "group", state: "active", endReason: null, createdBy: 1, participantCount: 2 })} conversationId={7} fallback="old" />);
    expect(screen.getByText(/Mette startede et opkald/)).toBeTruthy();
    expect(screen.queryByText(/er i opkaldet/)).toBeNull();
  });

  it("old line without the experiment", () => {
    m.active.value = false;
    render(<CallLine message={msg({})} conversationId={7} fallback="Mette opdaterede samtalen" />);
    expect(screen.getByText("Mette opdaterede samtalen")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("MissedCallPreview", () => {
  it("shows the missed-call line with the experiment, the fallback without", () => {
    const { rerender } = render(<MissedCallPreview mine={false} fallback="old" />);
    expect(screen.getByText("📞 Mistet opkald")).toBeTruthy();
    m.active.value = false;
    rerender(<MissedCallPreview mine={false} fallback="old" />);
    expect(screen.getByText("old")).toBeTruthy();
  });

  it("the caller's own line is unanswered, not missed: caller and callee read the one row", () => {
    render(<MissedCallPreview mine fallback="old" />);
    expect(screen.getByText("📞 Ubesvaret opkald")).toBeTruthy();
  });
});
