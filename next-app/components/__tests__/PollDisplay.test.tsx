import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Poll, UserProfile } from "@theta/api-client";
import { PollDisplay } from "../PollDisplay";
import { HOVER_CARD_OPEN_DELAY } from "../ProfileHoverCard";

// The hover card's "Send besked" button reaches for the router. Mocked the
// same way test/ProfileHoverCard.test.tsx does; the poll knows nothing about it.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}));

/** The profile the hover card reads. Only the fields the panel renders. */
function profileFor(id: number): UserProfile {
  return {
    id: id as UserProfile["id"],
    name: "Ada",
    firstName: "Ada",
    lastName: null,
    avatar: { small: "/s.png", medium: "/m.png", large: "/l.png" },
    coverUrl: null,
    bioText: "Cykler og kaffe",
    baseLocation: null,
    createdAt: "2024-03-01T00:00:00.000Z",
    mitIdVerifiedAt: null,
    thetaVerifiedAt: null,
    verifiedName: null,
    postCount: 1,
    commentCount: 2,
    groups: [],
    hasMoreGroups: false,
    groupCount: 0,
    membershipInGroup: null,
    affiliation: null,
    can: { edit: false, message: false, block: true, unblock: false },
    isBot: false,
  } as UserProfile;
}

/**
 * Two groups of cases are gone from this file.
 *
 * 1. `mergePollResponse` — eight cases about reading a
 *    `Record<string, unknown>` back out of `PUT /polls/vote` field by field and
 *    falling back to the previous value when a key was missing (the serializer
 *    omitted `public` on secret polls, so an absent key had to not read as
 *    "turned secret"). The vote response is the complete `Poll` now, so there is
 *    no merge. What they protected — counts and ballot right after voting — is
 *    asserted below through the component.
 *
 * 2. The voter avatars on a public poll — six cases, retired when
 *    `preloaded_voters` had no v1 equivalent and re-earned by OSO-447.
 *    `PollOption.voters` is the bounded facepile the wire carries now, and the
 *    cases at the bottom stand in their place: the stack per *option* rather
 *    than per poll, the "+N" remainder against a truthful `voteCount`, and the
 *    two shapes that must draw nothing — an anonymous poll, and a ballot not
 *    yet answered.
 */

const server = setupServer();
const meta = { requestId: "req_test" };

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function makePoll(overrides: Partial<Poll> = {}): Poll {
  return {
    id: 7,
    name: "Test poll",
    type: "regular",
    status: "open",
    closeAt: null,
    results: "always",
    chartType: "bar",
    votersVisible: false,
    min: null,
    max: null,
    voterCount: 4,
    options: [
      { digest: "opt-yes", html: "<p>Yes</p>", voteCount: 3, voters: [] },
      { digest: "opt-no", html: "<p>No</p>", voteCount: 1, voters: [] },
    ],
    myVotes: [],
    can: { vote: true },
    ...overrides,
  } as Poll;
}

function renderPoll(poll: Poll) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PollDisplay poll={poll} postId={42} />
    </QueryClientProvider>
  );
}

