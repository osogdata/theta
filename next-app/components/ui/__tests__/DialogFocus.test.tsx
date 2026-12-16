import { describe, it, expect, vi } from "vitest";
import { StrictMode, useEffect, useRef, useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { Dialog, DialogBody, DialogDescription, DialogHeader, DialogTitle } from "../Dialog";

/**
 * OSO-402 — THE KEYBOARD HALF OF "A MODAL IS OPEN"
 *
 * Measured before the fix, on the post composer: after clicking the trigger,
 * `document.activeElement` was still the element BEHIND the overlay, there
 * were zero `[role=dialog]` on the page, and Tab walked straight out into the
 * content the backdrop was covering. Those are properties of "a modal", so
 * they are answered in `Dialog` and asserted here rather than per composer.
 */
describe("Dialog — focus", () => {
  it("moves focus into the panel when it opens", () => {
    render(
      <Dialog open>
        <DialogBody>
          <button>Første</button>
          <button>Anden</button>
        </DialogBody>
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByText("Første"));
  });

  it("leaves focus alone when a child has already claimed it", () => {
    // A child's autofocus effect runs BEFORE the dialog's, and taking focus
    // back off it to hand it to the close button is the OSO-402 bug inverted.
    render(
      <Dialog open>
        <DialogBody>
          <button>Luk</button>
          <input autoFocus aria-label="skriv" />
        </DialogBody>
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByLabelText("skriv"));
  });

  it("keeps a child's focus through Strict Mode's double effect run", () => {
    // `next dev` mounts every effect twice. The composer's editor focuses
    // itself ONCE (a latch, like `RichTextInput`'s autoFocus), so when the
    // dialog's cleanup handed focus back to the trigger and the re-run moved
    // it to the first stop, the caret landed on "Luk" on every dev box.
    function LatchedAutofocus() {
      const ref = useRef<HTMLInputElement>(null);
      const done = useRef(false);
      useEffect(() => {
        if (done.current) return;
        done.current = true;
        ref.current?.focus();
      }, []);
      return <input ref={ref} aria-label="skriv" />;
    }
    // Opened from a trigger that HAS focus: that is where the cleanup sends it.
    function Composer() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Skriv opslag</button>
          {/* Mounted on open, as `PostComposer` does — Strict Mode double-runs
              effects on MOUNT, not on an update of an already-mounted dialog. */}
          {open && (
            <Dialog open>
              <DialogBody>
                <button>Luk</button>
                <LatchedAutofocus />
              </DialogBody>
            </Dialog>
          )}
        </>
      );
    }
    render(
      <StrictMode>
        <Composer />
      </StrictMode>,
    );
    const trigger = screen.getByText("Skriv opslag");
    trigger.focus();
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByLabelText("skriv"));
  });

  it("wraps Tab from the last stop back to the first, and Shift+Tab the other way", () => {
    render(
      <Dialog open>
        <DialogBody>
          <button>Første</button>
          <button>Sidste</button>
        </DialogBody>
      </Dialog>,
    );
    const first = screen.getByText("Første");
    const last = screen.getByText("Sidste");

    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("hands focus back to the trigger when it closes", () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Åbn</button>
          <Dialog open={open} onClose={() => setOpen(false)}>
            <DialogBody>
              <button onClick={() => setOpen(false)}>Luk</button>
            </DialogBody>
          </Dialog>
        </>
      );
    }
    render(<Harness />);
    const trigger = screen.getByText("Åbn");
    trigger.focus();
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByText("Luk"));

    fireEvent.click(screen.getByText("Luk"));
    expect(document.activeElement).toBe(trigger);
  });
});

