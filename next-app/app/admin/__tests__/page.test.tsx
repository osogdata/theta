import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import AdminPage from "../page";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: { can: { administerSite: true } }, isLoading: false }),
}));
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
      activity: [],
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
    const label = screen.getByText("Beskeder (DM)");
    expect(label.previousElementSibling).toHaveTextContent("12.345");
  });
});
