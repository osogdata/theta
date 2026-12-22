import { afterEach, describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RichTextInput } from "../RichTextInput";

/**
 * A CHIP'S OWN `@` IS NOT A QUERY (review of #749, OSO-1127). Trimmed to one
 * word, "@Lisa Hansen" reads "@Lisa" — and the keyup after that Backspace
 * re-read it as "@Lisa" being typed, so the @-list opened and Enter (in the
 * messenger: send) picked somebody else.
 */
const avatar = { small: "", medium: "", large: "" };
const PEOPLE = [
  { id: 7, name: "Bo Bendtsen", avatar },
  { id: 8, name: "Niels Ørbæk Chemnitz", avatar },
];
vi.mock("@/lib/hooks/useUserSearch", async () => {
  const { matchPeople } = await import("@/lib/peopleMatch");
  // "b" is Bo, by the server's matcher; every answer is in at once.
  return { useUserSearchState: (term: string) => ({ users: term ? matchPeople(PEOPLE, term) : [], settled: true }) };
});

function Harness() {
  const [value, setValue] = useState("");
  return <RichTextInput value={value} onChange={setValue} groupId={1} />;
}

describe("the @-list after a chip", () => {
  it("stays shut when the caret sits right after a one-word chip", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Harness />
      </QueryClientProvider>,
    );
    const el = document.querySelector(".theta-rich-text-input") as HTMLElement;
    fireEvent.focus(el);
    // The trailing space already gone: the Backspace before this one took it.
    el.innerHTML = 'hej <span class="theta-mention" data-user-id="42" contenteditable="false">@Lisa Hansen</span>';
    const range = document.createRange();
    range.setStart(el, 2);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    act(() => {
      el.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true }));
    });
    fireEvent.keyUp(el, { key: "Backspace" });
    expect(el.textContent).toBe("hej @Lisa");
    expect(screen.queryByText("Bo Bendtsen")).toBeNull();

    // A real query still opens it.
    el.append(" @b");
    const end = document.createRange();
    end.setStart(el.lastChild!, 3);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(end);
    fireEvent.keyUp(el, { key: "b" });
    expect(screen.getByText("Bo Bendtsen")).toBeTruthy();
  });
});

/**
 * @-TAGGING ACROSS SPACES (OSO-2363, Kontakter R15): the query goes on past a
 * space while somebody matches, for at most three words; a space after a word
 * nobody matched closes it, and so do Esc and a caret moved away.
 */
describe("an @-query of several words", () => {
  function setup() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Harness />
      </QueryClientProvider>,
    );
    const el = document.querySelector(".theta-rich-text-input") as HTMLElement;
    fireEvent.focus(el);
    return el;
  }
  afterEach(cleanup);
  /** One keystroke at the end: the text, the caret after it, then input and keyup as a browser sends them. */
  function type(el: HTMLElement, text: string) {
    for (const ch of text) {
      act(() => {
        el.textContent = (el.textContent ?? "") + ch;
        const caret = document.createRange();
        caret.setStart(el.firstChild!, el.textContent.length);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(caret);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch }));
      });
      fireEvent.keyUp(el, { key: ch });
    }
  }

  it("goes on past a space while somebody matches, in any order", () => {
    const el = setup();
    type(el, "hej @chem ni");
    expect(screen.getByText("Niels Ørbæk Chemnitz")).toBeTruthy();
  });

  it("closes on a space after a word nobody matched: the text is plain text", () => {
    const el = setup();
    type(el, "@xyz ");
    type(el, "b");
    // "b" alone would be Bo, but it is no query now.
    expect(screen.queryByText("Bo Bendtsen")).toBeNull();
  });

  it("closes after the third word", () => {
    const el = setup();
    type(el, "@niels ørbæk chemnitz");
    expect(screen.getByText("Niels Ørbæk Chemnitz")).toBeTruthy();
    type(el, " ");
    expect(screen.queryByText("Niels Ørbæk Chemnitz")).toBeNull();
  });

  it("closes on Escape", () => {
    const el = setup();
    type(el, "@chem n");
    expect(screen.getByText("Niels Ørbæk Chemnitz")).toBeTruthy();
    fireEvent.keyDown(el, { key: "Escape" });
    fireEvent.keyUp(el, { key: "Escape" });
    expect(screen.queryByText("Niels Ørbæk Chemnitz")).toBeNull();
    type(el, "i");
    expect(screen.queryByText("Niels Ørbæk Chemnitz")).toBeNull();
  });

  it("closes when the caret moves away", () => {
    const again = setup();
    type(again, "hej @chem n");
    expect(screen.getByText("Niels Ørbæk Chemnitz")).toBeTruthy();
    const away = document.createRange();
    away.setStart(again.firstChild!, 2);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(away);
    fireEvent.mouseUp(again);
    expect(screen.queryByText("Niels Ørbæk Chemnitz")).toBeNull();
    // Back at the end, the words after the space are plain text now.
    const back = document.createRange();
    back.setStart(again.firstChild!, again.textContent!.length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(back);
    fireEvent.mouseUp(again);
    expect(screen.queryByText("Niels Ørbæk Chemnitz")).toBeNull();
  });
});