describe("Dialog — the accessible name", () => {
  it("names itself with its DialogTitle", () => {
    render(
      <Dialog open>
        <DialogHeader>
          <DialogTitle>Opret opslag</DialogTitle>
        </DialogHeader>
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Opret opslag" })).toBeInTheDocument();
  });

  it("falls back to `label` for a dialog that renders no title", () => {
    render(
      <Dialog open label="Om samtalen">
        <DialogBody>indhold</DialogBody>
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Om samtalen" })).toBeInTheDocument();
  });

  /**
   * A NAME THAT POINTS AT NOTHING IS WORSE THAN NO NAME. `aria-labelledby` was
   * set to the panel's own generated id whenever `label` was absent, whether or
   * not a `DialogTitle` had rendered one — so a caller with neither hands a
   * screen reader a dangling reference. The id is registered by the title that
   * actually rendered, so there is nothing to dangle.
   */
  it("points at no title when it has none to point at", () => {
    render(
      <Dialog open>
        <DialogBody>bare noget prosa</DialogBody>
      </Dialog>,
    );
    expect(screen.getByRole("dialog")).not.toHaveAttribute("aria-labelledby");
  });

  /** And a title that brought its own id is the one the panel points at. */
  it("uses the id a DialogTitle was given", () => {
    render(
      <Dialog open>
        <DialogHeader>
          <DialogTitle id="min-titel">Slet gruppen</DialogTitle>
        </DialogHeader>
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Slet gruppen" })).toHaveAttribute(
      "aria-labelledby",
      "min-titel",
    );
  });
});

describe("Dialog — stacking", () => {
  /**
   * The composer opens a "discard this?" confirmation on top of itself. One
   * Escape must close the confirmation and NOT the composer it was asking
   * about — otherwise the answer to "are you sure?" is "yes" by default.
   */
  it("ignores an Escape something inside has already answered", () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose}>
        <DialogBody>
          {/* Stands in for RichTextInput's mention dropdown, which consumes
              the Escape that dismisses it. */}
          <input
            aria-label="skriv"
            onKeyDown={(e) => {
              if (e.key === "Escape") e.preventDefault();
            }}
          />
        </DialogBody>
      </Dialog>,
    );
    fireEvent.keyDown(screen.getByLabelText("skriv"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    // …and still closes on an Escape nothing claimed.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  /**
   * A `Dialog` rendered inside another one is that dialog's next STEP (one
   * dialog at a time, Figma 2026-12-03), and Escape steps back from it: the
   * step closes, the dialog around it stays.
   */
  it("gives Escape to a dialog nested inside another, not to the one around it", () => {
    const closeOuter = vi.fn();
    const closeInner = vi.fn();
    render(
      <Dialog open onClose={closeOuter} label="ydre">
        <DialogBody>
          <button>ydre knap</button>
          <Dialog open onClose={closeInner} label="indre">
            <DialogBody>
              <button>indre knap</button>
            </DialogBody>
          </Dialog>
        </DialogBody>
      </Dialog>,
    );

    fireEvent.keyDown(screen.getByText("indre knap"), { key: "Escape" });
    expect(closeInner).toHaveBeenCalledTimes(1);
    expect(closeOuter).not.toHaveBeenCalled();
  });

  it("gives Escape to the top-most dialog only", () => {
    const closeOuter = vi.fn();
    const closeInner = vi.fn();
    render(
      <>
        <Dialog open onClose={closeOuter}>
          <DialogBody>ydre</DialogBody>
        </Dialog>
        <Dialog open onClose={closeInner}>
          <DialogBody>indre</DialogBody>
        </Dialog>
      </>,
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(closeInner).toHaveBeenCalledTimes(1);
    expect(closeOuter).not.toHaveBeenCalled();
  });
});

/**
 * ONE DIALOG AT A TIME (Figma, 2026-12-03): a dialog opened inside another is
 * drawn in its place, with a ‹ back, and the one under it is kept as it was.
 */
describe("Dialog — a dialog opened inside another is its next step", () => {
  function Flow({ onCloseAll = () => {} }: { onCloseAll?: () => void }) {
    const [qr, setQr] = useState(false);
    return (
      <Dialog open onClose={onCloseAll}>
        <DialogHeader onClose={onCloseAll}>
          <DialogTitle>Inviter</DialogTitle>
          <DialogDescription>Ydre beskrivelse</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <input aria-label="kladde" defaultValue="" />
          <button onClick={() => setQr(true)}>QR-kode</button>
          <Dialog open={qr} onClose={() => setQr(false)}>
            <DialogHeader onClose={() => setQr(false)}>
              <DialogTitle>QR</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <button>Hent PNG</button>
            </DialogBody>
          </Dialog>
        </DialogBody>
      </Dialog>
    );
  }

  it("takes the panel's place, named by its own title, with nothing of the dialog under it showing", () => {
    render(<Flow />);
    fireEvent.change(screen.getByLabelText("kladde"), { target: { value: "halvt skrevet" } });
    fireEvent.click(screen.getByText("QR-kode"));
    const panels = screen.getAllByRole("dialog");
    expect(panels).toHaveLength(1);
    expect(panels[0]).toHaveAccessibleName("QR");
    // Not described by the hidden dialog's description.
    expect(panels[0]).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByRole("button", { name: "QR-kode" })).toBeNull();
    expect(screen.getByRole("button", { name: "Tilbage" })).toBe(document.activeElement);
  });

  it("goes back with the ‹, keeping what was typed and giving focus back to the opener", async () => {
    render(<Flow />);
    fireEvent.change(screen.getByLabelText("kladde"), { target: { value: "halvt skrevet" } });
    const opener = screen.getByText("QR-kode");
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Tilbage" }));
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Inviter");
    expect(screen.getByLabelText("kladde")).toHaveValue("halvt skrevet");
    await new Promise((r) => requestAnimationFrame(r));
    expect(document.activeElement).toBe(opener);
  });

  it("steps back on Escape, and the ✕ closes the whole dialog", () => {
    const closeAll = vi.fn();
    render(<Flow onCloseAll={closeAll} />);
    fireEvent.click(screen.getByText("QR-kode"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(closeAll).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "QR-kode" })).toBeInTheDocument();

    fireEvent.click(screen.getByText("QR-kode"));
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    expect(closeAll).toHaveBeenCalledTimes(1);
  });
});
