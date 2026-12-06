import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { axeViolations } from "@/app/__tests__/axe/axe";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

import { UserGuide } from "../UserGuide";
import { GUIDES, type Platform } from "../guides";
import shotsWeb from "../shots-web.json";
import shotsApp from "../shots-app.json";

const SHOTS: Record<Platform, Record<string, unknown>> = { web: shotsWeb, app: shotsApp };

afterEach(() => {
  document.documentElement.removeAttribute("data-native-shell");
});

/** The two versions of a guide's steps: the web's first, then the app's (UserGuide's order). */
function versions(guideId: string) {
  const section = document.getElementById(guideId)!;
  const lists = [...section.querySelectorAll("ol")].map((ol) => ol.parentElement!.parentElement!);
  return { web: lists[0], app: lists[lists.length - 1] };
}

describe("UserGuide", () => {
  it("has the seven guides, each with an anchor the contents list links to", () => {
    render(<UserGuide />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Brugervejledning: Sådan kommer du i gang");
    // `indhold` is the layout's <main>, the skip link's target.
    expect(document.getElementById("indhold")).toBeNull();
    for (const [i, g] of GUIDES.entries()) {
      const section = document.getElementById(g.id);
      expect(section, g.id).not.toBeNull();
      expect(within(section!).getAllByRole("heading", { level: 2 })[0].textContent).toMatch(new RegExp(`^${i + 1}\\. `));
      // Twice: beside the page on a computer, above it on a phone.
      expect(document.querySelectorAll(`a[href="#${g.id}"]`).length).toBeGreaterThanOrEqual(2);
    }
  });

  it("leaves the first choice to CSS, so the app's version is the first paint in the app", () => {
    render(<UserGuide />);
    const { web, app } = versions("inviter");
    expect(web.className).toBe("native:hidden");
    expect(app.className).toBe("hidden native:block");
    expect(screen.getByRole("radio", { name: "På computeren" }).getAttribute("aria-checked")).toBe("true");
  });

  it("shows only the chosen version once the reader picks one", () => {
    render(<UserGuide />);
    fireEvent.click(screen.getByRole("radio", { name: "I appen" }));
    const { web, app } = versions("inviter");
    expect(web.className).toBe("hidden");
    expect(app.className).toBe("");
    expect(within(app).getByText(/Del link/)).toBeTruthy();
  });

  it("starts on the app inside the app", () => {
    document.documentElement.dataset.nativeShell = "1";
    render(<UserGuide />);
    expect(screen.getByRole("radio", { name: "I appen" }).getAttribute("aria-checked")).toBe("true");
  });

  it("folds the why and the data under the verification guide", () => {
    render(<UserGuide />);
    const details = document.getElementById("verificering")!.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(within(details).getByText("Hvorfor skal man verificere sig, og hvad gør vi med dine oplysninger?")).toBeTruthy();
    expect(within(details).getByText("Når du bruger MitID")).toBeTruthy();
  });

  it("has a picture, and its manifest entry, for every shot a step names", () => {
    for (const g of GUIDES) {
      for (const p of ["web", "app"] as const) {
        for (const step of g.steps[p]) {
          if (!("shot" in step) || !step.shot) continue;
          expect(SHOTS[p][step.shot], `${p}/${step.shot} in shots-${p}.json`).toBeTruthy();
          expect(existsSync(join(__dirname, "../../../../public/brugervejledning", p, `${step.shot}.webp`)), `${p}/${step.shot}.webp`).toBe(true);
        }
      }
    }
  });

  it("finds nothing with axe", async () => {
    const { container } = render(<UserGuide />);
    expect(await axeViolations(container)).toEqual([]);
  });
});
