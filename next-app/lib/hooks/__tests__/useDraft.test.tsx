import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { claimDrafts, clearDrafts, useDraft } from "../useDraft";

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe("useDraft", () => {
  it("hydrates an existing saved draft without wiping it", () => {
    localStorage.setItem("theta:draft:post:my-group", "saved text");

    const { result } = renderHook(() => useDraft("post:my-group"));

    expect(result.current.value).toBe("saved text");
    // Hydration must not clear the persisted value.
    expect(localStorage.getItem("theta:draft:post:my-group")).toBe("saved text");
  });

  it("persists changes to localStorage", () => {
    const { result } = renderHook(() => useDraft("comment:42"));

    act(() => result.current.setValue("a reply in progress"));

    expect(localStorage.getItem("theta:draft:comment:42")).toBe(
      "a reply in progress"
    );
  });

  it("removes the entry when cleared", () => {
    localStorage.setItem("theta:draft:comment:42", "old");
    const { result } = renderHook(() => useDraft("comment:42"));

    act(() => result.current.clear());

    expect(result.current.value).toBe("");
    expect(localStorage.getItem("theta:draft:comment:42")).toBeNull();
  });

  it("removes the entry when the draft is emptied", () => {
    const { result } = renderHook(() => useDraft("comment:42"));

    act(() => result.current.setValue("typed"));
    expect(localStorage.getItem("theta:draft:comment:42")).toBe("typed");

    act(() => result.current.setValue(""));
    expect(localStorage.getItem("theta:draft:comment:42")).toBeNull();
  });

  it("does not touch localStorage when scope is null (state-only)", () => {
    const { result } = renderHook(() => useDraft(null));

    act(() => result.current.setValue("ephemeral"));

    expect(result.current.value).toBe("ephemeral");
    expect(localStorage.length).toBe(0);
  });

  it("keeps separate drafts per scope", () => {
    const a = renderHook(() => useDraft("comment:1"));
    const b = renderHook(() => useDraft("comment:2"));

    act(() => a.result.current.setValue("first"));
    act(() => b.result.current.setValue("second"));

    expect(localStorage.getItem("theta:draft:comment:1")).toBe("first");
    expect(localStorage.getItem("theta:draft:comment:2")).toBe("second");
  });
});

describe("a signed-out form's saved text (OSO-1923)", () => {
  afterEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it("is kept for the tab, and starts from its guess when nothing is saved", () => {
    const { result, unmount } = renderHook(() => useDraft("signup:firstName", { session: true, initial: "Ada" }));
    expect(result.current.value).toBe("Ada");
    // The guess alone is not saved: another form in the tab must not show it.
    expect(sessionStorage.getItem("theta:draft:signup:firstName")).toBeNull();
    act(() => result.current.setValue("Grace"));
    unmount();
    expect(sessionStorage.getItem("theta:draft:signup:firstName")).toBe("Grace");
    expect(localStorage.length).toBe(0);
    const again = renderHook(() => useDraft("signup:firstName", { session: true, initial: "Ada" }));
    expect(again.result.current.value).toBe("Grace");
  });

  it("is dropped when anyone signs in, and every draft of the tab on sign-out", () => {
    sessionStorage.setItem("theta:draft:signup:email", "ada@example.dk");
    sessionStorage.setItem("theta:draft:login:email", "ada@example.dk");
    sessionStorage.setItem("theta:draft:launch:groupName", "Havefolket");
    claimDrafts(1);
    expect(sessionStorage.getItem("theta:draft:signup:email")).toBeNull();
    expect(sessionStorage.getItem("theta:draft:login:email")).toBeNull();
    expect(sessionStorage.getItem("theta:draft:launch:groupName")).toBe("Havefolket");
    clearDrafts();
    expect(sessionStorage.length).toBe(0);
  });
});
