import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaError } from "@theta/api-client";
import { MessageComposer } from "../MessageComposer";
import { BOT_ADDRESS_CLASS } from "@/lib/richText/editorDom";

/**
 * "KÆRE HJÆLPEREN" IN THE COMPOSER. In a group DM the bot only answers a
 * message that opens by greeting it by name (lib/botAddress.ts). The moment
 * the draft does, those words light up inside the text — wrapped in a
 * gradient span by the editor — and a sparkle pops beside them once, so the
 * writer knows they hit the words exactly.
 */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  // The box is useDraft-backed, so an untidied body leaks into the next test.
  localStorage.clear();
});

function renderComposer(bots?: { id: number; name: string }[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MessageComposer draftScope="message:test" onSend={vi.fn()} bots={bots} />
    </QueryClientProvider>,
  );
}

function editor(): HTMLElement {
  return document.querySelector(".theta-rich-text-input") as HTMLElement;
}

function type(text: string) {
  const el = editor();
  el.textContent = text;
  fireEvent.input(el);
}

/** The text the gradient span covers, or null when nothing is lit. */
function lit(): string | null {
  const spans = editor().querySelectorAll(`span.${BOT_ADDRESS_CLASS}`);
  if (spans.length === 0) return null;
  expect(spans).toHaveLength(1);
  return spans[0]!.textContent;
}

describe("MessageComposer — addressing a bot in a group DM", () => {
  it("lights up exactly the greeting once the draft opens with Kære and the bot's name", () => {
    renderComposer([{ id: 10, name: "Hjælperen" }]);
    expect(lit()).toBeNull();

    type("kære hjælperen, hvornår er der møde?");
    expect(lit()).toBe("kære hjælperen");
    // The editor's text is untouched by the wrapping — what gets sent is too.
    expect(editor().textContent).toBe("kære hjælperen, hvornår er der møde?");
  });

  it("keeps the highlight on the greeting only, whatever follows, and drops it when the name breaks", () => {
    renderComposer([{ id: 10, name: "Hjælperen" }]);
    type("  Kære Hjælperen");
    expect(lit()).toBe("Kære Hjælperen");

    // The browser types INTO the span when the caret sits at its end; the
    // next pass splits the extra text back out.
    const span = editor().querySelector(`span.${BOT_ADDRESS_CLASS}`)!;
    span.textContent = "Kære Hjælperen og alle andre";
    fireEvent.input(editor());
    expect(lit()).toBe("Kære Hjælperen");
    expect(editor().textContent).toBe("  Kære Hjælperen og alle andre");

    type("  Kære Hjælperens venner");
    expect(lit()).toBeNull();
    expect(editor().querySelector("span")).toBeNull();
  });

  it("sparkles once when the greeting is first completed, not on every keystroke after", () => {
    renderComposer([{ id: 10, name: "Hjælperen" }]);
    type("Kære Hjælpere");
    expect(screen.queryByTestId("bot-address-sparkle")).toBeNull();

    type("Kære Hjælperen");
    expect(screen.getAllByTestId("bot-address-sparkle")).toHaveLength(1);

    type("Kære Hjælperen, hej");
    expect(screen.getAllByTestId("bot-address-sparkle")).toHaveLength(1);

    // A one-shot: gone once its animation has had its second.
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(screen.queryByTestId("bot-address-sparkle")).toBeNull();
    expect(lit()).toBe("Kære Hjælperen");
  });

  it("does nothing when there is no bot in the room, whatever the draft says", () => {
    renderComposer();
    type("Kære Hjælperen");
    expect(lit()).toBeNull();
    expect(screen.queryByTestId("bot-address-sparkle")).toBeNull();
  });
});

/**
 * As in Messenger (Thea, 2026-11-24): the field keeps focus through a send,
 * so a phone keyboard that is up stays up and one that is down stays down.
 */
