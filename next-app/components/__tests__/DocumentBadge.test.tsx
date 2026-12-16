import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ExtensionBadge } from "../DocumentBadge";

/** OSO-1698: five kinds of file, each its own colour; the label is the extension. */
describe("ExtensionBadge", () => {
  it.each([
    ["pdf", "pdf"],
    ["docx", "text"],
    ["TXT", "text"],
    ["rtf", "text"],
    ["xlsx", "sheet"],
    ["csv", "sheet"],
    ["pptx", "slides"],
    ["odp", "slides"],
    ["zip", "other"],
    ["", "other"],
  ])("draws a .%s as %s", (extension, kind) => {
    const { container } = render(<ExtensionBadge extension={extension} />);
    expect(container.querySelector("[data-kind]")?.getAttribute("data-kind")).toBe(kind);
  });

  it("labels the badge with the extension in capitals", () => {
    render(<ExtensionBadge extension="xlsx" />);
    expect(screen.getByText("XLSX")).toBeTruthy();
  });

  it("draws each kind in its tokens, so Høj kontrast can restyle them", () => {
    const { container } = render(<ExtensionBadge extension="pdf" />);
    const badge = container.querySelector("[data-kind]")!;
    expect(badge.className).toContain("bg-file-pdf");
    expect(badge.className).toContain("text-file-pdf-foreground");
    expect(badge.className).not.toMatch(/\[#[0-9a-f]{6}\]/i);
  });

  it("gives the badge an edge for Høj kontrast and Windows high contrast", () => {
    const { container } = render(<ExtensionBadge extension="pdf" />);
    const badge = container.querySelector("[data-kind]")!;
    expect(badge.className).toContain("hc-edge");
    expect(badge.className).toContain("forced-colors:border-[CanvasText]");
  });
});
