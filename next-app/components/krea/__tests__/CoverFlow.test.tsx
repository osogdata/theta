import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CoverFlow } from "../CoverFlow";

// The cropper and the craft room draw on canvases jsdom does not have. What
// matters here is what the flow does with what they hand back.
vi.mock("@/components/ImageCropper", () => ({
  ImageCropper: ({ onCrop, onCancel, onKrea }: { onCrop: (b: Blob, at?: number) => void; onCancel: () => void; onKrea?: (photo: string | null) => void }) => (
    <div>
      <button type="button" onClick={() => onCrop(new Blob(["x"], { type: "image/jpeg" }), 40)}>beskaer</button>
      <button type="button" onClick={onCancel}>fortryd beskaering</button>
      {onKrea && <button type="button" onClick={() => onKrea("blob:picked")}>til krea</button>}
    </div>
  ),
}));
const clearKreaDraft = vi.fn();
vi.mock("../KreaDialog", () => ({
  clearKreaDraft: (...a: unknown[]) => clearKreaDraft(...a),
  KreaDialog: ({ open, onUse, onClose, photo, cover }: { open: boolean; onUse: (f: File) => void; onClose: () => void; photo?: string; cover?: string | null }) =>
    open ? (
      <div data-testid="krea" data-photo={photo ?? ""} data-cover={cover ?? ""}>
        <button
          type="button"
          onClick={() => {
            onClose();
            onUse(new File(["k"], "karton.jpg", { type: "image/jpeg" }));
          }}
        >
          brug karton
        </button>
      </div>
    ) : null,
}));

function Screen({ onCrop, draftKey = "u1-g2", cover }: { onCrop: Parameters<typeof CoverFlow>[0]["onCrop"]; draftKey?: string | null; cover?: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Skift coverbillede</button>
      <CoverFlow open={open} onClose={() => setOpen(false)} aspect={3} draftKey={draftKey} cover={cover} onCrop={onCrop} />
    </>
  );
}

const pickFile = (type = "image/png") =>
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [new File(["x"], "c", { type })] },
  });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  clearKreaDraft.mockClear();
  URL.createObjectURL = () => "blob:picked";
});

describe("CoverFlow", () => {
  it("takes a picked picture through the cropper and leaves no karton to forget", async () => {
    const onCrop = vi.fn();
    render(<Screen onCrop={onCrop} />);
    press("Skift coverbillede");
    pickFile();
    // The pick step has made way for the cropper.
    expect(screen.queryByText("Vælg et billede")).toBeNull();
    press("beskaer");
    await waitFor(() => expect(onCrop).toHaveBeenCalledTimes(1));
    expect(onCrop.mock.calls[0][1]).toBe(40);
    expect(screen.queryByRole("button", { name: "beskaer" })).toBeNull();
    expect(clearKreaDraft).not.toHaveBeenCalled();
  });

  it("stays on the pick step for a file that is not a picture", () => {
    render(<Screen onCrop={vi.fn()} />);
    press("Skift coverbillede");
    pickFile("application/pdf");
    expect(screen.getByRole("alert")).toHaveTextContent("Det er ikke et billede");
    expect(screen.queryByRole("button", { name: "beskaer" })).toBeNull();
    // Closed and opened again, the complaint is gone.
    fireEvent.keyDown(document, { key: "Escape" });
    press("Skift coverbillede");
    expect(screen.getByRole("alert")).toHaveTextContent("");
  });

  it("forgets the karton once a cover made in krearummet is saved", async () => {
    const onCrop = vi.fn().mockResolvedValue(undefined);
    render(<Screen onCrop={onCrop} />);
    press("Skift coverbillede");
    press("Lav dit eget i krearummet");
    // Entered directly: no photo to bring.
    expect(screen.getByTestId("krea")).toHaveAttribute("data-photo", "");
    press("brug karton");
    press("beskaer");
    await waitFor(() => expect(clearKreaDraft).toHaveBeenCalledWith("u1-g2", 3));
  });

  it("keeps the karton when the cover is not saved", async () => {
    const onCrop = vi.fn().mockRejectedValue(new Error("nej"));
    render(<Screen onCrop={onCrop} />);
    press("Skift coverbillede");
    press("Lav dit eget i krearummet");
    press("brug karton");
    press("beskaer");
    await waitFor(() => expect(onCrop).toHaveBeenCalled());
    await act(async () => {});
    expect(clearKreaDraft).not.toHaveBeenCalled();
  });

  it("keeps the karton of a picture only held for now, until the caller forgets it", async () => {
    let forget: (() => void) | undefined;
    const onCrop = vi.fn((_b: Blob, _at: number | undefined, f: () => void) => {
      forget = f;
      return false;
    });
    render(<Screen onCrop={onCrop} />);
    press("Skift coverbillede");
    press("Lav dit eget i krearummet");
    press("brug karton");
    press("beskaer");
    await waitFor(() => expect(onCrop).toHaveBeenCalled());
    await act(async () => {});
    expect(clearKreaDraft).not.toHaveBeenCalled();
    forget!();
    expect(clearKreaDraft).toHaveBeenCalledWith("u1-g2", 3);
  });

  it("hands krearummet the cover there is now, to start from (OSO-1650)", () => {
    render(<Screen onCrop={vi.fn()} cover="/api/v1/media/7/cover" />);
    press("Skift coverbillede");
    press("Lav dit eget i krearummet");
    expect(screen.getByTestId("krea")).toHaveAttribute("data-cover", "/api/v1/media/7/cover");
  });

  it("brings the picture that would not fit the cropper into krearummet", () => {
    render(<Screen onCrop={vi.fn()} />);
    press("Skift coverbillede");
    pickFile();
    press("til krea");
    expect(screen.getByTestId("krea")).toHaveAttribute("data-photo", "blob:picked");
  });

  it("does not offer krearummet to nobody in particular", () => {
    render(<Screen onCrop={vi.fn()} draftKey={null} />);
    press("Skift coverbillede");
    expect(screen.queryByRole("button", { name: "Lav dit eget i krearummet" })).toBeNull();
    pickFile();
    expect(screen.queryByRole("button", { name: "til krea" })).toBeNull();
  });

  it("gives the focus back to the button that started it", async () => {
    render(<Screen onCrop={vi.fn()} />);
    const start = screen.getByRole("button", { name: "Skift coverbillede" });
    start.focus();
    press("Skift coverbillede");
    pickFile();
    press("fortryd beskaering");
    await waitFor(() => expect(document.activeElement).toBe(start));
  });
});
