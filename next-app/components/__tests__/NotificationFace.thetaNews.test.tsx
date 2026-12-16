import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import type { Notification } from "@/lib/hooks/useNotifications";
import { NotificationFace } from "../NotificationFace";

/**
 * A "Nyheder fra Theta" notification (`theta_news`, OSO-2326) is from Theta,
 * as a `theta_message` is: the server sends `app` and no actor, and the row
 * shows Theta's logo rather than a face or the blog's hidden group.
 */
describe("NotificationFace for theta_news", () => {
  it("shows Theta's logo, not a face or a group", () => {
    const n = {
      notificationType: "theta_news",
      app: { name: "Theta", logoUrl: "/icon-192.png" },
      actor: null,
      otherActors: [],
      group: { id: 901, name: "Nyheder fra Theta" },
      groupCoverImageUrl: null,
    } as unknown as Notification;
    const { container } = render(<NotificationFace n={n} />);
    expect(container.querySelector("img")).toHaveAttribute("src", "/icon-192.png");
    expect(container.textContent).not.toContain("N");
  });
});
