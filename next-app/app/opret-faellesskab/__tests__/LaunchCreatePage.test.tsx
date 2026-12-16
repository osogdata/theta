import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaError } from "@theta/api-client";

/**
 * OSO-1500, reworked by OSO-1554: the launch page. Signed out it asks who you
 * are, then for the code the mail brought, and lands on the share view;
 * signed in it creates at once and goes there.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/opret-faellesskab",
}));
let signedIn: boolean | undefined = false;
vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => signedIn }));
let mePending = false;
vi.mock("@/lib/hooks/useConversations", () => ({ useMe: () => ({ isPending: mePending }), meKey: ["v1", "me"] }));
// OSO-1577: the rule about mandatory verification (`GET /meta`), and what is kept for this person.
let enforced = false;
vi.mock("@/lib/hooks/usePlatformMeta", () => ({
  usePlatformMeta: () => ({ data: { verification: { requiredFrom: enforced ? "2027-01-15" : null, enforced } } }),
}));
let keptGroups: { groupName: string }[] = [];
/** `GET /groups?member=me`, read only to find a community that being verified already created. */
let myGroups: { slug: string; name: string }[] | undefined;
vi.mock("@/lib/hooks/useMyGroups", () => ({
  MY_GROUPS_KEY: ["v1", "my-groups"],
  useMyGroups: ({ enabled }: { enabled: boolean }) => ({ data: enabled ? myGroups : undefined }),
}));
let verified = false;
/** Whether `GET /me/verification` was asked for at all: not with no date set. */
let askedForKept = false;
const completeHeld = vi.fn<(vars: undefined, handlers: { onSuccess?: (d: unknown) => void }) => void>();
vi.mock("@/lib/hooks/useVerification", () => ({
  useMyVerification: (on: boolean) => {
    askedForKept ||= on;
    return { data: on ? { heldGroupCreations: keptGroups } : undefined };
  },
  useVerificationGate: () => ({ verification: verified ? { isVerified: true } : undefined }),
  useCompleteHeld: () => ({ mutate: completeHeld }),
}));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({
    data: signedIn ? { id: 3, username: "ada", name: "Ada Lund", avatar_template: "/a/{size}.png" } : null,
  }),
}));
const logout = vi.fn();
let logoutLandsOn: string | null | undefined;
vi.mock("@/lib/hooks/useLogout", () => ({
  useLogout: (landOn: string | null) => {
    logoutLandsOn = landOn;
    return logout;
  },
}));
type Call = { body: Record<string, unknown>; idempotencyKey: string };
type Handlers = { onSuccess?: (d: unknown) => void; onError?: (e: unknown) => void };
const mutate = vi.fn<(vars: Call, handlers: Handlers) => void>();
vi.mock("@/lib/hooks/useGroupCreationRequest", () => ({
  useGroupCreationRequest: () => ({ mutate, isPending: false }),
}));
const redeemGroupCreationCode = vi.fn();
vi.mock("@/lib/api/session", () => ({
  redeemGroupCreationCode: (...a: unknown[]) => redeemGroupCreationCode(...a),
}));

import { LaunchCreatePage } from "../LaunchCreatePage";
import { closeVerificationSheet, verificationSheetView } from "@/lib/verificationSheet";

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LaunchCreatePage />
    </QueryClientProvider>,
  );
}

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => fireEvent.click(screen.getByRole("button", { name: "Opret gruppe" }));
const SHARE = "/grupper/448812345678901/inviter";

function fillAnonymous() {
  type("Fornavn", "Mette");
  type("Efternavn", "Hansen");
  type("Din e-mail", "Mette@Example.dk");
  type("Gruppens navn", "Spejderne i Brønshøj");
  fireEvent.click(screen.getByLabelText("Jeg er fyldt 18 år"));
}

/** Filled, sent, and answered: the page now asks for the code. */
function toCodeStep() {
  renderPage();
  fillAnonymous();
  submit();
  act(() => mutate.mock.calls[0]![1].onSuccess?.(null));
}