describe("PollDisplay", () => {
  it("shows clickable options when the viewer has not voted", () => {
    renderPoll(makePoll());

    expect(screen.getByText("Yes")).toBeDefined();
    expect(screen.getByText("No")).toBeDefined();
    // The round marker is the same for every type, so the group's label says it is one answer.
    expect(screen.getByRole("group", { name: "Vælg én" })).toBeDefined();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getAllByRole("button", { name: /Yes|No/ }).map((r) => r.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
    expect(screen.queryByText("75%")).toBeNull();
  });

  it("shows results with percentages after voting", () => {
    renderPoll(makePoll({ myVotes: ["opt-yes"] }));
    expect(screen.getByText("75%")).toBeDefined();
    expect(screen.getByText("25%")).toBeDefined();
  });

  it("shows Fjern stemme when the viewer has voted and the poll is open", () => {
    renderPoll(makePoll({ myVotes: ["opt-yes"] }));
    expect(screen.getByText("Fjern stemme")).toBeDefined();
  });

  it("does not show Fjern stemme when the poll is closed", () => {
    renderPoll(makePoll({ myVotes: ["opt-yes"], status: "closed" }));
    expect(screen.queryByText("Fjern stemme")).toBeNull();
    expect(screen.getByText("Afstemningen er lukket")).toBeDefined();
  });

  /**
   * `can.vote` is the route's own predicate. A viewer who may not vote — not a
   * member, poll already closed to them — sees the poll and cannot act on it,
   * and the component does not restate the rule.
   */
  it("offers no ballot actions when can.vote is false", () => {
    renderPoll(makePoll({ myVotes: ["opt-yes"], can: { vote: false } }));
    expect(screen.queryByText("Fjern stemme")).toBeNull();
  });

  it("shows the vote count, pluralised in Danish", () => {
    renderPoll(makePoll({ voterCount: 4 }));
    expect(screen.getByText("4 stemmer")).toBeDefined();
  });

  it("shows singular stemme for one voter", () => {
    renderPoll(makePoll({ voterCount: 1, myVotes: ["opt-yes"] }));
    expect(screen.getByText("1 stemme")).toBeDefined();
  });

  it("shows the poll name as the title", () => {
    renderPoll(makePoll({ name: "Hvad synes du?" }));
    expect(screen.getByText("Hvad synes du?")).toBeDefined();
  });
});

describe("PollDisplay — multiple choice", () => {
  function multiPoll(overrides: Partial<Poll> = {}) {
    return makePoll({ type: "multiple", ...overrides });
  }

  it("does not vote on the first click, so several options can be picked", async () => {
    let voteBody: Record<string, unknown> | null = null;
    server.use(
      http.put("/api/v1/posts/:id/polls/:pollId/vote", async ({ request }) => {
        voteBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          data: makePoll({ type: "multiple", myVotes: ["opt-yes", "opt-no"] }),
          meta,
        });
      })
    );

    renderPoll(multiPoll());

    fireEvent.click(screen.getByText("Yes"));
    expect(voteBody).toBeNull();
    expect(screen.queryByText("75%")).toBeNull();

    fireEvent.click(screen.getByText("No"));
    fireEvent.click(screen.getByText("Stem"));

    await waitFor(() => expect(voteBody).not.toBeNull());
    // Option DIGESTS, addressed under the poll's own id.
    expect(voteBody!.optionDigests).toEqual(["opt-yes", "opt-no"]);
  });

  it("shows a Stem button that is disabled until something is selected", () => {
    renderPoll(multiPoll());
    expect((screen.getByText("Stem") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByText("Yes"));
    expect((screen.getByText("Stem") as HTMLButtonElement).disabled).toBe(false);
  });

  it("tells a screen reader that several may be chosen, and which are", () => {
    renderPoll(multiPoll());
    expect(screen.getByRole("group", { name: "Vælg flere" })).toBeDefined();
    fireEvent.click(screen.getByText("Yes"));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Yes" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "No" })).toHaveAttribute("aria-pressed", "false");
  });

  it("deselects an option when it is clicked twice", () => {
    renderPoll(multiPoll());
    fireEvent.click(screen.getByText("Yes"));
    fireEvent.click(screen.getByText("Yes"));
    expect((screen.getByText("Stem") as HTMLButtonElement).disabled).toBe(true);
  });

  it("refuses to select more options than max allows", () => {
    renderPoll(multiPoll({ max: 1 }));
    fireEvent.click(screen.getByText("Yes"));
    fireEvent.click(screen.getByText("No"));
    fireEvent.click(screen.getByText("Yes"));
    expect((screen.getByText("Stem") as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps min= as the threshold for submitting", () => {
    renderPoll(multiPoll({ min: 2 }));
    fireEvent.click(screen.getByText("Yes"));
    expect((screen.getByText("Stem") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("No"));
    expect((screen.getByText("Stem") as HTMLButtonElement).disabled).toBe(false);
  });

  it("labels itself as multi-select", () => {
    renderPoll(multiPoll());
    expect(screen.getByText("Vælg flere")).toBeDefined();
  });

  it("reopens the pre-filled ballot via Skift svar", () => {
    renderPoll(multiPoll({ myVotes: ["opt-yes"] }));
    expect(screen.getByText("75%")).toBeDefined();
    expect(screen.queryByText("Stem")).toBeNull();

    fireEvent.click(screen.getByText("Skift svar"));

    expect(screen.getByText("Stem")).toBeDefined();
    expect(screen.queryByText("75%")).toBeNull();
    expect((screen.getByText("Stem") as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not offer Skift svar on a single-choice poll", () => {
    renderPoll(makePoll({ myVotes: ["opt-yes"] }));
    expect(screen.queryByText("Skift svar")).toBeNull();
  });

  it("votes immediately on click for a single-choice poll, and takes the response as the truth", async () => {
    let called = false;
    server.use(
      http.put("/api/v1/posts/:id/polls/:pollId/vote", () => {
        called = true;
        return HttpResponse.json({
          data: makePoll({
            myVotes: ["opt-yes"],
            voterCount: 5,
            options: [
              { digest: "opt-yes", html: "<p>Yes</p>", voteCount: 4, voters: [] },
              { digest: "opt-no", html: "<p>No</p>", voteCount: 1, voters: [] },
            ],
          }),
          meta,
        });
      })
    );

    renderPoll(makePoll());
    fireEvent.click(screen.getByText("Yes"));

    await waitFor(() => expect(called).toBe(true));
    expect(screen.queryByText("Stem")).toBeNull();
    // 4 of 5, straight off the response — nothing incremented anything here.
    await waitFor(() => expect(screen.getByText("5 stemmer")).toBeDefined());
    expect(screen.getByText("80%")).toBeDefined();
  });

  it("removes a vote and renders the poll the server answered with", async () => {
    server.use(
      http.delete("/api/v1/posts/:id/polls/:pollId/vote", () =>
        HttpResponse.json({
          data: makePoll({
            myVotes: [],
            voterCount: 3,
            options: [
              { digest: "opt-yes", html: "<p>Yes</p>", voteCount: 2, voters: [] },
              { digest: "opt-no", html: "<p>No</p>", voteCount: 1, voters: [] },
            ],
          }),
          meta,
        })
      )
    );

    renderPoll(makePoll({ myVotes: ["opt-yes"] }));
    fireEvent.click(screen.getByText("Fjern stemme"));

    await waitFor(() => expect(screen.getByText("3 stemmer")).toBeDefined());
    // Back on the ballot: no percentages, options clickable again.
    expect(screen.queryByText("67%")).toBeNull();
  });
});

describe("PollDisplay — public polls", () => {
  it("says voters are visible when the poll is public", () => {
    renderPoll(makePoll({ votersVisible: true }));
    expect(screen.getByText("Alle kan se, hvem der har stemt")).toBeDefined();
  });

  it("says nothing about visibility on a secret poll", () => {
    renderPoll(makePoll({ votersVisible: false }));
    expect(screen.queryByText("Alle kan se, hvem der har stemt")).toBeNull();
  });
});

/**
 * WHO VOTED FOR WHAT — OSO-447
 *
 * The line "Alle kan se, hvem der har stemt" was, for a while, the only trace
 * of a feature that had gone: the v1 poll shipped `votersVisible` and
 * `voterCount` and no voters at all. `PollOption.voters` is the bounded facepile
 * (D9) and `voteCount` is the true total, so "+N" is arithmetic on the two.
 */
describe("the voter stack", () => {
  const voter = (id: number, name: string) => ({
    id,
    name,
    avatar: { small: "", medium: "", large: "" },
  });

  const publicPoll = (voters: ReturnType<typeof voter>[], voteCount = voters.length) =>
    makePoll({
      votersVisible: true,
      myVotes: ["opt-yes"],
      voterCount: voteCount + 1,
      options: [
        { digest: "opt-yes", html: "<p>Yes</p>", voteCount, voters },
        { digest: "opt-no", html: "<p>No</p>", voteCount: 1, voters: [voter(9, "Bo")] },
      ],
    } as Partial<Poll>);

  it("names the people who voted for each option, with a link to each profile", () => {
    renderPoll(publicPoll([voter(3, "Ada"), voter(4, "Cecilie")]));

    expect(screen.getByRole("link", { name: "Ada" })).toHaveAttribute("href", "/profil/3");
    expect(screen.getByRole("link", { name: "Cecilie" })).toHaveAttribute("href", "/profil/4");
    // …and the other option's voter, so the stack is per OPTION and not per poll.
    expect(screen.getByRole("link", { name: "Bo" })).toHaveAttribute("href", "/profil/9");
  });

  it("counts the ones it did not draw", () => {
    // The server sends at most ten; `voteCount` is the truth.
    renderPoll(publicPoll([voter(3, "Ada")], 4));
    expect(screen.getByText("+3")).toBeDefined();
  });

  /**
   * The wire's ten do not FIT. An option bar has ~230px at a 320px viewport
   * and the faces neither shrink nor — since the bar dropped `overflow-hidden`
   * so a name tooltip can escape it — get clipped, so all ten would push
   * horizontal overflow onto the whole post card.
   */
  it("draws at most six faces per option and counts the rest", () => {
    const ten = Array.from({ length: 10 }, (_, i) => voter(100 + i, `V${i}`));
    renderPoll(publicPoll(ten));

    expect(screen.getByRole("link", { name: "V5" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "V6" })).toBeNull();
    // Six here plus the other option's single voter.
    expect(screen.getAllByRole("link")).toHaveLength(7);
    expect(screen.getByText("+4")).toBeDefined();
  });

  it("draws nothing on an anonymous poll — the server sent no voters", () => {
    renderPoll(makePoll({ votersVisible: false, myVotes: ["opt-yes"] }));
    expect(screen.queryByRole("link", { name: "Ada" })).toBeNull();
  });

  it("waits for the results: no faces while the ballot is still open", () => {
    // Before you have voted there is nothing to attribute, and showing who
    // voted for what would steer the vote it is asking for. Same poll, same
    // voters — only `myVotes` differs, which is what decides `showResults`.
    renderPoll({ ...publicPoll([voter(3, "Ada")]), myVotes: [] } as Poll);
    expect(screen.queryByRole("link", { name: "Ada" })).toBeNull();

    cleanup();
    renderPoll(publicPoll([voter(3, "Ada")]));
    expect(screen.getByRole("link", { name: "Ada" })).toBeDefined();
  });

  /**
   * A `votersVisible` POLL WITH NO `voters` KEY AT ALL. `voters` is required
   * on the wire, so this is not a shape the current backend can send — it is
   * the shape a next-app build gets from a backend that has not been
   * redeployed yet, which on this project is the normal state of stage and
   * prod for as long as the two deploys are apart. Unguarded, `.length` on
   * `undefined` threw inside render and took the whole POST CARD down; a poll
   * with no faces is the only acceptable degradation.
   */
  it("degrades to no faces against a backend that does not send `voters` yet", () => {
    renderPoll(
      makePoll({
        votersVisible: true,
        myVotes: ["opt-yes"],
        options: [
          { digest: "opt-yes", html: "<p>Yes</p>", voteCount: 3 },
          { digest: "opt-no", html: "<p>No</p>", voteCount: 1 },
        ],
      } as unknown as Partial<Poll>),
    );

    expect(screen.getByText("Yes")).toBeDefined();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  /**
   * OSO-397 — "På sigt burde der være en mouseover på profilbillederne på
   * afstemninger."
   *
   * The shared `ProfileHoverCard`, not a tooltip of this file's own: it
   * already carries the delays, the portal, the viewport-aware positioning,
   * the Escape handler and the profile fetch. What is asserted here is the
   * WIRING — that the avatar is inside the trigger, that hovering opens the
   * card, and that it is opened FOR THE GROUP the poll is in, which is what
   * makes the role badge and "medlem siden" mean anything.
   *
   * It runs through `Facepile`, so the same wiring is what the group header's
   * member row gets; this is the surface with a `groupId` to thread, which is
   * the half worth pinning.
   */
  it("opens the shared profile hover card on a voter's avatar (OSO-397)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let askedFor: string | null = null;
      server.use(
        http.get("/api/v1/users/:id", ({ request, params }) => {
          askedFor = new URL(request.url).searchParams.get("inGroup");
          return HttpResponse.json({ data: profileFor(Number(params.id)), meta });
        }),
      );

      const { container } = render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <PollDisplay poll={publicPoll([voter(3, "Ada")])} postId={42} groupId={11} />
        </QueryClientProvider>,
      );

      fireEvent.mouseEnter(container.querySelector("span.inline-flex")!);
      act(() => {
        vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY + 10);
      });

      expect(await screen.findByRole("dialog")).toBeDefined();
      expect(await screen.findByText("Cykler og kaffe")).toBeDefined();
      // Contextual to the group the poll is in, not to no group at all.
      expect(askedFor).toBe("11");
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * THE RESULT IS WITHHELD — OSO-462
 *
 * `voterCount` and every `voteCount` are `null` when `results` says this
 * reader may not see them yet. Before this the server sent the numbers
 * regardless and the bars were drawn from them the moment you had voted; now
 * there is nothing to draw, and the component has to say so rather than
 * render every option at 0%.
 */
describe("a withheld result", () => {
  const withheld = (results: string, overrides: Partial<Poll> = {}) =>
    makePoll({
      results,
      myVotes: ["opt-yes"],
      voterCount: null,
      options: [
        { digest: "opt-yes", html: "<p>Yes</p>", voteCount: null, voters: [] },
        { digest: "opt-no", html: "<p>No</p>", voteCount: null, voters: [] },
      ],
      ...overrides,
    } as Partial<Poll>);

  it("draws no bars and says when the result will show, after voting on an `on_close` poll", () => {
    renderPoll(withheld("on_close"));
    expect(screen.getByText("Resultatet vises, når afstemningen lukker")).toBeDefined();
    expect(screen.queryByText(/%$/)).toBeNull();
    expect(screen.queryByText(/^\d+ stemmer?$/)).toBeNull();
    // The ballot is taken: the options are no longer clickable, but the vote
    // can still be withdrawn.
    for (const button of screen.getAllByRole("button", { name: /Yes|No/ })) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByText("Fjern stemme")).toBeDefined();
  });

  it("says a `staff_only` result is for administrators", () => {
    renderPoll(withheld("staff_only"));
    expect(screen.getByText("Resultatet er kun for administratorer")).toBeDefined();
    expect(screen.queryByText(/%$/)).toBeNull();
  });

  it("still offers the ballot on an `on_vote` poll the reader has not answered", () => {
    renderPoll(withheld("on_vote", { myVotes: [] }));
    expect(screen.getByText("Resultatet vises, når du har stemt")).toBeDefined();
    for (const button of screen.getAllByRole("button", { name: /Yes|No/ })) {
      expect((button as HTMLButtonElement).disabled).toBe(false);
    }
  });

  it("shows the result of a closed poll only when the numbers came", () => {
    renderPoll(withheld("on_close", { status: "closed", myVotes: [] }));
    expect(screen.getByText("Afstemningen er lukket")).toBeDefined();
    expect(screen.queryByText(/%$/)).toBeNull();
    expect(screen.getByText("Resultatet vises, når afstemningen lukker")).toBeDefined();
  });
});

/**
 * WHEN THE POLL CLOSES — OSO-548
 *
 * `closeAt` reached the wire with the setting that makes it worth having: a
 * poll could not be given a closing time until the composer could set one, so
 * "Resultatet vises, når afstemningen lukker" was a sentence with no date it
 * could possibly name. It names one now.
 *
 * `status` IS THE SERVER'S ANSWER TO WHETHER IT IS CLOSED — derived there from
 * `closeAt` — and this component does not second-guess it. That is what these
 * tests pin: the closing time is shown, never re-decided.
 */
describe("a poll with a closing time", () => {
  const closeAt = "2099-09-04T12:00:00.000Z";

  it("says when an open poll will close", () => {
    renderPoll(makePoll({ closeAt }));
    expect(screen.getByText(/^Lukker /)).toBeDefined();
  });

  it("says nothing about closing on a poll that stays open", () => {
    renderPoll(makePoll({ closeAt: null }));
    expect(screen.queryByText(/^Lukker /)).toBeNull();
  });

  /**
   * TRUSTS `status`, WHICH THE SERVER DERIVED. A closing time in the past with
   * `status: "open"` is not a state the server produces — `serializePoll` sends
   * the derived value — so the component has no second rule for it and the two
   * can never disagree.
   */
  it("does not promise a future closing on a poll the server calls closed", () => {
    renderPoll(makePoll({ closeAt, status: "closed" }));
    expect(screen.getByText("Afstemningen er lukket")).toBeDefined();
    expect(screen.queryByText(/^Lukker /)).toBeNull();
  });

  /** The date belongs in the withheld line, not beside it. */
  it("names the date in the `on_close` withheld line rather than twice", () => {
    renderPoll(
      makePoll({
        results: "on_close",
        closeAt,
        myVotes: ["opt-yes"],
        voterCount: null,
        options: [
          { digest: "opt-yes", html: "<p>Yes</p>", voteCount: null, voters: [] },
          { digest: "opt-no", html: "<p>No</p>", voteCount: null, voters: [] },
        ],
      } as Partial<Poll>),
    );
    expect(
      screen.getByText(/^Resultatet vises, når afstemningen lukker \S/),
    ).toBeDefined();
    expect(screen.queryByText(/^Lukker /)).toBeNull();
  });

  /**
   * THE OTHER TWO WITHHELD ARMS SAY NOTHING ABOUT CLOSING, so the date goes
   * beside them. The first version keyed this on `voterCount == null` and
   * silently dropped the closing time from every `on_vote` and `staff_only`
   * poll a reader had not yet unlocked.
   */
  it.each(["on_vote", "staff_only"])(
    "still says when a `%s` poll closes while its result is withheld",
    (results) => {
      renderPoll(
        makePoll({
          results,
          closeAt,
          myVotes: [],
          voterCount: null,
          options: [
            { digest: "opt-yes", html: "<p>Yes</p>", voteCount: null, voters: [] },
            { digest: "opt-no", html: "<p>No</p>", voteCount: null, voters: [] },
          ],
        } as Partial<Poll>),
      );
      expect(screen.getByText(/^Lukker /)).toBeDefined();
    },
  );

  /**
   * A LEGACY ROW — `on_close` with no closing time. Unreachable from the
   * composer since OSO-548, but discourse-poll wrote them, and the vaguer
   * sentence is the honest thing to say about a poll whose closing nobody
   * scheduled.
   */
  it("keeps the undated sentence for an `on_close` poll that has no closing time", () => {
    renderPoll(
      makePoll({
        results: "on_close",
        closeAt: null,
        myVotes: ["opt-yes"],
        voterCount: null,
        options: [
          { digest: "opt-yes", html: "<p>Yes</p>", voteCount: null, voters: [] },
          { digest: "opt-no", html: "<p>No</p>", voteCount: null, voters: [] },
        ],
      } as Partial<Poll>),
    );
    expect(
      screen.getByText("Resultatet vises, når afstemningen lukker"),
    ).toBeDefined();
  });
});

describe("PollDisplay in English", () => {
  it("counts votes and offers the ballot actions in English", async () => {
    const { LocaleProvider } = await import("@/lib/i18n/client");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <LocaleProvider locale="en" enabled>
        <QueryClientProvider client={qc}>
          <PollDisplay
            poll={makePoll({ type: "multiple", myVotes: ["opt-yes"], votersVisible: true })}
            postId={42}
          />
        </QueryClientProvider>
      </LocaleProvider>,
    );
    expect(screen.getByText("4 votes")).toBeDefined();
    expect(screen.getByText("Choose several")).toBeDefined();
    expect(screen.getByText("Everyone can see who voted")).toBeDefined();
    expect(screen.getByText("Change answer")).toBeDefined();
    expect(screen.getByText("Remove vote")).toBeDefined();
  });
});
