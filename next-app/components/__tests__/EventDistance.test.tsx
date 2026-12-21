import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { EventDistance } from "../EventCard";
import type { ThetaEvent } from "@/lib/hooks/useEvents";

/** Where an event is, and how far, on Begivenheder's place search (OSO-2357). */
const event = (patch: Partial<ThetaEvent>) =>
  ({ location: null, distanceKm: null, mapPoint: null, groups: [{ id: 1, name: "Strikkeklubben" }], ...patch }) as unknown as ThetaEvent;
const text = (e: ThetaEvent) => render(<EventDistance event={e} />).container.textContent;

describe("EventDistance", () => {
  it("names the place and the distance to the event's own pin", () => {
    expect(text(event({ location: "Musikhuset", distanceKm: 3.24, mapPoint: { lat: 56, lng: 10, source: "event", groupId: null, groupName: null } }))).toBe("Musikhuset, 3,2 km");
  });

  it("measured to the group's pin: about, and the group's name when the event has no place text", () => {
    expect(text(event({ distanceKm: 1.8, mapPoint: { lat: 56, lng: 10, source: "group", groupId: 1 as never, groupName: "Strikkeklubben" } }))).toBe("Strikkeklubben, ca. 1,8 km");
    expect(text(event({ location: "Biblioteket", distanceKm: 1.8, mapPoint: { lat: 56, lng: 10, source: "group", groupId: 1 as never, groupName: "Strikkeklubben" } }))).toBe("Biblioteket, ca. 1,8 km");
  });

  it("co-hosted, names the group whose pin placed it, not the first host", () => {
    const cohosted = event({
      groups: [{ id: 1, name: "Strikkeklubben" }, { id: 2, name: "Byens Kor" }],
      distanceKm: 4.2,
      mapPoint: { lat: 56, lng: 10, source: "group", groupId: 2, groupName: "Byens Kor" },
    } as never);
    expect(text(cohosted)).toBe("Byens Kor, ca. 4,2 km");
  });

  it("from a town, an area or the profile's area: about, for the event's own pin too", () => {
    const e = event({ location: "Musikhuset", distanceKm: 0.74, mapPoint: { lat: 56, lng: 10, source: "event", groupId: null, groupName: null } });
    expect(render(<EventDistance event={e} approximate />).container.textContent).toBe("Musikhuset, ca. 0,7 km");
  });

  it("without a distance, the place text alone", () => {
    expect(text(event({ location: "Musikhuset" }))).toBe("Musikhuset");
  });
});
