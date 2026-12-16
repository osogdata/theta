// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Conversation } from "@/lib/api/messages";

const m = vi.hoisted(() => ({
  active: { value: true },
  calls: {} as Record<string, unknown>,
  showNotice: vi.fn(),
  startCall: vi.fn(),
  joinCall: vi.fn(),
  openLobby: vi.fn(),
  setMinimised: vi.fn(),
}));

vi.mock("@/experiments/core", () => ({ useExperiment: () => ({ granted: m.active.value, active: m.active.value }) }));
vi.mock("@/lib/notice", () => ({ showNotice: m.showNotice }));
vi.mock("../CallProvider", () => ({ useCalls: () => m.calls }));

import { HeaderCallButtons } from "../HeaderCallButtons";

function conv(over: Record<string, unknown> = {}): Conversation {
  return {
    id: 7,
    isGroup: false,
    state: "accepted",
    activeCall: null,
    can: { call: true },
    participants: [
      { isSelf: true, user: { id: 2, name: "Mig" } },
      { isSelf: false, user: { id: 1, name: "Mette" } },
    ],
    ...over,
  } as unknown as Conversation;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.active.value = true;
  m.calls = { snapshot: null, session: null, startCall: m.startCall, joinCall: m.joinCall, openLobby: m.openLobby, setMinimised: m.setMinimised };
});

describe("HeaderCallButtons", () => {
  it("nothing without the experiment", () => {
    m.active.value = false;
    const { container } = render(<HeaderCallButtons conversation={conv()} />);
    expect(container.innerHTML).toBe("");
  });

  it("nothing inside the Expo app", () => {
    m.calls = { ...m.calls, inApp: true };
    const { container } = render(<HeaderCallButtons conversation={conv()} />);
    expect(container.innerHTML).toBe("");
  });

  it("1:1 shows voice then video", () => {
    render(<HeaderCallButtons conversation={conv()} />);
    const labels = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual(["Taleopkald", "Videoopkald"]);
    fireEvent.click(screen.getByRole("button", { name: "Taleopkald" }));
    expect(m.startCall).toHaveBeenCalledWith(7, "audio", false);
    fireEvent.click(screen.getByRole("button", { name: "Videoopkald" }));
    expect(m.startCall).toHaveBeenCalledWith(7, "video", false);
  });

  it("group shows one video button", () => {
    render(<HeaderCallButtons conversation={conv({ isGroup: true })} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(m.openLobby).toHaveBeenCalledWith(7);
  });

  it("group with activeCall shows Deltag; joined shows Tilbage", () => {
    const active = { id: 9, media: "video", kind: "group", participantCount: 2, startedBy: 1, joined: false };
    const { rerender } = render(<HeaderCallButtons conversation={conv({ isGroup: true, activeCall: active })} />);
    fireEvent.click(screen.getByRole("button", { name: "Deltag" }));
    expect(m.openLobby).toHaveBeenCalledWith(7, 9);
    rerender(<HeaderCallButtons conversation={conv({ isGroup: true, activeCall: { ...active, joined: true } })} />);
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    expect(m.setMinimised).toHaveBeenCalledWith(false);
    expect(m.openLobby).toHaveBeenCalledTimes(1);
  });

  it("disabled in a call explains on click", () => {
    m.calls = { ...m.calls, session: {}, snapshot: { conversationId: 99, call: { id: 1 } } };
    render(<HeaderCallButtons conversation={conv()} />);
    const b = screen.getByRole("button", { name: "Taleopkald" });
    expect(b.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(b);
    expect(m.showNotice).toHaveBeenCalledWith("Du er allerede i et opkald");
    expect(m.startCall).not.toHaveBeenCalled();
  });

  it("not accepted explains on click", () => {
    const { rerender } = render(<HeaderCallButtons conversation={conv({ state: "pending", can: { call: false } })} />);
    fireEvent.click(screen.getByRole("button", { name: "Videoopkald" }));
    expect(m.showNotice).toHaveBeenLastCalledWith("Opkald kan bruges, når samtalen er accepteret");
    rerender(<HeaderCallButtons conversation={conv({ can: { call: false } })} />);
    fireEvent.click(screen.getByRole("button", { name: "Videoopkald" }));
    expect(m.showNotice).toHaveBeenLastCalledWith("Du kan ikke ringe til Mette lige nu");
    expect(m.startCall).not.toHaveBeenCalled();
  });

  it("1:1 in this call returns to the call", () => {
    m.calls = { ...m.calls, session: {}, snapshot: { conversationId: 7, call: { id: 5 } } };
    render(<HeaderCallButtons conversation={conv()} />);
    const b = screen.getByRole("button", { name: "Videoopkald" });
    expect(b.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(b);
    expect(m.setMinimised).toHaveBeenCalledWith(false);
    expect(m.startCall).not.toHaveBeenCalled();
  });

  it("1:1 with joined activeCall but another live session is disabled", () => {
    m.calls = { ...m.calls, session: {}, snapshot: { conversationId: 99, call: { id: 1 } } };
    const active = { id: 9, media: "audio", kind: "direct", participantCount: 2, startedBy: 1, joined: true };
    render(<HeaderCallButtons conversation={conv({ activeCall: active })} />);
    const b = screen.getByRole("button", { name: "Taleopkald" });
    expect(b.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(b);
    expect(m.showNotice).toHaveBeenCalledWith("Du er allerede i et opkald");
    expect(m.startCall).not.toHaveBeenCalled();
    expect(m.setMinimised).not.toHaveBeenCalled();
  });
});
