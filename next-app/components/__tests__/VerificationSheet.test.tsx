import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * OSO-1577: the sheet an unverified person meets once verification is
 * mandatory, the gate that opens it, and the request for a meeting.
 */
vi.mock("next/navigation", () => ({ usePathname: () => "/grupper/haven" }));
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

type Rule = VerificationRule;
// As `useMe` notes it from `/me`. Unset is "no date".
const rule = {
  set current(next: Rule | undefined) {
    setVerificationRule(next);
  },
};

const GET = vi.fn();
const POST = vi.fn();
vi.mock("@/lib/api/theta", () => ({
  thetaApi: { http: { GET: (...a: unknown[]) => GET(...a), POST: (...a: unknown[]) => POST(...a) } },
  dataOf: (r: { data: unknown }) => r.data,
}));

import {
  HeldJoinNotice,
  HeldJoinStatus,
  VerificationGate,
  VerificationSheetHost,
  VerificationWall,
  formatDay,
  formatRuleDate,
} from "../VerificationSheet";
import { useIsJoinKept, useVerificationGate } from "@/lib/hooks/useVerification";
import {
  closeVerificationSheet,
  openVerificationSheet,
  setVerificationRule,
  setKeptJoins,
  verificationSheetView,
  type VerificationRule,
} from "@/lib/verificationSheet";

const READ_ONLY: Rule = { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true };
const ANNOUNCED: Rule = { ...READ_ONLY, enforced: false };
const VERIFIED: Rule = { ...READ_ONLY, isVerified: true, method: "theta" };

const status = (request: unknown = null) => ({
  data: { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true, request, heldJoins: [], heldGroupCreations: [] },
});

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

afterEach(() => {
  act(() => closeVerificationSheet());
  rule.current = undefined;
  GET.mockReset();
  POST.mockReset();
});

describe("useVerificationGate", () => {
  function Probe() {
    const { readOnly, intercept } = useVerificationGate();
    return <button onClick={() => intercept()}>{readOnly ? "read-only" : "free"}</button>;
  }

  it.each([
    ["no date", undefined],
    ["a date still ahead", ANNOUNCED],
    ["a verified account", VERIFIED],
  ])("is not read-only with %s, and intercepts nothing", (_name, value) => {
    rule.current = value as Rule | undefined;
    wrap(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "free" }));
    expect(verificationSheetView()).toBeNull();
  });

  it("is read-only once the date has passed and the account is unverified, and opens the sheet", () => {
    rule.current = READ_ONLY;
    wrap(<Probe />);
    fireEvent.click(screen.getByRole("button", { name: "read-only" }));
    expect(verificationSheetView()).toBe("write");
  });
});

