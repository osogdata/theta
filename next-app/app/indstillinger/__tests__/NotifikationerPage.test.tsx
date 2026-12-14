import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";
import NotifikationerPage from "../notifikationer/page";

/**
 * OSO-1298: "I appen" (the bell and its badge) is a third switch per category,
 * beside Push and E-mail. Messages have none: a message has its own inbox.
 */

const mutate = vi.fn();
// The "Nyheder fra Theta" switches read their own endpoint; ThetaNewsSwitches.test.tsx is their test (OSO-2326).
vi.mock("@/components/thetaNews/ThetaNewsSwitches", () => ({ ThetaNewsSwitches: () => null }));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/components/SettingsSidebar", () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/lib/hooks/useNotificationPreferences", () => ({
  useNotificationPreferences: () => ({
    isLoading: false,
    data: { pushReactions: true, emailReactions: false, inAppReactions: false, groupOverrides: [] },
  }),
  useUpdateNotificationPreferences: () => ({ mutate, submittedAt: 0 }),
  useTurnOffAllEmails: () => ({ mutate: vi.fn(), isSuccess: false, submittedAt: 0 }),
  useSetGroupOverride: () => ({ mutate: vi.fn() }),
  useDeleteGroupOverride: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/lib/hooks/useMyGroups", () => ({ useMyGroups: () => ({ data: [] }) }));
vi.mock("@/lib/hooks/usePushSubscription", () => ({
  usePushSubscription: () => ({ supported: true, permission: "granted", subscribed: true, loading: false }),
}));
vi.mock("@/lib/hooks/useAppPushPhones", () => ({ useAppPushPhones: () => ({ loading: false, phones: 0 }) }));
vi.mock("@/lib/nativeBridge", () => ({ useInNativeShell: () => false }));

describe("the notification settings table", () => {
  it("has an in-app switch per category, saved on its own, and none for messages", () => {
    render(<NotifikationerPage />);
    const reactions = screen.getByRole("switch", { name: "I appen: Reaktioner" });
    expect(reactions.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(reactions);
    expect(mutate).toHaveBeenCalledWith({ inAppReactions: true });

    expect(screen.getAllByRole("switch", { name: /^I appen: / })).toHaveLength(8);
    expect(screen.queryByRole("switch", { name: "I appen: Beskeder" })).toBeNull();
  });

  it("has news about Theta by e-mail, off until ticked, with its help text as description", () => {
    render(<NotifikationerPage />);
    const news = screen.getByRole("switch", { name: "Nyheder om Theta på email" });
    expect(news.getAttribute("aria-checked")).toBe("false");
    expect(news.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(news.getAttribute("aria-describedby")!)?.textContent).toMatch(/nye versioner/);
    fireEvent.click(news);
    expect(mutate).toHaveBeenCalledWith({ emailNews: true });
  });

  it("says what each of the three columns is (OSO-1686)", () => {
    render(<NotifikationerPage />);
    const terms = screen.getAllByRole("term").map((t) => t.textContent);
    expect(terms).toEqual(["Push:", "Email:", "I appen:"]);
    const means = screen.getAllByRole("definition").map((d) => d.textContent);
    expect(means[0]).toMatch(/browser eller Theta-appen på telefonen/);
    expect(means[1]).toMatch(/indbakke/);
    expect(means[2]).toMatch(/Klokken/);
  });
});
