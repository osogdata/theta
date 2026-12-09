import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThetaError } from "@theta/api-client";

/**
 * OSO-785: where a new account's event sign-up mail lands. Nothing is
 * confirmed until a press (a mail scanner opens every link); then a full load
 * onto the event — or, when open sign-up was switched off meanwhile, a notice
 * here, signed in.
 */

vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
vi.mock("@/lib/hooks/useEvents", () => ({
  useV1Event: (id: number) => ({
    data: id === 8 ? { id: 8, title: "Fællesspisning", startsAt: "2026-11-11T17:00:00.000Z" } : undefined,
  }),
}));
const redeemEventSignup = vi.fn();
vi.mock("@/lib/api/session", () => ({
  redeemEventSignup: (...a: unknown[]) => redeemEventSignup(...a),
}));

import EventSignupConfirmPage from "../page";
import { EventSignupConfirm } from "../EventSignupConfirm";

const TOKEN = "k1.abc";
const replace = vi.fn();
const realLocation = window.location;
beforeEach(() => {
  redeemEventSignup.mockReset();
  replace.mockReset();
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, replace } });
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

describe("/tilmelding/[token]", () => {
  it("reads the event id from the link, and nothing else", async () => {
    const el = await EventSignupConfirmPage({
      params: Promise.resolve({ token: TOKEN }),
      searchParams: Promise.resolve({ begivenhed: "8" }),
    });
    expect(el.props).toEqual({ token: TOKEN, eventId: 8, answered: null });
    const bad = await EventSignupConfirmPage({
      params: Promise.resolve({ token: TOKEN }),
      searchParams: Promise.resolve({ begivenhed: "8x" }),
    });
    expect(bad.props).toEqual({ token: TOKEN, eventId: null, answered: null });
  });

  it("says the answer the two-step screen brought back, without confirming again (OSO-2225)", async () => {
    const el = await EventSignupConfirmPage({
      params: Promise.resolve({ token: TOKEN }),
      searchParams: Promise.resolve({ begivenhed: "8", svar: "lukket", til: "https://evil.example/x" }),
    });
    expect(el.props.answered).toEqual({ kind: "closed", to: "/feed" });
    render(<EventSignupConfirm token={TOKEN} eventId={8} answered={{ kind: "requested", to: "/begivenheder/8" }} />);
    expect(screen.getByText("Din anmodning er sendt")).toBeDefined();
    expect(screen.getByRole("link", { name: "Gå til begivenheden" }).getAttribute("href")).toBe("/begivenheder/8");
    expect(screen.queryByRole("button", { name: "Bekræft tilmelding" })).toBeNull();
    expect(redeemEventSignup).not.toHaveBeenCalled();
  });

  it("names the event and confirms NOTHING on load — only on the press, then lands where the server says", async () => {
    redeemEventSignup.mockResolvedValue({ user: { id: 1 }, outcome: "going", redirect: "/begivenheder/8?tilmelding=going&velkommen=1" });
    render(<EventSignupConfirm token={TOKEN} eventId={8} />);
    expect(screen.getByText("Fællesspisning")).toBeDefined();
    expect(redeemEventSignup).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Bekræft tilmelding" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/begivenheder/8?tilmelding=going&velkommen=1"));
    expect(redeemEventSignup).toHaveBeenCalledWith(TOKEN);
  });

  it("says so here when sign-up was closed meanwhile, and leaves the person signed in", async () => {
    redeemEventSignup.mockResolvedValue({ user: { id: 1 }, outcome: "closed", redirect: "/feed" });
    render(<EventSignupConfirm token={TOKEN} eventId={8} />);
    fireEvent.click(screen.getByRole("button", { name: "Bekræft tilmelding" }));
    expect(await screen.findByText(/Der er lukket for tilmelding/)).toBeDefined();
    expect(screen.getByRole("link", { name: "Gå til forsiden" }).getAttribute("href")).toBe("/feed");
    expect(replace).not.toHaveBeenCalled();
  });

  it("says the request was sent when the address was not on an invite-only event's list", async () => {
    redeemEventSignup.mockResolvedValue({
      user: { id: 1 },
      outcome: "failed",
      requestPending: true,
      redirect: "/begivenheder/8",
    });
    render(<EventSignupConfirm token={TOKEN} eventId={8} />);
    fireEvent.click(screen.getByRole("button", { name: "Bekræft tilmelding" }));
    expect(await screen.findByText("Din anmodning er sendt")).toBeDefined();
    expect(screen.getByRole("status").textContent).toMatch(/inviteret på en anden adresse/);
    expect(screen.getByRole("link", { name: "Gå til begivenheden" }).getAttribute("href")).toBe("/begivenheder/8");
    expect(replace).not.toHaveBeenCalled();
  });

  it("lands on the event without a closed notice when the sign-up failed unexpectedly", async () => {
    redeemEventSignup.mockResolvedValue({ user: { id: 1 }, outcome: "failed", redirect: "/begivenheder/8" });
    render(<EventSignupConfirm token={TOKEN} eventId={8} />);
    fireEvent.click(screen.getByRole("button", { name: "Bekræft tilmelding" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/begivenheder/8"));
    expect(screen.queryByText(/Der er lukket for tilmelding/)).toBeNull();
  });

  it("points a spent or expired link back to the event to sign up again", async () => {
    redeemEventSignup.mockRejectedValue(new ThetaError({ code: "gone", message: "Væk", status: 410 }));
    render(<EventSignupConfirm token={TOKEN} eventId={8} />);
    fireEvent.click(screen.getByRole("button", { name: "Bekræft tilmelding" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/udløbet eller allerede brugt/);
    expect(screen.getByRole("link", { name: "Gå til begivenheden" }).getAttribute("href")).toBe("/begivenheder/8");
  });

  it("does not point at an event page it cannot link when the link named no event", async () => {
    redeemEventSignup.mockRejectedValue(new ThetaError({ code: "gone", message: "Væk", status: 410 }));
    render(<EventSignupConfirm token={TOKEN} eventId={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Bekræft tilmelding" }));
    expect((await screen.findByRole("alert")).textContent).not.toMatch(/begivenhedens side/);
    expect(screen.getByRole("link", { name: "Log ind" }).getAttribute("href")).toBe("/login");
  });
});
