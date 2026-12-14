import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import AdminPage from "../page";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: { can: { administerSite: true } }, isLoading: false }),
}));
/**
 * Six days: five whole ones and today. The comments added on the four whole
 * days before today are 2, 4, 6 and 9, so 5,3 a day; today's 100 is not over
 * and must not count, nor must the oldest day's 50.
 */
// `vi.hoisted`: the mock factory below runs before this module's own constants.
const { activity } = vi.hoisted(() => {
  const added = [50, 2, 4, 6, 9, 100];
  const zero = { userCount: 0, groupCount: 0, postCount: 0, eventCount: 0, dmMessageCount: 0 };
  return {
    activity: added.map((n, i) => ({
      date: `2026-12-0${i + 1}`,
      ...zero,
      commentCount: n,
      totals: { ...zero, commentCount: 3000 + added.slice(0, i + 1).reduce((a, b) => a + b, 0) },
    })),
  };
});

vi.mock("@/lib/hooks/useAdminStats", () => ({
  useAdminStats: () => ({
    isLoading: false,
    data: {
      totals: {
        userCount: 210,
        groupCount: 34,
        postCount: 1200,
        commentCount: 3400,
        eventCount: 56,
        membershipCount: 780,
        dmMessageCount: 12345,
      },
      activityDays: 30,
      topDays: 7,
      activity,
      newUsers: [],
      newGroups: [],
      mostActiveGroups: [],
    },
  }),
}));

/** The dashboard's figures: the DMs sent sit beside the other totals. */
describe("/admin", () => {
  it("shows the number of direct messages sent", () => {
    render(<AdminPage />);
    // The first is the figure; the second is the heading of its chart.
    const [label] = screen.getAllByText("Beskeder (DM)");
    expect(label.previousElementSibling).toHaveTextContent("12.345");
  });

  it("averages what was new over the four whole days before today", () => {
    render(<AdminPage />);
    const heading = screen.getByRole("heading", { level: 4, name: "Kommentarer" });
    expect(heading.nextElementSibling).toHaveTextContent("5,3 pr. dag");
  });

  it("averages a kind that added nothing to 0, not a dash", () => {
    render(<AdminPage />);
    const heading = screen.getByRole("heading", { level: 4, name: "Grupper" });
    expect(heading.nextElementSibling).toHaveTextContent("0 pr. dag");
  });
});
