import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const { qrPngMock, saveBlobMock } = vi.hoisted(() => ({ qrPngMock: vi.fn(), saveBlobMock: vi.fn() }));
vi.mock("@/lib/qr/save", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/qr/save")>()),
  qrPng: qrPngMock,
}));
vi.mock("@/lib/saveBlob", () => ({ saveBlob: saveBlobMock }));

import { ConversationInviteQr } from "../ConversationInviteQr";
import { qrFileName } from "@/lib/qr/draw";

const URL_1 = "https://theta.example.org/invitationer/samtale/abc";

/** OSO-1713: the link's QR code inline under the link, with its PNG to take away. */
describe("ConversationInviteQr", () => {
  beforeEach(() => {
    qrPngMock.mockReset();
    saveBlobMock.mockReset();
  });

  it("draws the code at once, named for a screen reader, and saves the PNG on Hent QR-kode", async () => {
    const png = new Blob(["png"], { type: "image/png" });
    qrPngMock.mockResolvedValue(png);
    render(<ConversationInviteQr url={URL_1} name="Fredagsholdet" />);

    const code = screen.getByRole("img", { name: "QR-kode til Fredagsholdet" });
    expect(code.querySelectorAll("path").length).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: "Hent QR-kode" }));
    await waitFor(() => expect(saveBlobMock).toHaveBeenCalledWith(png, `${qrFileName("Fredagsholdet")}.png`));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says so when the picture cannot be saved", async () => {
    qrPngMock.mockRejectedValue(new Error("no canvas"));
    render(<ConversationInviteQr url={URL_1} name="Fredagsholdet" />);
    fireEvent.click(screen.getByRole("button", { name: "Hent QR-kode" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Kunne ikke gemme billedet.");
    expect(saveBlobMock).not.toHaveBeenCalled();
  });
});
