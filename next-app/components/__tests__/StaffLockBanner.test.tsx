// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { StaffLockBanner } from "../StaffLockBanner";
import { finishStepUp, stepUpOpen } from "@/lib/twoStep";

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

/** OSO-2225, spec D5: why /admin is locked, and the one way to unlock it. */
describe("StaffLockBanner", () => {
  it("sends staff without two-step to set it up", () => {
    render(<StaffLockBanner lock="enrol" />);
    expect(screen.getByText("Opsæt totrinsbekræftelse for at bruge personaleværktøjerne.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Opsæt totrinsbekræftelse" })).toHaveAttribute(
      "href",
      "/indstillinger/totrinsbekraeftelse/opsaet?redirect=%2Fadmin",
    );
  });

  it("asks staff whose window ran out to confirm again in the step-up sheet", () => {
    render(<StaffLockBanner lock="verify" />);
    expect(screen.getByText("Bekræft igen for at bruge personaleværktøjerne.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Bekræft" }));
    expect(stepUpOpen()).toBe(true);
    finishStepUp(false);
  });
});
