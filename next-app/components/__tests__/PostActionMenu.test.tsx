import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { PostActionMenu } from "../PostActionMenu";

/**
 * THE ROWS THIS MENU DRAWS, INCLUDING THE ONES NOTHING ELSE RENDERS — OSO-614
 *
 * The `flagDone` row had no test at all, and the migration onto `ActionMenu`
 * put the literal characters `✓` into its JSX text instead of a checkmark.
 * Typecheck, lint and 1320 unit tests all passed; only `next build` caught it,
 * because Turbopack's parser rejects the sequence outright — and had it parsed,
 * a reader would have been shown "Anmeldt ✓".
 *
 * A branch nothing renders is a branch nothing checks.
 */
function renderMenu(props: Partial<Parameters<typeof PostActionMenu>[0]> = {}) {
  const noop = () => {};
  return render(
    <PostActionMenu
      authorName="Peter"
      open
      setOpen={noop}
      onOpenPost={noop}
      onMessageParticipants={null}
      canEdit={false}
      onStartEdit={noop}
      editLoading={false}
      canHide={false}
      onHide={noop}
      canUnhide={false}
      onUnhide={noop}
      canPin={false}
      onPin={noop}
      canUnpin={false}
      onUnpin={noop}
      canDelete={false}
      onDelete={noop}
      canFlag={false}
      flagDone={false}
      onFlag={noop}
      {...props}
    />,
  );
}

describe("PostActionMenu", () => {
  it("turns the post's notifications off, or on again, for a reader who can (OSO-1640)", () => {
    const onToggleNotifications = vi.fn();
    const { unmount } = renderMenu({ notificationsMuted: false, onToggleNotifications });
    fireEvent.click(screen.getByRole("menuitem", { name: "Slå notifikationer fra for opslaget" }));
    expect(onToggleNotifications).toHaveBeenCalledTimes(1);
    unmount();
    renderMenu({ notificationsMuted: true, onToggleNotifications });
    expect(screen.getByRole("menuitem", { name: "Slå notifikationer til for opslaget" })).toBeInTheDocument();
  });

  it("has no notifications row for a reader who cannot (`null`)", () => {
    renderMenu({ notificationsMuted: null, onToggleNotifications: () => {} });
    expect(screen.queryByRole("menuitem", { name: /notifikationer/ })).toBeNull();
  });

  it("saves the post, or takes it off Gemte opslag, right after the notifications row", () => {
    const onToggleBookmark = vi.fn();
    const { unmount } = renderMenu({
      notificationsMuted: false,
      onToggleNotifications: () => {},
      bookmarked: false,
      onToggleBookmark,
    });
    const rows = screen.getAllByRole("menuitem").map((row) => row.textContent);
    expect(rows.indexOf("Gem opslag")).toBe(rows.indexOf("Slå notifikationer fra for opslaget") + 1);
    fireEvent.click(screen.getByRole("menuitem", { name: "Gem opslag" }));
    expect(onToggleBookmark).toHaveBeenCalledTimes(1);
    unmount();
    renderMenu({ bookmarked: true, onToggleBookmark });
    expect(screen.getByRole("menuitem", { name: "Fjern fra gemte" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Gem opslag" })).toBeNull();
  });

  it("has no save row where the post cannot be saved (`null`)", () => {
    renderMenu({ bookmarked: null, onToggleBookmark: () => {} });
    expect(screen.queryByRole("menuitem", { name: /Gem opslag|Fjern fra gemte/ })).toBeNull();
  });

  it("says a post has already been reported, with a real checkmark", () => {
    renderMenu({ canFlag: true, flagDone: true });
    expect(screen.getByText("Anmeldt ✓")).toBeVisible();
    // The row states a fact; it is not something to click again.
    expect(screen.queryByRole("button", { name: /Anmeldt/ })).toBeNull();
  });

  it("offers the report row when it has not been reported, and it opens Anmeld", () => {
    const onFlag = vi.fn();
    renderMenu({ canFlag: true, flagDone: false, onFlag });
    fireEvent.click(screen.getByRole("menuitem", { name: "Anmeld" }));
    expect(onFlag).toHaveBeenCalledTimes(1);
  });

  it("has no Kopiér link til opslag — it is in the Del button", () => {
    renderMenu();
    expect(screen.queryByRole("menuitem", { name: "Kopiér link til opslag" })).toBeNull();
  });

  /** OSO-1047: the row is there when the card has somebody to write to. */
  it("writes to the participants from Skriv til deltagerne, and only when offered", () => {
    const onMessageParticipants = vi.fn();
    const { unmount } = renderMenu({ onMessageParticipants });
    fireEvent.click(screen.getByRole("menuitem", { name: "Skriv til deltagerne" }));
    expect(onMessageParticipants).toHaveBeenCalledTimes(1);
    unmount();

    renderMenu();
    expect(screen.queryByRole("menuitem", { name: "Skriv til deltagerne" })).toBeNull();
  });

  /** OSO-882: the row opens the post; on the post's own page there is no row. */
  it("opens the post from Gå til opslag, and drops the row on the post page", () => {
    const onOpenPost = vi.fn();
    const { unmount } = renderMenu({ onOpenPost });
    fireEvent.click(screen.getByRole("menuitem", { name: "Gå til opslag" }));
    expect(onOpenPost).toHaveBeenCalledTimes(1);
    unmount();

    renderMenu({ onOpenPost: null });
    expect(screen.queryByRole("menuitem", { name: "Gå til opslag" })).toBeNull();
  });

  it("draws only the actions the viewer may take", () => {
    renderMenu({ canEdit: true, canDelete: true });
    expect(screen.getByRole("menuitem", { name: "Redigér" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Slet" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Skjul" })).toBeNull();
  });

  /**
   * OSO-876. Fastgør and Frigør come from `can.pin` / `can.unpin` and nothing
   * else — the server says which of the two applies, never both.
   */
  it("offers Fastgør on can.pin and Frigør on can.unpin", () => {
    const onPin = vi.fn();
    const onUnpin = vi.fn();
    const { unmount } = renderMenu({ canPin: true, onPin, onUnpin });
    fireEvent.click(screen.getByRole("menuitem", { name: "Fastgør" }));
    expect(onPin).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menuitem", { name: "Frigør" })).toBeNull();
    unmount();

    renderMenu({ canUnpin: true, onPin, onUnpin });
    fireEvent.click(screen.getByRole("menuitem", { name: "Frigør" }));
    expect(onUnpin).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menuitem", { name: "Fastgør" })).toBeNull();
  });

  it("draws neither pin row for a viewer who may not pin", () => {
    renderMenu({ canEdit: true });
    expect(screen.queryByRole("menuitem", { name: "Fastgør" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Frigør" })).toBeNull();
  });
});