const replace = vi.fn();
const realLocation = window.location;
beforeEach(() => {
  signedIn = false;
  mePending = false;
  enforced = false;
  keptGroups = [];
  verified = false;
  askedForKept = false;
  myGroups = undefined;
  completeHeld.mockReset();
  mutate.mockReset();
  push.mockReset();
  logout.mockReset();
  redeemGroupCreationCode.mockReset();
  replace.mockReset();
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, replace } });
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

describe("/opret-faellesskab, signed out", () => {
  it("asks who you are and about the group only, with Skjult first and Offentlig last", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Opret jeres fællesskab" })).toBeDefined();
    expect(screen.getByLabelText("Fornavn")).toBeDefined();
    expect(screen.getByLabelText("Efternavn")).toBeDefined();
    expect(screen.getByLabelText("Din e-mail")).toBeDefined();
    expect(screen.getByLabelText("Gruppens navn")).toBeDefined();
    expect(screen.getByLabelText("Om gruppen")).toBeDefined();
    expect(screen.getByRole("radiogroup", { name: "Gruppens synlighed" })).toBeDefined();
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.textContent)).toEqual(["Skjult", "Privat", "Offentlig"]);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    // Each level says what it means.
    expect(document.getElementById(radios[0]!.getAttribute("aria-describedby")!)?.textContent).toMatch(/^Kan ikke søges frem/);
    expect(document.getElementById(radios[2]!.getAttribute("aria-describedby")!)?.textContent).toMatch(/^Alle kan finde gruppen/);
    // Nobody is invited from here any more.
    expect(screen.queryByText(/administrator/)).toBeNull();
    expect(screen.queryByText(/Invitationsbesked/)).toBeNull();
    expect(screen.queryByText(/E-mails på dem/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Log ind" })).toBeNull();
    expect(screen.getByText("Vi sender dig en kode, som du skriver her på siden. Så er gruppen klar.")).toBeDefined();
    // OSO-1390: how the information is handled, said where the account is made.
    const policy = screen.getByRole("link", { name: "privatlivspolitik" });
    expect(policy.getAttribute("href")).toBe("/privatlivspolitik");
  });

  it("points at the first thing missing, and sends nothing", () => {
    renderPage();
    type("Gruppens navn", "Spejderne");
    submit();
    expect(mutate).not.toHaveBeenCalled();
    const nameField = screen.getByLabelText("Fornavn");
    expect(document.activeElement).toBe(nameField);
    expect(nameField.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Skriv dit fornavn.")).toBeDefined();
    expect(screen.getByText("Skriv dit efternavn.")).toBeDefined();
    expect(screen.getByText("Skriv din e-mail.")).toBeDefined();

    type("Fornavn", "Mette");
    type("Efternavn", "Hansen");
    type("Din e-mail", "mette@example");
    submit();
    expect(document.activeElement).toBe(screen.getByLabelText("Din e-mail"));
    expect(screen.getByText("Tjek e-mailen. Den ser ikke rigtig ud.")).toBeDefined();
  });

  it("sends the form, then asks for the code; Send koden igen sends the same, and Ret goes back to the filled form", () => {
    renderPage();
    fillAnonymous();
    fireEvent.click(screen.getByRole("radio", { name: /Offentlig/ }));
    submit();
    expect(mutate).toHaveBeenCalledTimes(1);
    const [{ body, idempotencyKey }, handlers] = mutate.mock.calls[0]!;
    expect(body).toEqual({
      firstName: "Mette",
      lastName: "Hansen",
      email: "mette@example.dk",
      confirmedAdult: true,
      groupName: "Spejderne i Brønshøj",
      groupDescription: null,
      privacyLevel: "public_group",
    });
    expect(idempotencyKey).toBeTruthy();
    act(() => handlers.onSuccess?.(null));

    expect(screen.getByRole("heading", { name: "Tjek din mail" })).toBeDefined();
    expect(screen.getByText("mette@example.dk")).toBeDefined();
    const code = screen.getByLabelText("Kode");
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    expect(code.getAttribute("inputmode")).toBe("numeric");

    fireEvent.click(screen.getByRole("button", { name: "Send koden igen" }));
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(mutate.mock.calls[1]![0].body).toEqual(body);
    act(() => mutate.mock.calls[1]![1].onSuccess?.(null));
    expect(screen.getByText("Vi har sendt en ny kode. Brug den nyeste.")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Ret e-mail eller oplysninger" }));
    expect((screen.getByLabelText("Din e-mail") as HTMLInputElement).value).toBe("Mette@Example.dk");
    expect((screen.getByLabelText("Gruppens navn") as HTMLInputElement).value).toBe("Spejderne i Brønshøj");
  });

  it("asks for the code before sending it", () => {
    toCodeStep();
    fireEvent.click(screen.getByRole("button", { name: "Opret gruppen" }));
    expect(redeemGroupCreationCode).not.toHaveBeenCalled();
    expect(screen.getByText("Skriv koden fra mailen.")).toBeDefined();
  });

  it("redeems the code for the address it went to and lands on the share view, with a full load", async () => {
    redeemGroupCreationCode.mockResolvedValue({ user: { id: 1, locale: "da" }, redirect: SHARE });
    toCodeStep();
    type("Kode", "123 456");
    fireEvent.click(screen.getByRole("button", { name: "Opret gruppen" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(SHARE));
    expect(redeemGroupCreationCode).toHaveBeenCalledWith("mette@example.dk", "123 456");
  });

  it("says a wrong code at the field, and keeps the way to a new one", async () => {
    redeemGroupCreationCode.mockRejectedValue(new ThetaError({ code: "invalidCredentials", status: 401, message: "x" }));
    toCodeStep();
    type("Kode", "000000");
    fireEvent.click(screen.getByRole("button", { name: "Opret gruppen" }));
    expect(await screen.findByText("Koden passer ikke, eller den er udløbet. Tjek koden, eller få en ny.")).toBeDefined();
    expect(screen.getByLabelText("Kode").getAttribute("aria-invalid")).toBe("true");
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send koden igen" })).toBeDefined();
  });

  it("says what the server refused, and a rate limit as one", () => {
    renderPage();
    fillAnonymous();
    submit();
    act(() => mutate.mock.calls[0]![1].onError?.(
      new ThetaError({
        code: "validationFailed",
        status: 422,
        message: "Ugyldige felter.",
        fields: [{ path: "email", code: "validationFailed", message: "Ugyldig e-mailadresse: mette@" }],
      }),
    ));
    expect(screen.getByRole("alert").textContent).toBe("Ugyldig e-mailadresse: mette@");

    submit();
    act(() => mutate.mock.calls[1]![1].onError?.(new ThetaError({ code: "rateLimited", status: 429, message: "x" })));
    expect(screen.getByRole("alert").textContent).toBe("Der er sendt for mange herfra lige nu. Prøv igen senere.");
  });

  it("keeps the idempotency key across a submit that got no answer, and mints a new one after an answer", () => {
    renderPage();
    fillAnonymous();
    submit();
    const first = mutate.mock.calls[0]![0].idempotencyKey;
    act(() => mutate.mock.calls[0]![1].onError?.(new TypeError("Failed to fetch")));
    submit();
    expect(mutate.mock.calls[1]![0].idempotencyKey).toBe(first);
    act(() => mutate.mock.calls[1]![1].onError?.(new ThetaError({ code: "rateLimited", status: 429, message: "x" })));
    submit();
    const fresh = mutate.mock.calls[2]![0].idempotencyKey;
    expect(fresh).not.toBe(first);
    // An edited form is another submit, under its own key.
    act(() => mutate.mock.calls[2]![1].onError?.(new TypeError("Failed to fetch")));
    type("Gruppens navn", "Spejderne i Husum");
    submit();
    expect(mutate.mock.calls[3]![0].idempotencyKey).not.toBe(fresh);
  });

  it("shows the form but will not send it while it is still finding out whether you are signed in", () => {
    signedIn = undefined;
    mePending = true;
    renderPage();
    expect(screen.getByLabelText("Fornavn")).toBeDefined();
    expect((screen.getByRole("button", { name: "Opret gruppe" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("/opret-faellesskab, signed in", () => {
  beforeEach(() => {
    signedIn = true;
  });

  it("asks nothing about you: says who creates, and signs out to here", () => {
    renderPage();
    expect(screen.queryByLabelText("Fornavn")).toBeNull();
    expect(screen.queryByLabelText("Din e-mail")).toBeNull();
    expect(screen.queryByText(/Har du allerede en bruger/)).toBeNull();
    // No account is made: nothing to say about one.
    expect(screen.queryByRole("link", { name: "privatlivspolitik" })).toBeNull();
    expect(screen.getByText("Opretter som")).toBeDefined();
    expect(screen.getByText("Ada Lund")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "(Log ud)" }));
    expect(logout).toHaveBeenCalled();
    expect(logoutLandsOn).toBeNull();
  });

  it("creates at once and goes to the share view", () => {
    renderPage();
    type("Gruppens navn", "Familien");
    fireEvent.click(screen.getByRole("radio", { name: /Privat/ }));
    submit();
    const [{ body }, handlers] = mutate.mock.calls[0]!;
    expect(body).toEqual({ groupName: "Familien", groupDescription: null, privacyLevel: "private_group" });
    act(() => handlers.onSuccess?.({ group: { id: 448812345678901, slug: "448812345678901", name: "Familien" } }));
    expect(push).toHaveBeenCalledWith(SHARE);
    // On its way: a second press must not make a second group.
    expect((screen.getByRole("button", { name: "Opretter…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("Tjek din mail")).toBeNull();
  });
});

/**
 * OSO-1577: verification is mandatory and the creator is not verified. The
 * server keeps the community (`403 groupCreationHeld`) and creates it the
 * moment they are; the page's last step is MitID, or the meeting without it.
 */
describe("/opret-faellesskab, once verification is mandatory", () => {
  const held = () => new ThetaError({ code: "groupCreationHeld", message: "Fællesskabet bliver oprettet …", status: 403 });

  it("says before the form is sent that MitID comes first, and not when there is no rule", () => {
    const first = renderPage();
    expect(screen.queryByText(/skal du bekræfte, at du er dig, med MitID/)).toBeNull();
    first.unmount();
    enforced = true;
    renderPage();
    expect(screen.getByText("Før fællesskabet bliver oprettet, skal du bekræfte, at du er dig, med MitID.")).toBeDefined();
  });

  it("signed in: a kept community is a MitID step with its name, not a failure", () => {
    signedIn = true;
    renderPage();
    type("Gruppens navn", "Familien");
    submit();
    act(() => mutate.mock.calls[0]![1].onError?.(held()));

    expect(screen.getByRole("heading", { level: 1, name: "Ét skridt mangler: bekræft, at du er dig" })).toBeDefined();
    expect(screen.getByText(/Vi har gemt Familien\./)).toBeDefined();
    expect(screen.getByRole("link", { name: "MitID Verificér med navn" }).getAttribute("href")).toBe("/verificer?return=%2Ffeed&navn=ja");
    fireEvent.click(screen.getByRole("radio", { name: "Bekræftet uden navn" }));
    expect(screen.getByRole("link", { name: "MitID Bekræft uden navn" }).getAttribute("href")).toBe("/verificer?return=%2Ffeed&navn=nej");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(push).not.toHaveBeenCalled();
    // The way for somebody without MitID: the meeting, and what happens to the community.
    expect(screen.getByText(/Dit fællesskab bliver oprettet, så snart Theta har verificeret dig\./)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Har du ikke MitID?" }));
    expect(verificationSheetView()).toBe("write");
    closeVerificationSheet();
  });

  it("signed out: the code signs them in, and the kept community is the same step", async () => {
    redeemGroupCreationCode.mockRejectedValue(held());
    toCodeStep();
    type("Kode", "123456");
    fireEvent.click(screen.getByRole("button", { name: "Opret gruppen" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Ét skridt mangler: bekræft, at du er dig" })).toBeDefined();
    expect(screen.getByText(/Vi har gemt Spejderne i Brønshøj\./)).toBeDefined();
    expect(replace).not.toHaveBeenCalled();
  });

  it("shows the step again to somebody who comes back with a community still kept", () => {
    signedIn = true;
    enforced = true;
    keptGroups = [{ groupName: "Familien" }];
    renderPage();
    expect(screen.getByText(/Vi har gemt Familien\./)).toBeDefined();
    expect(screen.queryByLabelText("Gruppens navn")).toBeNull();
  });

  // A verified person has nothing left to verify: the MitID step would be a dead end.
  it("creates a community still kept for somebody ALREADY verified, and goes on to it, with no MitID step", () => {
    signedIn = true;
    enforced = true;
    verified = true;
    keptGroups = [{ groupName: "Familien" }];
    renderPage();
    expect(screen.queryByText(/Vi har gemt Familien\./)).toBeNull();
    expect(screen.queryByRole("link", { name: /Verificér (med|uden) navn/ })).toBeNull();
    expect(completeHeld).toHaveBeenCalledTimes(1);
    act(() => completeHeld.mock.calls[0]![1].onSuccess?.({ joins: [], createdGroups: [{ id: 9, slug: "448812345678901", name: "Familien" }] }));
    expect(push).toHaveBeenCalledWith(SHARE);
  });

  it("asks for nothing more than it always did while verification has no date", () => {
    signedIn = true;
    renderPage();
    expect(askedForKept).toBe(false);
  });

  /**
   * VERIFIED WHILE WAITING ON THE STEP, somewhere else: Theta granted it, or
   * MitID in another tab. Being verified already created the community, so the
   * list of what is kept is empty; the filled-in form must not come back, or
   * Opret makes a second one.
   */
  describe("verified while on the step", () => {
    function waitingOnTheStep() {
      signedIn = true;
      enforced = true;
      const page = renderPage();
      type("Gruppens navn", "Familien");
      submit();
      act(() => mutate.mock.calls[0]![1].onError?.(held()));
      expect(screen.getByText(/Vi har gemt Familien\./)).toBeDefined();
      // The next `/me` says verified.
      verified = true;
      page.rerender(
        <QueryClientProvider client={new QueryClient()}>
          <LaunchCreatePage />
        </QueryClientProvider>,
      );
      return page;
    }
    const answer = (createdGroups: unknown[]) =>
      act(() => completeHeld.mock.calls[0]![1].onSuccess?.({ joins: [], createdGroups }));

    it("never shows the form again, and goes on to the community the server names", () => {
      waitingOnTheStep();
      expect(screen.queryByLabelText("Gruppens navn")).toBeNull();
      expect(screen.queryByRole("button", { name: "Opret gruppe" })).toBeNull();
      expect(screen.queryByRole("link", { name: /Verificér (med|uden) navn/ })).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("Du er verificeret. Familien bliver oprettet…");
      expect(completeHeld).toHaveBeenCalledTimes(1);
      answer([{ id: 9, slug: "448812345678901", name: "Familien" }]);
      expect(push).toHaveBeenCalledWith(SHARE);
    });

    it("finds a community that being verified already created among the person's groups", () => {
      myGroups = [
        { slug: "1", name: "Haven" },
        { slug: "448812345678901", name: "Familien" },
      ];
      waitingOnTheStep();
      answer([]);
      expect(push).toHaveBeenCalledWith(SHARE);
      expect(screen.queryByLabelText("Gruppens navn")).toBeNull();
    });

    it("says it is created, with the way to their groups, when it cannot be told which one it is", () => {
      myGroups = [{ slug: "1", name: "Haven" }];
      waitingOnTheStep();
      answer([]);
      expect(push).not.toHaveBeenCalled();
      expect(screen.getByRole("status").textContent).toContain("Du er verificeret, og Familien er oprettet.");
      expect(screen.getByRole("link", { name: "Se dine grupper" }).getAttribute("href")).toBe("/grupper/mine");
      expect(screen.queryByLabelText("Gruppens navn")).toBeNull();
    });
  });
});
