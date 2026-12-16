import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import type { Group } from "@theta/api-client";
import { ThetaError } from "@theta/api-client";
import { PostJoinPrompt } from "../PostJoinPrompt";

/**
 * OSO-763: the call to action was a `Link` to the group page, so on the group's
 * own feed — the surface a non-member actually meets it on — pressing it did
 * nothing. These assertions fail the moment it stops being a mutation again.
 *
 * The second round is about WHO meets the card. `PostActionRow` opens it for
 * any refused react or comment, not only a membership one, so the cases below
 * pin what an active member sees on an event post as firmly as what a
 * non-member sees on a group feed.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/grupper/test-group",
}));

const joinMutate = vi.fn();
const joinReset = vi.fn();
type JoinState = {
  isPending: boolean;
  isError: boolean;
  isSuccess: boolean;
  error: unknown;
  data: { status: string } | undefined;
};
const joinState = vi.hoisted(() => ({
  current: {} as JoinState,
}));

vi.mock("@/lib/hooks/useMembers", () => ({
  useJoinGroup: () => ({ mutate: joinMutate, reset: joinReset, ...joinState.current }),
}));

// Tri-state on purpose: `undefined` is "`/me` has not answered", which is not
// the same fact as "signed out" (OSO-695).
const viewer = vi.hoisted(() => ({ current: true as boolean | undefined }));
vi.mock("@/lib/hooks/useSignedIn", () => ({
  useSignedIn: () => viewer.current,
}));

const groupData = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("@/lib/hooks/useGroupPage", () => ({
  useV1Group: () => ({ data: groupData.current, isPending: groupData.current === undefined }),
}));

function makeGroup(overrides: Partial<Group> = {}): Group {
  return {
    slug: "test-group",
    privacyLevel: "private_group",
    requiresApproval: true,
    applicationQuestions: [],
    viewerMembership: null,
    can: { join: true },
    ...overrides,
  } as unknown as Group;
}

/** An active membership, as the group document reports one. */
function asMember(overrides: Partial<Group> = {}): Group {
  return makeGroup({
    viewerMembership: { status: "active", role: "member", isFavourite: false, showWelcome: false, suspendedUntil: null, suspensionReason: null },
    can: { join: false } as Group["can"],
    ...overrides,
  });
}

/**
 * The card is opened by a refused react OR a refused comment, so the verdicts
 * it draws from are props. Default: the group feed's case, where a non-member
 * has neither.
 */
function renderPrompt(props: { canReact?: boolean; canComment?: boolean; onClose?: () => void } = {}) {
  return render(
    <PostJoinPrompt
      groupSlug="test-group"
      canReact={props.canReact ?? false}
      canComment={props.canComment ?? false}
      onClose={props.onClose ?? (() => {})}
    />,
  );
}