describe("MessageComposer — across a send", () => {
  function setup(onSend: () => Promise<void>) {
    vi.useRealTimers();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MessageComposer draftScope="message:test" uploadScope={{ type: "conversation", id: 1 }} onSend={onSend} />
      </QueryClientProvider>,
    );
  }

  it("keeps the caret in the field, empty at once, ready for the next message", async () => {
    let finish!: () => void;
    const onSend = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    setup(onSend);
    type("Hej");
    editor().focus();
    const send = screen.getByRole("button", { name: "Send" });
    // Pressing send does not take focus from the field.
    expect(fireEvent.pointerDown(send)).toBe(false);
    fireEvent.click(send);

    await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(editor().textContent).toBe("");
    expect(editor()).not.toHaveAttribute("contenteditable", "false");
    expect(document.activeElement).toBe(editor());
    await act(async () => finish());
    expect(document.activeElement).toBe(editor());
  });

  it("leaves the keyboard down when it was down at the send", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    setup(onSend);
    type("Hej");
    editor().blur();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(document.activeElement).not.toBe(editor());
  });

  it("puts the text back when the send fails", async () => {
    const onSend = vi.fn().mockRejectedValue(new Error("Beskeden kunne ikke sendes."));
    setup(onSend);
    type("Hej");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(editor().textContent).toBe("Hej"));
  });

  it("says why the server refused it, in the field's own words (OSO-2331)", async () => {
    const message = "Beskeden kan højst være 20.000 tegn.";
    const onSend = vi.fn().mockRejectedValue(
      new ThetaError({
        code: "validationFailed",
        status: 422,
        message: "Ugyldige felter.",
        fields: [{ path: "bodyMarkdown", code: "validationFailed", message }],
      }),
    );
    setup(onSend);
    type("Hej");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it("keeps what was typed while the message was sending", async () => {
    let finish!: () => void;
    const onSend = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    setup(onSend);
    type("Hej");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
    type("Og en til");
    await act(async () => finish());
    expect(editor().textContent).toBe("Og en til");
  });

  it("puts a failed message back ahead of what was typed while it was sending", async () => {
    let fail!: (e: Error) => void;
    const onSend = vi.fn(() => new Promise<void>((_, reject) => (fail = reject)));
    setup(onSend);
    type("Hej");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
    type("Og en til");
    await act(async () => fail(new Error("Beskeden kunne ikke sendes.")));
    expect(editor().textContent).toMatch(/^Hej\s*Og en til$/);
  });

  it("puts a failed message back as it was shown, not as it was sent", async () => {
    const onSend = vi.fn().mockRejectedValue(new Error("Beskeden kunne ikke sendes."));
    setup(onSend);
    editor().innerHTML = 'Hej <span class="theta-mention" data-user-id="7" contenteditable="false">@Bo</span> ';
    fireEvent.input(editor());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(onSend.mock.calls[0]![0].text).toBe("Hej @[7]");
    await vi.waitFor(() => expect(editor().textContent).toContain("@Bo"));
    expect(editor().textContent).not.toContain("@[7]");
  });
});

/**
 * OSO-1525: the chat works like the comment field. Enter makes a new line,
 * Cmd/Ctrl+Enter sends, and the same hint says so. A message sent on Enter
 * ("Hej Niels") left the rest of it behind.
 */
describe("MessageComposer — Enter makes a new line", () => {
  function setup() {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const onSend = vi.fn().mockResolvedValue(undefined);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={qc}>
        <MessageComposer draftScope="message:test" onSend={onSend} />
      </QueryClientProvider>,
    );
    type("Hej Niels");
    const range = document.createRange();
    range.selectNodeContents(editor());
    range.collapse(false);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    return { onSend, view };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("breaks the line on Enter instead of sending", () => {
    const { onSend } = setup();
    fireEvent.keyDown(editor(), { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(editor().innerHTML).toContain("<br>");
  });

  it("sends on Ctrl+Enter", () => {
    const { onSend } = setup();
    fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("shows the comment field's hint", () => {
    const { view } = setup();
    expect(view.container.textContent).toContain("Ctrl + Enter sender · Enter laver linjeskift");
  });
});

describe("MessageComposer — opening with the caret", () => {
  it("takes focus without scrolling the page: it stands in a frame already on screen", () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <MessageComposer draftScope="message:test" onSend={vi.fn()} autoFocus />
        </QueryClientProvider>,
      );
      expect(document.activeElement).toBe(editor());
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    } finally {
      focus.mockRestore();
    }
  });
});
