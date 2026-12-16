import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_STATE } from "@/lib/begivenhederUrl";
import { axeViolations } from "./axe";

vi.mock("@/lib/hooks/usePlaces", () => ({
  usePlaceSearch: () => ({ data: [], isSuccess: true, isFetching: false, error: null }),
}));

const { EventFilters } = await import("@/app/begivenheder/EventFilters");

/** Begivenheder's filter bar (OSO-2357): a member's, with a place, Vælg datoer, and the Sted panel open with suggestions. */
describe("axe: Begivenheder's filters", () => {
  it("finds nothing in the bar or the open place panel", async () => {
    const { container } = render(
      <EventFilters
        state={{ ...DEFAULT_STATE, whose: "mine", place: { kind: "area", token: "postnummer:8000" }, time: "dates", from: "2026-12-20", to: null }}
        signedIn
        placeName="8000 Aarhus C"
        placed
        position={{ status: "denied" }}
        onChange={() => {}}
        onNearMe={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Sted:/ }));
    fireEvent.change(screen.getByRole("combobox", { name: /Søg efter by/ }), { target: { value: "Aarh" } });
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("finds nothing with the phone's Tid panel open, Vælg datoer chosen", async () => {
    const { container } = render(
      <EventFilters
        state={{ ...DEFAULT_STATE, time: "dates", from: null, to: "2026-12-24" }}
        signedIn={false}
        placeName={null}
        placed={false}
        position={{ status: "idle" }}
        onChange={() => {}}
        onNearMe={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Tidsrum:/ }));
    expect(screen.getByRole("dialog", { name: "Tidsrum" })).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });
});
