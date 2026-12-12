// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Group } from "@theta/api-client";
import { TwoStepNudgeCard } from "../TwoStepNudgeCard";

/** OSO-2225 (D12): one quiet card for an admin of a big group without two-step, once it is open to members. */
let twoStep: { enabled: boolean; live: boolean } | undefined;
const useTwoStep = vi.fn<(options: { enabled: boolean }) => { data: typeof twoStep }>(() => ({ data: twoStep }));
vi.mock("next/navigation", () => ({ usePathname: () => "/grupper/haven/admin/indstillinger" }));
vi.mock("@/lib/hooks/useTwoStep", () => ({ useTwoStep: (o: { enabled: boolean }) => useTwoStep(o) }));

const group = (memberCount: number, administer = true) => ({ memberCount, can: { administer } }) as unknown as Group;
const card = () => screen.queryByRole("heading", { name: "Beskyt dit fællesskab med totrinsbekræftelse" });

beforeEach(() => {
  localStorage.clear();
  useTwoStep.mockClear();
  twoStep = { enabled: false, live: true };
});

describe("TwoStepNudgeCard", () => {
  it("shows for an admin of a group of more than 50 without two-step, once it is live", () => {
    render(<TwoStepNudgeCard group={group(51)} />);
    expect(card()).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Slå det til" })).toHaveAttribute(
      "href",
      "/indstillinger/totrinsbekraeftelse/opsaet?redirect=%2Fgrupper%2Fhaven%2Fadmin%2Findstillinger",
    );
  });

  it("does not for 50 members or fewer, nor for a member who is not an admin, and does not ask", () => {
    render(<TwoStepNudgeCard group={group(50)} />);
    render(<TwoStepNudgeCard group={group(500, false)} />);
    expect(card()).toBeNull();
    expect(useTwoStep).toHaveBeenCalledWith({ enabled: false });
    expect(useTwoStep).not.toHaveBeenCalledWith({ enabled: true });
  });

  it("does not before it is live for members, nor for an admin who has it on", () => {
    twoStep = { enabled: false, live: false };
    const { unmount } = render(<TwoStepNudgeCard group={group(51)} />);
    expect(card()).toBeNull();
    unmount();
    twoStep = { enabled: true, live: true };
    render(<TwoStepNudgeCard group={group(51)} />);
    expect(card()).toBeNull();
  });

  it("goes for good in this browser with its X", () => {
    const { unmount } = render(<TwoStepNudgeCard group={group(51)} />);
    fireEvent.click(screen.getByRole("button", { name: "Skjul forslaget om totrinsbekræftelse" }));
    expect(card()).toBeNull();
    unmount();
    render(<TwoStepNudgeCard group={group(51)} />);
    expect(card()).toBeNull();
  });
});
