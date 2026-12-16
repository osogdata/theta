import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ThetaError } from "@theta/api-client";

/**
 * OSO-785: the anonymous sign-up form. What it sends — the join only where
 * there is a group to join — and that the last screen is "Tjek din mail",
 * with a resend and a way back to fix the address.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

type Options = { onSuccess?: () => void; onError?: (err: unknown) => void };
const mutate = vi.fn<(body: unknown, options: Options) => void>();
vi.mock("@/lib/hooks/useEvents", () => ({
  useEventSignup: () => ({ mutate, isPending: false }),
}));

import { EventSignupForm } from "../EventSignupForm";

function fill() {
  fireEvent.change(screen.getByRole("textbox", { name: "Fornavn(e)" }), { target: { value: " Ada " } });
  fireEvent.change(screen.getByRole("textbox", { name: "Efternavn(e)" }), { target: { value: "Lund" } });
  fireEvent.change(screen.getByRole("textbox", { name: "E-mail" }), { target: { value: "ada@example.dk" } });
  fireEvent.click(screen.getByLabelText("Jeg er fyldt 18 år"));
}

beforeEach(() => {
  mutate.mockReset().mockImplementation((_body, options) => options.onSuccess?.());
});

describe("EventSignupForm", () => {
  it("sends the names, the address and the join, and then says to check the mail", () => {
    render(<EventSignupForm eventId={8} signupGroup={{ name: "Beta", joinsAsRequest: true }} />);
    // OSO-1390: how the information is handled, said where the account is made.
    const policy = screen.getByRole("link", { name: "privatlivspolitik" });
    expect(policy.getAttribute("href")).toBe("/privatlivspolitik");
    expect(policy.parentElement!.textContent).toBe(
      "Når du opretter en konto, accepterer du vores vilkår for brug, og vi behandler dine oplysninger som beskrevet i vores privatlivspolitik.",
    );
    expect(screen.getByRole("link", { name: "vilkår for brug" })).toHaveAttribute("href", "/vilkaar-for-brug");
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Tilmeld" }));

    expect(mutate.mock.calls[0]![0]).toEqual({
      firstName: "Ada",
      lastName: "Lund",
      email: "ada@example.dk",
      joinGroup: true,
      confirmedAdult: true,
    });
    expect(screen.getByRole("heading", { name: "Tjek din mail" })).toBeDefined();
    expect(screen.getByText(/Vi har sendt en e-mail til ada@example.dk/)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Send igen" }));
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Sendt igen.")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Ret adressen" }));
    expect(screen.getByRole("textbox", { name: "E-mail" })).toHaveProperty("value", "ada@example.dk");
  });

  it("on an invite-only event, says it may become a request, and asks for no note", () => {
    render(<EventSignupForm eventId={8} signupGroup={null} inviteOnly />);
    expect(screen.getByText(/bliver din tilmelding en anmodning/)).toBeDefined();
    expect(screen.queryByRole("textbox", { name: "Besked til arrangørerne (valgfri)" })).toBeNull();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Tilmeld" }));
    expect(mutate.mock.calls[0]![0]).not.toHaveProperty("note");
  });

  it("has no note on an ordinary event, and sends none", () => {
    render(<EventSignupForm eventId={8} signupGroup={null} />);
    expect(screen.queryByRole("textbox", { name: "Besked til arrangørerne (valgfri)" })).toBeNull();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Tilmeld" }));
    expect(mutate.mock.calls[0]![0]).not.toHaveProperty("note");
  });

  it("sends no join when the box is unticked, or when there is no group", () => {
    const { unmount } = render(<EventSignupForm eventId={8} signupGroup={{ name: "Beta", joinsAsRequest: false }} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Bliv også medlem af Beta" }));
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Tilmeld" }));
    expect(mutate.mock.calls[0]![0]).toMatchObject({ joinGroup: false });
    unmount();

    render(<EventSignupForm eventId={8} signupGroup={null} />);
    expect(screen.queryByRole("checkbox", { name: /Bliv også medlem/ })).toBeNull();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Tilmeld" }));
    expect(mutate.mock.calls[1]![0]).toMatchObject({ joinGroup: false });
  });

  it("says the event is full when it filled up before the submit", () => {
    mutate.mockImplementation((_body, options) =>
      options.onError?.(new ThetaError({ code: "eventAtCapacity", message: "Fuld", status: 409 })),
    );
    render(<EventSignupForm eventId={8} signupGroup={null} />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Tilmeld" }));
    expect(screen.getByRole("alert").textContent).toBe("Begivenheden er fuld");
    expect(screen.queryByRole("heading", { name: "Tjek din mail" })).toBeNull();
  });

  it("says to try later, not in a moment, when the hour's sign-ups from here are used up", () => {
    mutate.mockImplementation((_body, options) =>
      options.onError?.(new ThetaError({ code: "rateLimited", message: "For mange", status: 429 })),
    );
    render(<EventSignupForm eventId={8} signupGroup={null} />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Tilmeld" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Prøv igen senere/);
  });

  it("tells the page when sign-up closed under the form", () => {
    const onClosed = vi.fn();
    mutate.mockImplementation((_body, options) =>
      options.onError?.(new ThetaError({ code: "notFound", message: "Findes ikke", status: 404 })),
    );
    render(<EventSignupForm eventId={8} signupGroup={null} onClosed={onClosed} />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Tilmeld" }));
    expect(onClosed).toHaveBeenCalledOnce();
  });
});
