import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { ShareProfileButton } from "../[id]/ShareProfileButton";

/**
 * DEL DIN PROFIL (OSO-2340, spec R3 and R8): the button beside Redigér on your
 * own profile, and its one dialog: the link with Kopiér, Del where there is a
 * share sheet, and the QR code. Which profile draws it is `ProfileClient.test.tsx`'s.
 */

// The QR dialog drawn at once, not on the first press's import.
vi.mock("next/dynamic", async () => {
  const { QrDialog } = await import("@/components/QrDialog");
  return { default: () => QrDialog };
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "share");
});

const url = () => `${window.location.origin}/profil/1`;

function open() {
  render(<ShareProfileButton userId={1} name="Ida" />);
  const button = screen.getByRole("button", { name: "Del din profil" });
  expect(button.getAttribute("title")).toBe("Del din profil");
  button.focus();
  fireEvent.click(button);
  return { button, dialog: screen.getByRole("dialog", { name: "Del din profil" }) };
}

describe("ShareProfileButton", () => {
  it("opens one dialog: the link with Kopiér, said out loud when copied, and the QR code with its files", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    const { dialog } = open();
    expect(within(dialog).getByText(/kan de trykke Tilføj som kontakt/)).toBeTruthy();
    expect((within(dialog).getByRole("textbox", { name: "Linket til din profil" }) as HTMLInputElement).value).toBe(url());
    fireEvent.click(within(dialog).getByRole("button", { name: "Kopiér" }));
    const copied = await within(dialog).findByRole("button", { name: "Kopieret!" });
    expect(copied.querySelector("[aria-live='polite']")).toBeTruthy();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(url());
    expect(within(dialog).getByText("Den, der scanner koden, kommer til din profil.")).toBeTruthy();
    expect(within(dialog).getByRole("img", { name: "QR-kode til din profil" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Hent PNG" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Hent SVG" })).toBeTruthy();
  });

  it("promises no Tilføj som kontakt for an account nobody can add (R6)", () => {
    render(<ShareProfileButton userId={1} name="Foreningen" contactable={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Del din profil" }));
    const dialog = screen.getByRole("dialog", { name: "Del din profil" });
    expect(within(dialog).getByText("Send linket til din profil til dem, du kender.")).toBeTruthy();
    expect(within(dialog).queryByText(/Tilføj som kontakt/)).toBeNull();
  });

  it("offers Del only where there is a share sheet, titled with who, not an instruction", async () => {
    const first = open();
    expect(within(first.dialog).queryByRole("button", { name: "Del" })).toBeNull();
    cleanup();

    const shareSheet = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { share: shareSheet });
    const { dialog } = open();
    fireEvent.click(within(dialog).getByRole("button", { name: "Del" }));
    await waitFor(() => expect(shareSheet).toHaveBeenCalledWith({ title: "Ida på Theta", url: url() }));
  });

  it("closes on Escape and on its close button, focus back on the share button", async () => {
    const { button } = open();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Luk" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(button);
  });
});