describe("VerificationGate", () => {
  it("lets a verified person use what it wraps", () => {
    rule.current = VERIFIED;
    const onClick = vi.fn();
    wrap(<VerificationGate><button onClick={onClick}>Skriv</button></VerificationGate>);
    fireEvent.click(screen.getByRole("button", { name: "Skriv" }));
    expect(onClick).toHaveBeenCalled();
    expect(verificationSheetView()).toBeNull();
  });

  /**
   * NOTHING AT ALL FOR ANYBODY WHO IS NOT READ-ONLY: a wrapper element, even
   * one with `display: contents`, takes its children out of the parent's
   * `space-y-*`, and the write box lost its gap to the sort menu for everybody.
   */
  it.each([
    ["no date set", undefined],
    ["a date still ahead", ANNOUNCED],
    ["a verified account", VERIFIED],
  ])("adds no element with %s: the children are the parent's own", (_name, value) => {
    rule.current = value as Rule | undefined;
    const { container } = render(
      <div data-testid="parent">
        <VerificationGate><button>Skriv</button></VerificationGate>
        <p>Sortering</p>
      </div>,
    );
    const parent = container.firstElementChild!;
    expect([...parent.children].map((c) => c.tagName)).toEqual(["BUTTON", "P"]);
  });

  // A composer sends on Enter or Cmd+Enter, and a restored draft needs no typing to be sent.
  it("stops Enter in a field and a form's submit, the paths a keyboard and a restored draft take", () => {
    rule.current = READ_ONLY;
    const onKeyDown = vi.fn();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    wrap(
      <VerificationGate>
        <form onSubmit={onSubmit}>
          <textarea aria-label="Kommentar" defaultValue="et gemt udkast" onKeyDown={onKeyDown} />
        </form>
      </VerificationGate>,
    );
    const field = screen.getByLabelText("Kommentar");
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(verificationSheetView()).toBe("write");
    act(() => closeVerificationSheet());

    fireEvent.submit(field.closest("form")!);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(verificationSheetView()).toBe("write");
    act(() => closeVerificationSheet());

    // Any other key is the field's own: Tab and the arrows still move.
    fireEvent.keyDown(field, { key: "Tab" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(verificationSheetView()).toBeNull();
  });

  it("looks the same to an unverified person, and opens the sheet instead of acting", () => {
    rule.current = READ_ONLY;
    const onClick = vi.fn();
    wrap(<VerificationGate><button onClick={onClick}>Skriv</button></VerificationGate>);
    const button = screen.getByRole("button", { name: "Skriv" });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    expect(verificationSheetView()).toBe("write");
  });

  it("stops typing and pasting too, but not focus passing through", () => {
    rule.current = READ_ONLY;
    const onPaste = vi.fn();
    wrap(<VerificationGate><textarea aria-label="Kommentar" onPaste={onPaste} /></VerificationGate>);
    const field = screen.getByLabelText("Kommentar");
    fireEvent.focus(field);
    expect(verificationSheetView()).toBeNull();
    fireEvent.paste(field);
    expect(onPaste).not.toHaveBeenCalled();
    expect(verificationSheetView()).toBe("write");
  });
});

describe("VerificationSheetHost", () => {
  it("draws nothing until it is opened", () => {
    wrap(<VerificationSheetHost />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("says why, offers MitID back to this page, and names itself", async () => {
    GET.mockResolvedValue(status());
    wrap(<VerificationSheetHost />);
    act(() => openVerificationSheet());
    const dialog = await screen.findByRole("dialog", { name: "Bekræft, at du er dig" });
    expect(dialog).toHaveTextContent("Dit navn fra MitID bruger vi kun, hvis du selv vælger det.");
    expect(screen.getByRole("link", { name: "MitID Verificér med navn" })).toHaveAttribute(
      "href",
      `/verificer?return=${encodeURIComponent("/grupper/haven")}&navn=ja`,
    );
    // Each choice is described by what it does; the one button follows the choice.
    const without = screen.getByRole("radio", { name: "Bekræftet uden navn" });
    expect(without).toHaveAccessibleDescription(/Vi bruger ikke dit navn fra MitID/);
    fireEvent.click(without);
    expect(screen.getByRole("link", { name: "MitID Bekræft uden navn" })).toHaveAttribute(
      "href",
      `/verificer?return=${encodeURIComponent("/grupper/haven")}&navn=nej`,
    );
  });

  it("says a kept join is kept", async () => {
    GET.mockResolvedValue(status());
    wrap(<VerificationSheetHost />);
    act(() => openVerificationSheet("held"));
    expect(await screen.findByRole("dialog", { name: "Dit ønske om at blive medlem er gemt" })).toBeInTheDocument();
  });

  it("says why, and that MitID is the way on, when an organisation's vouch does not reach here", async () => {
    GET.mockResolvedValue(status());
    wrap(<VerificationSheetHost />);
    act(() => openVerificationSheet("scope"));
    expect(await screen.findByRole("dialog", { name: "Her skal du bruge MitID" })).toBeInTheDocument();
    expect(screen.getByText(/i de grupper, den driver\. Her skal du verificere dig med MitID\./)).toBeInTheDocument();
  });

  it("closes on Luk", async () => {
    GET.mockResolvedValue(status());
    wrap(<VerificationSheetHost />);
    act(() => openVerificationSheet());
    fireEvent.click(await screen.findByRole("button", { name: "Luk" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("takes the request for a meeting only with a reason and the CPR consent", async () => {
    GET.mockResolvedValue(status());
    POST.mockResolvedValue({ data: { id: 5, reason: "Jeg har ikke MitID", createdAt: "2027-01-16T10:00:00Z" } });
    wrap(<VerificationSheetHost />);
    act(() => openVerificationSheet());
    fireEvent.click(await screen.findByRole("button", { name: "Har du ikke MitID?" }));

    const send = screen.getByRole("button", { name: "Send anmodning" });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Hvorfor kan du ikke bruge MitID?"), { target: { value: " Jeg har ikke MitID " } });
    expect(send).toBeDisabled();
    // One sentence: what Theta sees, and that only a one-way code of it is kept.
    const consent = screen.getByLabelText(/Jeg giver samtykke til, at Theta ser mit CPR-nummer i mødet og kun gemmer en envejskode/);
    fireEvent.click(consent);
    fireEvent.click(send);

    await waitFor(() =>
      expect(POST).toHaveBeenCalledWith("/me/verification-request", { body: { reason: "Jeg har ikke MitID", consent: true } }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Anmodning sendt");
  });

  it("shows a request already sent instead of the form", async () => {
    GET.mockResolvedValue(status({ id: 5, reason: "x", createdAt: "2027-01-16T10:00:00Z" }));
    wrap(<VerificationSheetHost />);
    act(() => openVerificationSheet());
    fireEvent.click(await screen.findByRole("button", { name: "Har du ikke MitID?" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Sendt den 16. januar 2027");
    expect(screen.queryByRole("button", { name: "Send anmodning" })).not.toBeInTheDocument();
  });

  it("says so when the request could not be sent, and goes back", async () => {
    GET.mockResolvedValue(status());
    POST.mockRejectedValue(new Error("offline"));
    wrap(<VerificationSheetHost />);
    act(() => openVerificationSheet());
    fireEvent.click(await screen.findByRole("button", { name: "Har du ikke MitID?" }));
    fireEvent.change(screen.getByLabelText("Hvorfor kan du ikke bruge MitID?"), { target: { value: "Ingen" } });
    fireEvent.click(screen.getByLabelText(/Jeg giver samtykke/));
    fireEvent.click(screen.getByRole("button", { name: "Send anmodning" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Anmodningen blev ikke sendt. Prøv igen.");
    fireEvent.click(screen.getByRole("button", { name: "Tilbage til MitID" }));
    expect(screen.getByRole("dialog", { name: "Bekræft, at du er dig" })).toBeInTheDocument();
    // The step changed under the reader: focus is on its heading, not on a button that is gone.
    await waitFor(() => expect(screen.getByRole("heading", { name: "Bekræft, at du er dig" })).toHaveFocus());
  });
});

describe("a join the server kept", () => {
  /**
   * The button that was pressed is gone. The line takes focus as it is drawn,
   * and only then is the sheet opened, so the sheet has something to give
   * focus back to when it closes.
   */
  it("takes focus where the join button was, then opens the sheet on its kept side", () => {
    wrap(<HeldJoinStatus />);
    const line = screen.getByRole("status");
    expect(line).toHaveTextContent("Dit ønske om at blive medlem er gemt");
    expect(line).toHaveFocus();
    expect(verificationSheetView()).toBe("held");
  });

  /**
   * A join kept on an earlier visit draws the same line when the page loads
   * (a reload used to show "Bliv medlem" again). Nobody pressed anything, so
   * it must not take focus or open the sheet.
   */
  it("draws quietly for a join kept before this visit", () => {
    act(() => closeVerificationSheet());
    wrap(<HeldJoinStatus fresh={false} />);
    const line = screen.getByRole("status");
    expect(line).toHaveTextContent("Dit ønske om at blive medlem er gemt");
    expect(line).not.toHaveFocus();
    expect(verificationSheetView()).toBeNull();
  });

  it("knows a group whose join the server is keeping, by id or by slug", () => {
    function Probe({ group }: { group: string | number }) {
      return <span>{useIsJoinKept(group) ? "kept" : "not kept"}</span>;
    }
    act(() => setKeptJoins(["42", "naboerne"]));
    const { rerender } = wrap(<Probe group={42} />);
    expect(screen.getByText("kept")).toBeInTheDocument();
    rerender(<Probe group="andre" />);
    expect(screen.getByText("not kept")).toBeInTheDocument();
    act(() => setKeptJoins([]));
  });

  it("says what it means on an invitation's page, with the way back to the sheet", () => {
    wrap(<HeldJoinNotice />);
    expect(screen.getByText(/bliver du medlem, eller din anmodning bliver sendt/)).toBeInTheDocument();
    act(() => closeVerificationSheet());
    fireEvent.click(screen.getByRole("button", { name: "Bliv verificeret" }));
    expect(verificationSheetView()).toBe("held");
  });
});

describe("VerificationWall", () => {
  it("says the page cannot be used yet, leads to the sheet, and draws the caller's way back", () => {
    wrap(<VerificationWall><a href="#tilbage">Tilbage</a></VerificationWall>);
    expect(screen.getByRole("heading", { name: "Du kan læse med, men ikke deltage endnu" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tilbage" })).toHaveAttribute("href", "#tilbage");
    fireEvent.click(screen.getByRole("button", { name: "Bliv verificeret" }));
    expect(verificationSheetView()).toBe("write");
  });
});

describe("formatDay", () => {
  it("is the day in Denmark, not in UTC", () => {
    // 23:30 UTC on the 15th is 00:30 on the 16th in Copenhagen.
    expect(formatDay("2027-01-15T23:30:00Z", "da")).toBe("16. januar 2027");
  });
});

describe("formatRuleDate", () => {
  it("writes the rule's calendar date, whatever the reader's zone", () => {
    expect(formatRuleDate("2027-01-15", "da")).toBe("15. januar 2027");
    expect(formatRuleDate("2027-01-01", "en")).toMatch(/1.*January.*2027|January 1, 2027/);
  });
});
