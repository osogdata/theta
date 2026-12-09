import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Poll } from "@theta/api-client";
import type { ReactNode } from "react";

/**
 * OSO-1577: WHAT AN UNVERIFIED PERSON MEETS ONCE VERIFICATION IS MANDATORY.
 * Every control looks as it always did; using it opens the verification sheet
 * and sends nothing. Each case is run both ways: read-only, and as it was.
 */
type Rule = VerificationRule;
// As `useMe` notes it from `/me`. Unset is "no date".
const rule = {
  set current(next: Rule | undefined) {
    setVerificationRule(next);
  },
};
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: { id: 7 } }),
  useCurrentUser: () => ({ data: { id: 7, name: "Ada", username: "ada" } }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/feed",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

const rsvp = vi.fn();
vi.mock("@/lib/hooks/useEvents", () => ({ useV1Rsvp: () => ({ mutate: rsvp, isPending: false }) }));
const votePoll = vi.fn(async (): Promise<unknown> => poll);
vi.mock("@/lib/api/posts", () => ({ votePoll: (...a: unknown[]) => votePoll(...(a as [])), removePollVote: vi.fn() }));
const setReaction = vi.fn(async () => ({ postId: 1, reactions: { counts: [], mine: null } }));
const removeReaction = vi.fn(async () => ({ postId: 1, reactions: { counts: [], mine: null } }));
vi.mock("@/lib/api/reactions", () => ({
  setReaction: (...a: unknown[]) => setReaction(...(a as [])),
  removeReaction: (...a: unknown[]) => removeReaction(...(a as [])),
  getReactors: vi.fn(),
  getEmojiFrequencies: vi.fn(async () => []),
}));

import { MessageComposer } from "@/app/beskeder/MessageComposer";
import { usePostReaction } from "@/lib/hooks/usePostReaction";
import { closeVerificationSheet, setVerificationRule, verificationSheetView, type VerificationRule } from "@/lib/verificationSheet";
import { EmojiReactionPicker } from "../EmojiReactionPicker";
import { EventRsvpButton } from "../EventRsvpButton";
import { VerifiedBadge } from "../MitidBadge";
import { PollDisplay } from "../PollDisplay";
import { PostCommentForm } from "../PostCommentForm";

const READ_ONLY: Rule = { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true };

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

const poll = {
  id: 7,
  name: "Hvornår?",
  type: "regular",
  status: "open",
  closeAt: null,
  results: "always",
  chartType: "bar",
  votersVisible: false,
  min: null,
  max: null,
  voterCount: 0,
  options: [{ digest: "a", html: "<p>Lørdag</p>", voteCount: 0, voters: [] }],
  myVotes: [],
  can: { vote: true },
} as unknown as Poll;

beforeEach(() => {
  rule.current = READ_ONLY;
  rsvp.mockClear();
  votePoll.mockClear();
  setReaction.mockClear();
});
afterEach(() => {
  act(() => closeVerificationSheet());
  localStorage.clear();
});

describe.each([
  ["read-only until verified", true],
  ["verified, or no rule", false],
])("%s", (_name, readOnly) => {
  beforeEach(() => {
    if (!readOnly) rule.current = undefined;
  });
  const sheet = () => expect(verificationSheetView()).toBe(readOnly ? "write" : null);

  it("an event's sign-up button", () => {
    render(<EventRsvpButton eventId={1} currentStatus={null} canRsvpGoing />, { wrapper });
    const button = screen.getByRole("button");
    expect(button).toBeEnabled();
    fireEvent.click(button);
    sheet();
    // The menu of answers (more buttons) opens only for somebody who may give one.
    expect(screen.getAllByRole("button").length > 1).toBe(!readOnly);
  });

  it("a poll's option", async () => {
    render(<PollDisplay poll={poll} postId={42} />, { wrapper });
    fireEvent.click(screen.getByText("Lørdag"));
    sheet();
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(votePoll).toHaveBeenCalledTimes(readOnly ? 0 : 1);
  });

  it("the reaction picker's trigger", () => {
    render(
      <EmojiReactionPicker onSelect={() => {}}>
        <button type="button">Reagér</button>
      </EmojiReactionPicker>,
      { wrapper },
    );
    fireEvent.click(screen.getByRole("button", { name: "Reagér" }));
    sheet();
    // The picker ("vis alle emojier" is its own button) is drawn only for somebody who may react.
    expect(screen.getAllByRole("button").length > 1).toBe(!readOnly);
  });

  it("a reaction itself, whichever control sent it", async () => {
    const { result } = renderHook(() => usePostReaction(1, { counts: [], mine: null }), { wrapper });
    act(() => result.current.handleReact("heart"));
    sheet();
    // No pill the server would only take back.
    expect(result.current.counts.length).toBe(readOnly ? 0 : 1);
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(setReaction).toHaveBeenCalledTimes(readOnly ? 0 : 1);
  });

  it("the message field", () => {
    render(<MessageComposer draftScope="message:gate-test" onSend={vi.fn()} />, { wrapper });
    if (!readOnly) {
      expect(document.querySelector(".theta-rich-text-input")).not.toBeNull();
      expect(screen.queryByText("Du skal være verificeret, før du kan svare.")).toBeNull();
      return;
    }
    // Reading stays; the field's place says what answering takes.
    expect(document.querySelector(".theta-rich-text-input")).toBeNull();
    expect(screen.getByText("Du skal være verificeret, før du kan svare.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Bliv verificeret" }));
    sheet();
  });
});

