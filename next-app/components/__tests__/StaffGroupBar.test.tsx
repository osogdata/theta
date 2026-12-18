import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Group } from "@theta/api-client";
import { StaffGroupBar } from "../StaffGroupBar";

/**
 * Thetas team on a group's page (backend drizzle/0222). Drawn from
 * `group.staff`, which only staff are sent, and only with Moderatortilstand
 * switched on in this browser: nothing for anybody else,
 * the read-only peek on a group they cannot read, its end time and the
 * group's admins while they can, and "Slet gruppen" always.
 */

const openMutate = vi.fn();
const deleteMutate = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/hooks/useStaffGroup", () => ({
  useStaffOpenGroup: () => ({ mutateAsync: openMutate, isPending: false }),
  useStaffDeleteGroup: () => ({ mutateAsync: deleteMutate, isPending: false }),
}));
vi.mock("@/lib/hooks/useMembers", () => ({
  useV1Members: () => ({
    isSuccess: true,
    data: { pages: [{ items: [{ user: { id: 42, name: "Anna Admin" } }] }] },
  }),
  flatMembers: (data: { pages: { items: unknown[] }[] } | undefined) => data?.pages.flatMap((p) => p.items) ?? [],
}));

function group(overrides: { staff: Group["staff"]; readContent: boolean }): Group {
  return {
    id: 7,
    slug: "7",
    name: "Lukket Klub",
    staff: overrides.staff,
    can: { readContent: overrides.readContent },
  } as unknown as Group;
}

function draw(g: Group) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffGroupBar group={g} />
    </QueryClientProvider>,
  );
}

describe("StaffGroupBar", () => {
  beforeEach(() => window.localStorage.setItem("theta.moderatorMode", "1"));
  afterEach(() => window.localStorage.removeItem("theta.moderatorMode"));

  it("draws nothing for somebody who is not staff", () => {
    const { container } = draw(group({ staff: null, readContent: false }));
    expect(container.textContent).toBe("");
  });

  it("draws nothing for staff until Moderatortilstand is on", () => {
    window.localStorage.removeItem("theta.moderatorMode");
    const { container } = draw(group({ staff: { canPeek: true, peekingUntil: null, canDelete: true }, readContent: false }));
    expect(container.textContent).toBe("");
  });

  it("offers the read-only peek on a group staff cannot read, and the delete", () => {
    draw(group({ staff: { canPeek: true, peekingUntil: null, canDelete: true }, readContent: false }));
    expect(screen.getByRole("button", { name: "Åbn gruppen som Theta-moderator" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Slet gruppen" })).toBeTruthy();
    expect(screen.queryByText("Anna Admin")).toBeNull();
  });

  it("while peeking: says until when, names the admins, and offers no second peek", () => {
    const until = new Date(Date.now() + 60 * 60_000).toISOString();
    draw(group({ staff: { canPeek: true, peekingUntil: until, canDelete: true }, readContent: true }));
    expect(screen.getByText(/Kun læsning til kl\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Anna Admin" }).getAttribute("href")).toBe("/profil/42");
    expect(screen.queryByRole("button", { name: "Åbn gruppen som Theta-moderator" })).toBeNull();
  });

  it("asks for a reason before the peek, and sends it", () => {
    openMutate.mockResolvedValue({ peekingUntil: new Date().toISOString() });
    draw(group({ staff: { canPeek: true, peekingUntil: null, canDelete: true }, readContent: false }));
    fireEvent.click(screen.getByRole("button", { name: "Åbn gruppen som Theta-moderator" }));
    const confirm = screen.getByRole("button", { name: "Åbn gruppen" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Hvorfor åbner du gruppen?"), { target: { value: " Anmeldelse 12 " } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    expect(openMutate).toHaveBeenCalledWith("Anmeldelse 12");
  });

  it("asks for a reason before the delete, and sends it", () => {
    deleteMutate.mockResolvedValue(undefined);
    draw(group({ staff: { canPeek: false, peekingUntil: null, canDelete: true }, readContent: true }));
    fireEvent.click(screen.getByRole("button", { name: "Slet gruppen" }));
    expect(screen.getByText("Slet Lukket Klub?")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Årsag"), { target: { value: "Ulovligt indhold" } });
    fireEvent.click(screen.getByRole("button", { name: "Slet gruppen for altid" }));
    expect(deleteMutate).toHaveBeenCalledWith("Ulovligt indhold");
  });
});
