import { describe, it, expect, afterEach, vi } from "vitest";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaNewsTitle } from "../AboutTitle";

/**
 * The changelog was `/om/nyheder` until the blog took the address (OSO-2326):
 * an old link to one of its days goes on to that day where it is now; any
 * other fragment stays on the blog.
 */
describe("ThetaNewsTitle forwards an old changelog day", () => {
  const replace = vi.fn();
  afterEach(() => {
    vi.unstubAllGlobals();
    replace.mockClear();
  });

  function at(hash: string) {
    vi.stubGlobal("location", { ...window.location, hash, replace });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ThetaNewsTitle />
      </QueryClientProvider>,
    );
  }

  it("sends /om/nyheder#2026-09-08 to the changelog's day", () => {
    at("#2026-09-08");
    expect(replace).toHaveBeenCalledWith("/om/nyheder/changelog#2026-09-08");
  });

  it("leaves any other fragment alone", () => {
    at("#kommentarer");
    expect(replace).not.toHaveBeenCalled();
  });
});