describe("an answer already given to an event", () => {
  it("still opens its menu for somebody read-only, since taking it back is allowed", () => {
    render(<EventRsvpButton eventId={1} currentStatus="going" canRsvpGoing />, { wrapper });
    fireEvent.click(screen.getByRole("button"));
    expect(verificationSheetView()).toBeNull();
  });
});

/**
 * The attach button stands outside the comment form. Ungated, a read-only
 * person could add a file and then not take it off: the tray is in the form.
 */
describe("a comment's attach button", () => {
  it("opens the sheet for somebody read-only, and takes no file", () => {
    const addFiles = vi.fn();
    render(
      <PostCommentForm
        mentionRef={{ current: null }}
        currentUser={{ id: 7, name: "Ada", username: "ada", avatar_template: "" }}
        commentAnonymous={false}
        setCommentAnonymous={() => {}}
        commentText=""
        setCommentText={() => {}}
        groupId={11}
        submitComment={() => {}}
        commentFiles={{ addFiles, attachments: [], hasContent: false, isUploading: false } as never}
        canAttach
        isSubmitting={false}
        canSubmitComment={false}
        anonymousAllowed={false}
      />,
      { wrapper },
    );
    fireEvent.click(screen.getByRole("button", { name: /billede|fil|vedhæft/i }));
    expect(verificationSheetView()).toBe("write");
    expect(addFiles).not.toHaveBeenCalled();
  });
});

describe("VerifiedBadge", () => {
  it("is one \"Bekræftet person\" pill, saying MitID when the person has it, also beside a Theta verification", () => {
    render(<VerifiedBadge person={{ mitIdVerifiedAt: "2026-01-01T00:00:00Z", thetaVerifiedAt: "2026-02-01T00:00:00Z" }} />);
    const pill = screen.getByRole("button", { name: "Bekræftet person" });
    expect(pill).toHaveAccessibleDescription("Theta har tjekket, at der står en rigtig person på 18 år eller mere bag profilen, og at personen kun har én bekræftet konto. Det betyder ikke, at navnet er tjekket, eller at Theta ved, hvem personen er. Bekræftet med MitID.");
    expect(screen.queryByText("Bekræftet af Theta i et videomøde.")).toBeNull();
  });

  it("is the same pill for somebody verified in a meeting, saying Theta did it", () => {
    render(<VerifiedBadge person={{ mitIdVerifiedAt: null, thetaVerifiedAt: "2026-02-01T00:00:00Z" }} />);
    const pill = screen.getByRole("button", { name: "Bekræftet person" });
    expect(pill).toHaveAccessibleDescription("Theta har tjekket, at der står en rigtig person på 18 år eller mere bag profilen, og at personen kun har én bekræftet konto. Det betyder ikke, at navnet er tjekket, eller at Theta ved, hvem personen er. Bekræftet af Theta i et videomøde.");
    fireEvent.click(pill);
    expect(pill).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Bekræftet af Theta i et videomøde.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Læs mere" })).toHaveAttribute("href", "/om/brugervejledning#verificering");
  });

  it("is nothing for somebody with neither", () => {
    const { container } = render(<VerifiedBadge person={{ mitIdVerifiedAt: null, thetaVerifiedAt: null }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

/**
 * Taking your own reaction back is yours to do, read-only or not: the server
 * allows it, and a reaction from before the rule would otherwise be stuck.
 */
describe("a reaction of your own", () => {
  it("comes off for somebody read-only, with no sheet", async () => {
    const mine = { counts: [{ emoji: "heart", count: 1, mine: true, url: null }], mine: "heart" };
    const { result } = renderHook(() => usePostReaction(1, mine as never), { wrapper });
    act(() => result.current.handleReact("heart"));
    expect(verificationSheetView()).toBeNull();
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(removeReaction).toHaveBeenCalledTimes(1);
  });
});
