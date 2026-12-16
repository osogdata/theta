import { describe, it, expect } from "vitest";
import type { Message } from "@/lib/api/messages";
import messages from "../messages";
import { callItemText } from "../callItemText";

type MessageCall = NonNullable<Message["call"]>;
const t = messages.da;
const ME = 2;

function call(over: Record<string, unknown>): MessageCall {
  return {
    id: 1,
    kind: "direct",
    media: "audio",
    state: "ended",
    endReason: "completed",
    createdBy: ME,
    participantCount: 0,
    joined: false,
    ...over,
  } as unknown as MessageCall;
}
const them = 1;

describe("callItemText", () => {
  it("direct completed, mine: outgoing, call again", () => {
    expect(callItemText(call({}), ME, t)).toEqual({ text: t.outgoing("audio"), emphasis: false, action: "callAgain" });
  });
  it("direct completed, theirs: incoming, call back", () => {
    expect(callItemText(call({ createdBy: them, media: "video" }), ME, t)).toEqual({
      text: t.incoming("video"),
      emphasis: false,
      action: "callBack",
    });
  });
  it.each(["missed", "busy", "unanswered", "failed"] as const)("direct %s, mine: unanswered, emphasis, call again", (endReason) => {
    expect(callItemText(call({ endReason }), ME, t)).toEqual({ text: t.unanswered("audio"), emphasis: true, action: "callAgain" });
  });
  it.each(["missed", "busy", "unanswered", "failed"] as const)("direct %s, theirs: missed, emphasis, call back", (endReason) => {
    expect(callItemText(call({ endReason, createdBy: them }), ME, t)).toEqual({
      text: t.missed("audio"),
      emphasis: true,
      action: "callBack",
    });
  });
  it("direct declined, mine: unanswered, emphasis, call again", () => {
    expect(callItemText(call({ endReason: "declined" }), ME, t)).toEqual({
      text: t.unanswered("audio"),
      emphasis: true,
      action: "callAgain",
    });
  });
  it("direct declined, theirs: you declined, no emphasis, call back", () => {
    expect(callItemText(call({ endReason: "declined", createdBy: them }), ME, t)).toEqual({
      text: t.youDeclined("audio"),
      emphasis: false,
      action: "callBack",
    });
  });
  it("direct cancelled, mine: outgoing, call again", () => {
    expect(callItemText(call({ endReason: "cancelled" }), ME, t)).toEqual({
      text: t.outgoing("audio"),
      emphasis: false,
      action: "callAgain",
    });
  });
  it("direct cancelled, theirs: missed, emphasis, call back", () => {
    expect(callItemText(call({ endReason: "cancelled", createdBy: them }), ME, t)).toEqual({
      text: t.missed("audio"),
      emphasis: true,
      action: "callBack",
    });
  });
  it("group ended: the call is over, no action", () => {
    expect(callItemText(call({ kind: "group", media: "video" }), ME, t)).toEqual({ text: t.groupEnded, emphasis: false, action: null });
  });
  const live = { kind: "group", state: "active", endReason: null, media: "video" } as const;
  it("group active, one joined, mine: you started, join", () => {
    expect(callItemText(call({ ...live, participantCount: 1 }), ME, t)).toEqual({ text: t.youStarted, emphasis: false, action: "join" });
  });
  it("group active, one joined, other: someone started, join; return when joined", () => {
    const c = call({ ...live, createdBy: them, participantCount: 1 });
    expect(callItemText(c, ME, t, [], "Mette")).toEqual({ text: t.someoneStarted("Mette"), emphasis: false, action: "join" });
    expect(callItemText({ ...c, joined: true } as MessageCall, ME, t, [], "Mette").action).toBe("return");
  });
  it("group active, two joined: names, join", () => {
    expect(callItemText(call({ ...live, createdBy: them, participantCount: 2 }), ME, t, ["Mette", "Jens"])).toEqual({
      text: t.inCallItem(["Mette", "Jens"]),
      emphasis: false,
      action: "join",
    });
  });
  it("group active, nobody joined: someone started", () => {
    expect(callItemText(call({ ...live, createdBy: them, participantCount: 0 }), ME, t, [], "Mette").text).toBe(t.someoneStarted("Mette"));
  });
  it("group active, two joined, names still loading: the starter's line, never a nameless one", () => {
    expect(callItemText(call({ ...live, createdBy: them, participantCount: 2 }), ME, t, [], "Mette").text).toBe(t.someoneStarted("Mette"));
    expect(callItemText(call({ ...live, participantCount: 2 }), ME, t, [], "Mig").text).toBe(t.youStarted);
  });
});
