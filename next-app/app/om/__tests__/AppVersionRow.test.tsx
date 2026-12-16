import { afterEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { AppVersionRow } from "../AppVersionRow";

/**
 * /om's "Din app" row: the build the shell put on <html data-native-app>
 * (mobile bridge.ts), and nothing on the web or in an app from before it.
 */
afterEach(() => {
  delete document.documentElement.dataset.nativeApp;
});

describe("AppVersionRow", () => {
  it("is not drawn on the web", () => {
    const { container } = render(<AppVersionRow />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the store build and the update it runs", () => {
    document.documentElement.dataset.nativeApp = JSON.stringify({
      version: "1.0.3 (23)",
      update: "2aeb12cd",
      builtAt: "2026-10-14T10:00:00.000Z",
    });
    render(<AppVersionRow />);
    expect(screen.getByText("Din app")).toBeInTheDocument();
    const value = screen.getByText("1.0.3 (23)");
    expect(value.getAttribute("title")).toMatch(/^Bygget .*2026/);
    expect(screen.getByText("2aeb12cd")).toBeInTheDocument();
    expect(value.closest("dd")).toHaveTextContent("1.0.3 (23) · 2aeb12cd");
  });

  it("shows the build alone when it runs the bundle it shipped with", () => {
    document.documentElement.dataset.nativeApp = JSON.stringify({ version: "1.0.3 (23)", update: null, builtAt: null });
    render(<AppVersionRow />);
    expect(screen.getByText("1.0.3 (23)")).toBeInTheDocument();
  });

  it("draws nothing for a value it cannot read", () => {
    document.documentElement.dataset.nativeApp = "{not json";
    const { container } = render(<AppVersionRow />);
    expect(container).toBeEmptyDOMElement();
  });
});