describe("PostJoinPrompt", () => {
  beforeEach(() => {
    joinMutate.mockReset();
    joinReset.mockReset();
    joinState.current = { isPending: false, isError: false, isSuccess: false, error: null, data: undefined };
    viewer.current = true;
    groupData.current = makeGroup();
  });

  it("tells a SUSPENDED member why, and until when (OSO-1105)", () => {
    groupData.current = asMember({
      viewerMembership: {
        status: "active",
        role: "member",
        isFavourite: false,
        showWelcome: false,
        suspendedUntil: "2030-10-22T09:26:00.000Z",
        suspensionReason: "Personangreb",
      },
    });
    renderPrompt();

    expect(screen.getByText("Du er suspenderet fra at skrive i gruppen indtil 22. oktober kl. 11.26.")).toBeTruthy();
    expect(screen.queryByText("Det handler ikke om dit medlemskab.")).toBeNull();
    // The moderator's reason is the notification's, not this card's.
    expect(screen.queryByText(/Personangreb/)).toBeNull();
  });

  // OSO-1577: `403 joinHeld`. The server kept the join until the person is verified.
  it("says a kept join is kept, not that it failed, and takes the button away", () => {
    joinState.current = {
      isPending: false,
      isError: true,
      isSuccess: false,
      error: new ThetaError({ code: "joinHeld", message: "Du bliver medlem, så snart du har verificeret din identitet.", status: 403 }),
      data: undefined,
    };
    renderPrompt();

    expect(screen.getByRole("status")).toHaveTextContent("Dit ønske om at blive medlem er gemt");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Anmod om medlemskab" })).toBeNull();
  });

  it("sends the membership request instead of navigating", () => {
    renderPrompt();

    fireEvent.click(screen.getByRole("button", { name: "Anmod om medlemskab" }));

    expect(joinMutate).toHaveBeenCalledTimes(1);
  });

  it("says the request is in once the mutation has answered", () => {
    joinState.current = { ...joinState.current, isSuccess: true, data: { status: "pending" } };
    renderPrompt();

    expect(screen.getByText("Anmodning sendt")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Anmod om medlemskab" })).toBeNull();
  });

  it("confirms membership when the group admits the viewer straight away", () => {
    joinState.current = { ...joinState.current, isSuccess: true, data: { status: "active" } };
    renderPrompt();

    expect(screen.getByText("Du er nu medlem")).toBeTruthy();
  });

  it("says join rather than request for a public group", () => {
    groupData.current = makeGroup({ privacyLevel: "public_group", requiresApproval: false });
    renderPrompt();

    expect(screen.getByRole("button", { name: "Bliv medlem" })).toBeTruthy();
  });

  it("lets an invited viewer straight in, past the questions (OSO-1353)", () => {
    groupData.current = makeGroup({
      requiresApproval: true,
      applicationQuestions: ["Hvorfor?"],
      viewerMembership: { status: "invited", role: "member", isFavourite: false, showWelcome: false, suspendedUntil: null, suspensionReason: null },
    });
    renderPrompt();

    fireEvent.click(screen.getByRole("button", { name: "Bliv medlem" }));
    expect(joinMutate).toHaveBeenCalledWith(undefined, expect.anything());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lets an inherited admin straight in, past the questions (OSO-1508)", () => {
    groupData.current = makeGroup({
      requiresApproval: true,
      applicationQuestions: ["Hvorfor?"],
      viewerMembership: { status: "active", role: "admin", isInherited: true, isFavourite: false, showWelcome: false, suspendedUntil: null, suspensionReason: null },
    });
    renderPrompt();

    fireEvent.click(screen.getByRole("button", { name: "Bliv medlem" }));
    expect(joinMutate).toHaveBeenCalledWith(undefined, expect.anything());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /**
   * On `/begivenheder/[id]` an event post refuses comments from everybody
   * (`addressableAsPost("event")`), so `PostActionRow` opens this card for an
   * ACTIVE MEMBER. It used to answer them with a join button — and once they
   * pressed it, with "Du er nu medlem".
   */
  it("does not offer membership to somebody who already holds one", () => {
    groupData.current = asMember();
    renderPrompt({ canReact: true, canComment: false });

    expect(screen.getByText("Du kan ikke kommentere dette opslag")).toBeTruthy();
    expect(screen.getByText("Det handler ikke om dit medlemskab.")).toBeTruthy();
    expect(screen.queryByText("Kun medlemmer kan skrive")).toBeNull();
    expect(screen.queryByRole("button", { name: /medlem|invitation/i })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  /**
   * ONE SENTENCE PER REFUSED AFFORDANCE. Both routes into this state refuse a
   * DIFFERENT one — an event post keeps reactions, a hidden post keeps
   * comments — and a card that names the wrong one is disproved by the next
   * click.
   */
  it.each([
    [{ canReact: true, canComment: false }, "Du kan ikke kommentere dette opslag"],
    [{ canReact: false, canComment: true }, "Du kan ikke reagere på dette opslag"],
    [{ canReact: false, canComment: false }, "Du kan ikke svare på dette opslag"],
  ])("names the affordance the post actually refuses (%o)", (verdicts, sentence) => {
    groupData.current = asMember();
    renderPrompt(verdicts);

    expect(screen.getByText(sentence)).toBeTruthy();
  });

  /**
   * NOTHING IS PROMISED BEFORE THE JOIN. `canComment` is false for a
   * non-member on a group post and on an event post alike, and an event post
   * refuses comments from members too — so the offer that used to say
   * "kommentere og reagere" sent the new member straight back to
   * "Du kan ikke kommentere dette opslag".
   */
  it("promises no affordance it cannot know it will unlock", () => {
    renderPrompt();

    expect(screen.getByText("Du er ikke medlem af gruppen endnu.")).toBeTruthy();
    expect(screen.queryByText(/kommentere/)).toBeNull();
  });

  /** Once the invalidated post comes back, the verdicts it carries can be named. */
  it("names what the new membership actually earned", () => {
    joinState.current = { ...joinState.current, isSuccess: true, data: { status: "active" } };
    renderPrompt({ canReact: true, canComment: false });

    expect(screen.getByText("Du kan nu reagere på opslag i gruppen.")).toBeTruthy();
    expect(screen.queryByText(/kommentere/)).toBeNull();
  });

  /**
   * `useCurrentUser().data` is null for three different facts. On a surface
   * where the group document is a real read, a member whose `/me` had not
   * landed took the login arm and was invited to sign in again.
   */
  it("does not tell an unanswered viewer to log in", () => {
    viewer.current = undefined;
    groupData.current = undefined;
    renderPrompt();

    expect(screen.queryByRole("link", { name: "Log ind" })).toBeNull();
    expect(screen.getByRole("link", { name: "Gå til gruppen" })).toBeTruthy();
  });

  /**
   * The mirror of it: an unanswered `/me` is not a ban either. With the group
   * document in hand and `can.join` false, "session unknown" used to read as
   * banned — no button, no login, and a sentence that is false for the
   * signed-out visitor it actually was.
   */
  it("does not call an unanswered viewer banned", () => {
    viewer.current = undefined;
    groupData.current = makeGroup({ can: { join: false } as Group["can"] });
    renderPrompt();

    expect(screen.queryByText("Du kan ikke blive medlem af den her gruppe.")).toBeNull();
    expect(screen.getByRole("link", { name: "Gå til gruppen" })).toBeTruthy();
  });

  /**
   * `can.join` false for a signed-in non-member is banned or expelled, and no
   * control is drawn — so "bliv medlem" would be advice with nothing to press.
   */
  it("does not tell a banned viewer to join", () => {
    groupData.current = makeGroup({ can: { join: false } as Group["can"] });
    renderPrompt();

    expect(screen.getByText("Du kan ikke blive medlem af den her gruppe.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /medlem/i })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  /**
   * FINDING 2. The questions are answered here rather than behind a link to
   * the page the reader is already on.
   */
  it("asks the group's questions in place and sends the answers", () => {
    groupData.current = makeGroup({ applicationQuestions: ["Hvorfor vil du med?"] });
    renderPrompt();

    fireEvent.click(screen.getByRole("button", { name: "Anmod om medlemskab" }));
    expect(joinMutate).not.toHaveBeenCalled();

    expect(screen.getByText("Hvorfor vil du med?")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Jeg bor i kvarteret" } });
    fireEvent.click(screen.getByRole("button", { name: "Send ansøgning" }));

    expect(joinMutate.mock.calls[0][0]).toEqual({ "Hvorfor vil du med?": "Jeg bor i kvarteret" });
  });

  /**
   * FINDING 3. `answersFor` only runs when the server wants approval, so a
   * public group with approval off and stale questions joins directly.
   */
  it("joins a public group directly even when stale questions are stored", () => {
    groupData.current = makeGroup({
      privacyLevel: "public_group",
      requiresApproval: false,
      applicationQuestions: ["Hvorfor vil du med?"],
    });
    renderPrompt();

    fireEvent.click(screen.getByRole("button", { name: "Bliv medlem" }));

    expect(joinMutate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Send ansøgning" })).toBeNull();
  });

  /** FINDING 4. Off the group page the document is a real read. */
  it("still offers a way out while the group document is on its way", () => {
    groupData.current = undefined;
    renderPrompt();

    expect(screen.getByRole("link", { name: "Gå til gruppen" }).getAttribute("href")).toBe(
      "/grupper/test-group",
    );
  });

  it("offers login, carrying the reader back, when there is no session", () => {
    viewer.current = false;
    groupData.current = makeGroup({ can: { join: false } as Group["can"] });
    renderPrompt();

    expect(screen.getByRole("link", { name: "Log ind" }).getAttribute("href")).toBe(
      "/login/log-ind?redirect=%2Fgrupper%2Ftest-group",
    );
  });

  it("shows the server's refusal rather than failing silently", () => {
    joinState.current = { ...joinState.current, isError: true, error: new Error("nope") };
    renderPrompt();

    expect(screen.getByRole("alert").textContent).toBe("Anmodningen kunne ikke sendes. Prøv igen.");
  });

  // The re-reads a join needs are `useJoinGroup`'s own, so that dismissing
  // this card mid-request cannot drop them — see `useJoinGroup.test.tsx`.

  /**
   * The modal covers the card with a `fixed inset-0` backdrop, so a refusal
   * rendered in the card behind it is a submit that did nothing — the bug
   * class this issue is about.
   */
  it("shows a refused application inside the form, not behind it", () => {
    groupData.current = makeGroup({ applicationQuestions: ["Hvorfor vil du med?"] });
    joinState.current = { ...joinState.current, isError: true, error: new Error("nope") };
    renderPrompt();

    fireEvent.click(screen.getByRole("button", { name: "Anmod om medlemskab" }));

    const modal = screen.getByRole("button", { name: "Send ansøgning" }).closest("div.fixed");
    expect(modal).not.toBeNull();
    expect(within(modal as HTMLElement).getByRole("alert").textContent).toBe(
      "Anmodningen kunne ikke sendes. Prøv igen.",
    );
    // And only once: not a second copy stranded behind the backdrop.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  /** A refusal from the last attempt must not greet an empty form. */
  it("clears the last refusal when the application form is opened or closed", () => {
    groupData.current = makeGroup({ applicationQuestions: ["Hvorfor vil du med?"] });
    joinState.current = { ...joinState.current, isError: true, error: new Error("nope") };
    renderPrompt();

    fireEvent.click(screen.getByRole("button", { name: "Anmod om medlemskab" }));
    expect(joinReset).toHaveBeenCalledTimes(1);

    // The form's ✕, not the prompt's own "Luk" behind it.
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Luk" }));
    expect(joinReset).toHaveBeenCalledTimes(2);
  });

  it("keeps the dismiss button working", () => {
    const onClose = vi.fn();
    renderPrompt({ onClose });

    fireEvent.click(screen.getByRole("button", { name: "Luk" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("PostJoinPrompt in English", () => {
  beforeEach(() => {
    joinState.current = { isPending: false, isError: false, isSuccess: false, error: null, data: undefined };
    viewer.current = true;
  });

  it("asks to join, and says what joining gave, in English", async () => {
    const { LocaleProvider } = await import("@/lib/i18n/client");
    groupData.current = makeGroup();
    const { unmount } = render(
      <LocaleProvider locale="en" enabled>
        <PostJoinPrompt groupSlug="test-group" canReact={false} canComment={false} onClose={() => {}} />
      </LocaleProvider>,
    );
    expect(screen.getByText("Only members can post")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Request to join" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    unmount();

    joinState.current = { ...joinState.current, isSuccess: true, data: { status: "active" } };
    render(
      <LocaleProvider locale="en" enabled>
        <PostJoinPrompt groupSlug="test-group" canReact canComment onClose={() => {}} />
      </LocaleProvider>,
    );
    expect(screen.getByText("You can now comment on and react to posts in the group.")).toBeTruthy();
  });
});
