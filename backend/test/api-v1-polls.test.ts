import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * VOTING — spec §2.6 #56/#57
 *
 * `PUT /posts/{id}/polls/{pollId}/vote` and `DELETE …`, off `/polls/vote`
 * entirely (QR2). What is worth pinning here, beyond the happy path:
 *
 *  - the poll is addressed by ID and SCOPED TO ITS POST, so a poll id from
 *    another post at this URL is a 404;
 *  - a denied read is a 404 BYTE-IDENTICAL to a missing one (D7);
 *  - a denied write is a 403 when the caller can already see the thing (§1.5)
 *    — which is the CHANGE from the legacy handler, where a signed-in
 *    stranger could vote in any public group's poll;
 *  - `can.vote` corresponds IN BOTH DIRECTIONS to what the route does (D11).
 */

let app: FastifyInstance;

let author: SeededUser;
let member: SeededUser;
let stranger: SeededUser;

let publicG: SeededGroup;
let privateG: SeededGroup;

const cookies: Record<string, string> = {};

/** A single-choice poll and a multiple-choice one, on the same public post. */
let postId: number;
let singleId: number;
let multiId: number;
let closedId: number;
/** Digests, in option order. */
let singleDigests: string[];
let multiDigests: string[];

/** A poll on a post in a private group the stranger cannot see. */
let privatePostId: number;
let privatePollId: number;
/** A poll on a DIFFERENT public post — for the cross-post scoping test. */
let otherPostId: number;
let otherPollId: number;

const MISSING_ID = 987_654_321;

async function seedPoll(input: {
  postId: number;
  name: string;
  type?: "regular" | "multiple";
  status?: "open" | "closed";
  min?: number | null;
  max?: number | null;
  options: string[];
}): Promise<{ id: number; digests: string[] }> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO polls (post_id, name, type, status, min, max)
    VALUES (${input.postId}, ${input.name}, ${input.type ?? "regular"},
            ${input.status ?? "open"}, ${input.min ?? null}, ${input.max ?? null})
    RETURNING id`;
  const id = Number(rows[0]!.id);
  const digests: string[] = [];
  for (const [index, text] of input.options.entries()) {
    const digest = `${uniq("dg").replace(/-/g, "")}${index}`;
    digests.push(digest);
    await admin`
      INSERT INTO poll_options (poll_id, digest, html, position)
      VALUES (${id}, ${digest}, ${`<span>${text}</span>`}, ${index})`;
  }
  return { id, digests };
}

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  author = await createUser({ name: "Forfatter" });
  member = await createUser({ name: "Medlem" });
  stranger = await createUser({ name: "Fremmed" });

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });

  await createMembership(author.id, publicG.id, { role: "admin" });
  await createMembership(member.id, publicG.id);
  await createMembership(author.id, privateG.id, { role: "admin" });

  postId = await createPost({
    groupId: publicG.id,
    authorId: author.id,
    bodyRaw: "Med afstemning",
  });
  otherPostId = await createPost({
    groupId: publicG.id,
    authorId: author.id,
    bodyRaw: "Et andet opslag",
  });
  privatePostId = await createPost({
    groupId: privateG.id,
    authorId: author.id,
    bodyRaw: "Privat afstemning",
  });

  const single = await seedPoll({
    postId,
    name: "Hvilken dag?",
    options: ["Mandag", "Tirsdag", "Onsdag"],
  });
  singleId = single.id;
  singleDigests = single.digests;

  const multi = await seedPoll({
    postId,
    name: "Hvilke dage?",
    type: "multiple",
    min: 2,
    max: 3,
    options: ["Mandag", "Tirsdag", "Onsdag", "Torsdag"],
  });
  multiId = multi.id;
  multiDigests = multi.digests;

  closedId = (
    await seedPoll({
      postId,
      name: "Lukket",
      status: "closed",
      options: ["Ja", "Nej"],
    })
  ).id;

  otherPollId = (
    await seedPoll({ postId: otherPostId, name: "Andet", options: ["A", "B"] })
  ).id;
  privatePollId = (
    await seedPoll({ postId: privatePostId, name: "Hemmelig", options: ["A", "B"] })
  ).id;

  for (const user of [author, member, stranger]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

const CLIENT = { "x-theta-client": "theta-test/1.0" };

function vote(
  postIdArg: number,
  pollId: number,
  user: SeededUser | null,
  optionDigests: string[],
) {
  return app.inject({
    method: "PUT",
    url: `/api/v1/posts/${postIdArg}/polls/${pollId}/vote`,
    headers: {
      ...CLIENT,
      ...(user ? { cookie: cookies[user.id]! } : {}),
    },
    payload: { optionDigests },
  });
}

function retract(postIdArg: number, pollId: number, user: SeededUser | null) {
  return app.inject({
    method: "DELETE",
    url: `/api/v1/posts/${postIdArg}/polls/${pollId}/vote`,
    headers: {
      ...CLIENT,
      ...(user ? { cookie: cookies[user.id]! } : {}),
    },
  });
}

const get = (url: string, user?: SeededUser) =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });

/** Clean slate between tests that count ballots. */
async function clearVotes(): Promise<void> {
  await admin`DELETE FROM poll_votes`;
}

describe("PUT /api/v1/posts/{id}/polls/{pollId}/vote", () => {
  it("records a ballot and answers with the whole poll", async () => {
    await clearVotes();
    const res = await vote(postId, singleId, member, [singleDigests[0]!]);
    expect(res.statusCode).toBe(200);

    const { data } = res.json();
    // The response is AUTHORITATIVE: the client splices these tallies in
    // rather than recomputing them.
    expect(data.id).toBe(singleId);
    expect(data.myVotes).toEqual([singleDigests[0]]);
    expect(data.voterCount).toBe(1);
    const chosen = data.options.find(
      (o: { digest: string }) => o.digest === singleDigests[0],
    );
    expect(chosen.voteCount).toBe(1);
    // Every other option is honestly zero, not absent.
    expect(
      data.options
        .filter((o: { digest: string }) => o.digest !== singleDigests[0])
        .map((o: { voteCount: number }) => o.voteCount),
    ).toEqual([0, 0]);
  });

  it("REPLACES the ballot rather than adding to it", async () => {
    await clearVotes();
    await vote(postId, singleId, member, [singleDigests[0]!]);
    const res = await vote(postId, singleId, member, [singleDigests[1]!]);

    expect(res.statusCode).toBe(200);
    const { data } = res.json();
    expect(data.myVotes).toEqual([singleDigests[1]]);
    expect(data.voterCount).toBe(1);
    expect(
      data.options.map((o: { voteCount: number }) => o.voteCount),
    ).toEqual([0, 1, 0]);
  });

  it("is idempotent, so no Idempotency-Key is required (D10b)", async () => {
    await clearVotes();
    const first = await vote(postId, singleId, member, [singleDigests[2]!]);
    const again = await vote(postId, singleId, member, [singleDigests[2]!]);

    expect(first.statusCode).toBe(200);
    expect(again.statusCode).toBe(200);
    expect(again.json().data.voterCount).toBe(1);
    expect(again.json().data.myVotes).toEqual([singleDigests[2]]);
  });

  it("accepts a multiple-choice selection inside [min, max]", async () => {
    await clearVotes();
    const res = await vote(postId, multiId, member, [
      multiDigests[0]!,
      multiDigests[1]!,
    ]);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.myVotes.sort()).toEqual(
      [multiDigests[0], multiDigests[1]].sort(),
    );
    // Two options, ONE voter — `voterCount` is distinct people.
    expect(res.json().data.voterCount).toBe(1);
  });

  // refusals

  it("refuses a second option on a single-choice poll", async () => {
    const res = await vote(postId, singleId, member, [
      singleDigests[0]!,
      singleDigests[1]!,
    ]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
    expect(res.json().error.message).toBe("Vælg én mulighed");
  });

  it("refuses an empty ballot on a single-choice poll", async () => {
    const res = await vote(postId, singleId, member, []);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toBe("Vælg én mulighed");
  });

  it("enforces the multiple-choice min and max, with the Danish kept", async () => {
    const tooFew = await vote(postId, multiId, member, [multiDigests[0]!]);
    expect(tooFew.statusCode).toBe(422);
    expect(tooFew.json().error.message).toBe("Vælg mindst 2");

    const tooMany = await vote(postId, multiId, member, multiDigests);
    expect(tooMany.statusCode).toBe(422);
    expect(tooMany.json().error.message).toBe("Vælg højst 3");
  });

  it("refuses a digest that belongs to another poll", async () => {
    const res = await vote(postId, singleId, member, [multiDigests[0]!]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toBe("Ukendt valgmulighed");
  });

  it("refuses a closed poll", async () => {
    const res = await vote(postId, closedId, member, ["whatever"]);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toBe("Afstemningen er lukket");
  });

  it("counts a duplicated digest once rather than as two picks", async () => {
    await clearVotes();
    // Two identical digests would fail `!== 1` if they were not deduped first.
    const res = await vote(postId, singleId, member, [
      singleDigests[0]!,
      singleDigests[0]!,
    ]);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.myVotes).toEqual([singleDigests[0]]);
  });

  it("401s an anonymous caller", async () => {
    const res = await vote(postId, singleId, null, [singleDigests[0]!]);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");
  });

  /**
   * THE CHANGE FROM THE LEGACY HANDLER. `/polls/vote` asked only for a session
   * and a visible post, so a signed-in stranger could vote in any PUBLIC
   * group's poll. §2.6 gives voting the `member` rule.
   *
   * 403 and NOT 404: the stranger is reading the post the poll is on, so its
   * existence is not a secret from them (§1.5).
   */
  it("refuses a signed-in NON-MEMBER of a public group with 403", async () => {
    const res = await vote(postId, singleId, stranger, [singleDigests[0]!]);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("membershipRequired");
  });

  it("answers a poll in a private group with the 404 a missing one gets (D7)", async () => {
    const denied = await vote(privatePostId, privatePollId, stranger, ["x"]);
    const missing = await vote(MISSING_ID, MISSING_ID, stranger, ["x"]);
    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  /**
   * THE POLL IS SCOPED TO ITS POST. A bare id lookup would let a caller vote
   * in a poll hanging off a different post than the one whose visibility was
   * just checked — which is how a private group's poll gets voted in through a
   * public post's URL.
   */
  it("404s a poll id that belongs to a DIFFERENT post", async () => {
    const res = await vote(postId, otherPollId, member, ["x"]);
    expect(res.statusCode).toBe(404);

    // …and the same poll at its OWN post's URL works, so the 404 above is the
    // scoping and not a broken fixture.
    await clearVotes();
    const ok = await get(`/api/v1/posts/${otherPostId}`, member);
    const digest = ok.json().data.polls[0].options[0].digest;
    expect((await vote(otherPostId, otherPollId, member, [digest])).statusCode).toBe(200);
  });

  it("rejects an unknown body field rather than ignoring it (§1.4)", async () => {
    const res = await app.inject({
      method: "PUT",
      url: `/api/v1/posts/${postId}/polls/${singleId}/vote`,
      headers: { ...CLIENT, cookie: cookies[member.id]! },
      payload: { optionDigests: [singleDigests[0]], pollName: "Hvilken dag?" },
    });
    // A BODY failure is 422 `validationFailed`; 400 `badRequest` is the query
    // string's answer. Either way `poll_name` — the legacy address — is
    // refused rather than silently dropped.
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
  });
});

describe("DELETE /api/v1/posts/{id}/polls/{pollId}/vote", () => {
  it("retracts and answers 200 with the updated tallies, not 204", async () => {
    await clearVotes();
    await vote(postId, singleId, member, [singleDigests[0]!]);

    const res = await retract(postId, singleId, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.myVotes).toEqual([]);
    expect(res.json().data.voterCount).toBe(0);
    expect(
      res.json().data.options.map((o: { voteCount: number }) => o.voteCount),
    ).toEqual([0, 0, 0]);
  });

  it("is a 200 when there was nothing to retract (QR8's reasoning)", async () => {
    await clearVotes();
    const res = await retract(postId, singleId, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.myVotes).toEqual([]);
  });

  it("leaves other people's ballots alone", async () => {
    await clearVotes();
    await vote(postId, singleId, member, [singleDigests[0]!]);
    await vote(postId, singleId, author, [singleDigests[0]!]);

    const res = await retract(postId, singleId, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.voterCount).toBe(1);
    expect(res.json().data.myVotes).toEqual([]);
  });

  it("refuses a closed poll — a published result must not change", async () => {
    const res = await retract(postId, closedId, member);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toBe("Afstemningen er lukket");
  });

  it("refuses a non-member with 403 and 401s anonymous", async () => {
    expect((await retract(postId, singleId, stranger)).statusCode).toBe(403);
    expect((await retract(postId, singleId, null)).statusCode).toBe(401);
  });
});

/**
 * D11 — `can.vote` MEANS WHAT THE ROUTE DOES, IN BOTH DIRECTIONS
 * A capability that says true must mean the route succeeds, and one that says
 * false must mean it refuses. That correspondence is the entire point of D11:
 * without the second direction a `can` block is decoration, and the failure it
 * hides is "the server allows it, the UI just never offered it" (C21).
 */
describe("can.vote corresponds to the route", () => {
  async function pollsOf(user: SeededUser | undefined, id = postId) {
    const res = await get(`/api/v1/posts/${id}`, user);
    return res.json().data.polls as {
      id: number;
      status: string;
      can: { vote: boolean };
    }[];
  }

  it("true for an active member, and the vote lands", async () => {
    await clearVotes();
    const polls = await pollsOf(member);
    const open = polls.find((p) => p.id === singleId)!;
    expect(open.can.vote).toBe(true);
    expect((await vote(postId, singleId, member, [singleDigests[0]!])).statusCode).toBe(200);
  });

  it("false for a signed-in non-member, and the vote is refused", async () => {
    const polls = await pollsOf(stranger);
    const open = polls.find((p) => p.id === singleId)!;
    expect(open.can.vote).toBe(false);
    expect((await vote(postId, singleId, stranger, [singleDigests[0]!])).statusCode).toBe(403);
  });

  it("false for anonymous, and the vote is refused", async () => {
    const polls = await pollsOf(undefined);
    expect(polls.find((p) => p.id === singleId)!.can.vote).toBe(false);
    expect((await vote(postId, singleId, null, [singleDigests[0]!])).statusCode).toBe(401);
  });

  it("false on a CLOSED poll even for a member, and the vote is refused", async () => {
    const polls = await pollsOf(member);
    const closed = polls.find((p) => p.id === closedId)!;
    expect(closed.status).toBe("closed");
    expect(closed.can.vote).toBe(false);
    expect((await vote(postId, closedId, member, ["x"])).statusCode).toBe(422);
  });
});

/**
 * The poll a vote answers with and the poll the FEED delivers must be the same
 * object. Two serializers is how a tally jumps when the screen next polls.
 */
describe("one poll shape", () => {
  it("the vote response equals the poll on the post's own card", async () => {
    await clearVotes();
    const voted = await vote(postId, multiId, member, [
      multiDigests[0]!,
      multiDigests[2]!,
    ]);
    expect(voted.statusCode).toBe(200);

    const card = await get(`/api/v1/posts/${postId}`, member);
    const fromCard = card
      .json()
      .data.polls.find((p: { id: number }) => p.id === multiId);

    expect(fromCard).toEqual(voted.json().data);
  });
});

/**
 * Who voted for what — OSO-447.
 *
 * "Non-anonymous polls do not show who has voted what? That used to work."
 * It did: the legacy payload carried `preloaded_voters`, up to ten users per
 * option, and the screen drew a facepile under each bar. The v1 poll shipped
 * `votersVisible` and `voterCount` and no voters at all, so the line "Alle kan
 * se, hvem der har stemt" was the last trace of a feature that had gone.
 */
describe("the voter stack on a non-anonymous poll", () => {
  it("names who voted for each option, and stays empty on an anonymous poll", async () => {
    await clearVotes();
    const open = await seedPoll({
      postId,
      name: "Hvem kommer?",
      options: ["Ja", "Nej"],
    });
    await admin`UPDATE polls SET voters_visible = true WHERE id = ${open.id}`;

    await vote(postId, open.id, member, [open.digests[0]!]);
    await vote(postId, open.id, author, [open.digests[1]!]);

    const card = await get(`/api/v1/posts/${postId}`, member);
    const poll = card
      .json()
      .data.polls.find((p: { id: number }) => p.id === open.id);
    expect(poll.votersVisible).toBe(true);

    const byDigest = new Map<string, { id: number; name: string }[]>(
      poll.options.map((o: { digest: string; voters: { id: number; name: string }[] }) => [
        o.digest,
        o.voters,
      ]),
    );
    expect(byDigest.get(open.digests[0]!)).toEqual([
      expect.objectContaining({ id: member.id, name: "Medlem" }),
    ]);
    expect(byDigest.get(open.digests[1]!)).toEqual([
      expect.objectContaining({ id: author.id, name: "Forfatter" }),
    ]);
    // A UserSummary, not a bare id — the avatar is what the stack draws.
    expect(byDigest.get(open.digests[0]!)![0]).toHaveProperty("avatar.small");

    /**
     * THE ANONYMOUS POLL IS THE HALF THAT MATTERS. `singleId` has
     * `voters_visible = false` and the same voters; its ballot must not reach
     * the wire at all.
     */
    await vote(postId, singleId, member, [singleDigests[0]!]);
    const again = await get(`/api/v1/posts/${postId}`, member);
    const secret = again
      .json()
      .data.polls.find((p: { id: number }) => p.id === singleId);
    expect(secret.votersVisible).toBe(false);
    expect(secret.voterCount).toBe(1);
    for (const option of secret.options) expect(option.voters).toEqual([]);
  });

  it("gives the vote response the same stack as the card, so nothing appears on refresh", async () => {
    await clearVotes();
    const open = await seedPoll({
      postId,
      name: "Samme form",
      options: ["A", "B"],
    });
    await admin`UPDATE polls SET voters_visible = true WHERE id = ${open.id}`;

    const voted = await vote(postId, open.id, member, [open.digests[0]!]);
    expect(voted.statusCode).toBe(200);

    const card = await get(`/api/v1/posts/${postId}`, member);
    const fromCard = card
      .json()
      .data.polls.find((p: { id: number }) => p.id === open.id);
    expect(fromCard).toEqual(voted.json().data);
    expect(voted.json().data.options[0].voters).toHaveLength(1);
  });

  it("caps the stack, and `voteCount` still states the truth", async () => {
    await clearVotes();
    const open = await seedPoll({ postId, name: "Mange", options: ["A"] });
    await admin`UPDATE polls SET voters_visible = true WHERE id = ${open.id}`;

    // Twelve voters on one option: more than the ten the facepile carries.
    const optionRows = await admin<{ id: number }[]>`
      SELECT id FROM poll_options WHERE poll_id = ${open.id}`;
    const optionId = Number(optionRows[0]!.id);
    for (let i = 0; i < 12; i += 1) {
      const voter = await createUser({ name: `Stemme ${i}` });
      await createMembership(voter.id, publicG.id);
      await admin`
        INSERT INTO poll_votes (poll_id, poll_option_id, user_id)
        VALUES (${open.id}, ${optionId}, ${voter.id})`;
    }

    const card = await get(`/api/v1/posts/${postId}`, member);
    const poll = card
      .json()
      .data.polls.find((p: { id: number }) => p.id === open.id);
    expect(poll.options[0].voteCount).toBe(12);
    // Bounded and frozen (D9): the client renders "+2" from the two numbers.
    expect(poll.options[0].voters).toHaveLength(10);
  });
});

/**
 * AND ONLY TO A READER WHO MAY SEE IT — the gate on the stack
 *
 * `votersVisible` alone is not the rule. A public group's post is readable
 * with NO SESSION AT ALL (`app_can_see_group_content`, drizzle/0001), and
 * `polls.results` has always said when a poll's results may be looked at and
 * was never read by the port. `contentRepo.pollVotersVisibleTo` is the whole
 * predicate; these are its arms, one test each.
 */
describe("who may see the voter stack", () => {
  /** A `votersVisible` poll, with `results`/`status` as the arm needs them. */
  async function seedOpenBallot(
    name: string,
    overrides: {
      results?: string;
      status?: "open" | "closed";
      /** Postgres interval, relative to now: '-1 hour', '+1 hour'. */
      closeAt?: string | null;
    } = {},
  ) {
    const poll = await seedPoll({
      postId,
      name,
      status: overrides.status ?? "open",
      options: ["Ja", "Nej"],
    });
    await admin`
      UPDATE polls SET voters_visible = true,
                       results = ${overrides.results ?? "always"}
       WHERE id = ${poll.id}`;
    if (overrides.closeAt != null) {
      await admin`
        UPDATE polls SET close_at = now() + ${overrides.closeAt}::interval
         WHERE id = ${poll.id}`;
    }
    return poll;
  }

  /** Every face on every option of one poll in a `GET /posts/{id}` answer. */
  const stackOf = (res: { json: () => any }, pollId: number): unknown[] =>
    res
      .json()
      .data.polls.find((p: { id: number }) => p.id === pollId)
      .options.flatMap((o: { voters: unknown[] }) => o.voters);

  it("hands a SIGNED-OUT reader the counts and none of the names", async () => {
    await clearVotes();
    const open = await seedOpenBallot("Hvem ser hvad?");
    await vote(postId, open.id, member, [open.digests[0]!]);

    // The group is public, so this request is SERVED — that is the point.
    const anon = await get(`/api/v1/posts/${postId}`);
    expect(anon.statusCode).toBe(200);
    const seenByNobody = anon
      .json()
      .data.polls.find((p: { id: number }) => p.id === open.id);
    expect(seenByNobody.votersVisible).toBe(true);
    // The aggregate still goes over — it always has, and the client's
    // percentages are drawn from it. The IDENTITIES do not.
    expect(seenByNobody.voterCount).toBe(1);
    expect(
      seenByNobody.options.flatMap((o: { voters: unknown[] }) => o.voters),
    ).toEqual([]);

    // …and the same document, read by a MEMBER, does carry them.
    expect(stackOf(await get(`/api/v1/posts/${postId}`, member), open.id)).toHaveLength(1);
  });

  /**
   * A SESSION IS NOT THE RULE; MEMBERSHIP IS. `stranger` has an account and no
   * membership on the public group, so the post is readable — from the public
   * feed, from search, from a shared link — and the ballot is not. The two
   * assertions at the end are the point of the arm: the same principal, on the
   * same poll, is refused the vote endpoint with `t(postMessages).memberToVote`,
   * so handing them the roster would be the two halves of one rule disagreeing.
   */
  it("refuses the stack to a SIGNED-IN NON-MEMBER, exactly as it refuses them the vote", async () => {
    await clearVotes();
    const open = await seedOpenBallot("Kun for medlemmer");
    await vote(postId, open.id, member, [open.digests[0]!]);

    const seen = await get(`/api/v1/posts/${postId}`, stranger);
    expect(seen.statusCode).toBe(200);
    const poll = seen
      .json()
      .data.polls.find((p: { id: number }) => p.id === open.id);
    expect(poll.voterCount).toBe(1);
    expect(poll.can.vote).toBe(false);
    expect(stackOf(seen, open.id)).toEqual([]);

    expect((await vote(postId, open.id, stranger, [open.digests[0]!])).statusCode).toBe(403);
  });

  it("holds an `on_close` ballot back until the poll is closed", async () => {
    await clearVotes();
    const open = await seedOpenBallot("Først når den lukker", { results: "on_close" });
    await vote(postId, open.id, member, [open.digests[0]!]);

    expect(stackOf(await get(`/api/v1/posts/${postId}`, member), open.id)).toEqual([]);

    await admin`UPDATE polls SET status = 'closed' WHERE id = ${open.id}`;
    expect(stackOf(await get(`/api/v1/posts/${postId}`, member), open.id)).toHaveLength(1);
  });

  /**
   * `on_close` HAD NO REACHABLE TRUE BRANCH — OSO-462
   *
   * The arm above closes the poll by writing `status = 'closed'` BY HAND,
   * which is the only way that value has ever appeared: nothing in
   * `backend/src` writes it. `close_at` sat on the row, was carried all the
   * way out on `PollRow`, and nothing acted on it — so a poll whose close time
   * passed last month stayed `open` forever and its voters were never
   * revealed. The feature read as permanently broken rather than unbuilt.
   *
   * Closed-ness is now DERIVED at the read, which cannot drift from the column
   * the way a sweep that stamps `status` would.
   */
  it("treats a poll whose `close_at` has passed as closed, without anything writing `status`", async () => {
    await clearVotes();
    // Vote FIRST — the whole point is that the ballot closes afterwards, and a
    // poll already past its close time refuses the vote (which is the other
    // half of this fix).
    const past = await seedOpenBallot("Lukkede i går", { results: "on_close" });
    await vote(postId, past.id, member, [past.digests[0]!]);
    await admin`
      UPDATE polls SET close_at = now() - interval '1 hour' WHERE id = ${past.id}`;

    // Nothing has written `status`; the row still says `open`.
    const [row] = await admin<{ status: string }[]>`
      SELECT status FROM polls WHERE id = ${past.id}`;
    expect(row!.status).toBe("open");

    // …and it is nevertheless closed, in all three places that ask.
    const seen = await get(`/api/v1/posts/${postId}`, member);
    const poll = seen
      .json()
      .data.polls.find((p: { id: number }) => p.id === past.id);
    expect(poll.can.vote).toBe(false);
    expect(stackOf(seen, past.id)).toHaveLength(1);

    // The endpoint refuses on the same predicate it advertised.
    const refused = await vote(postId, past.id, author, [past.digests[0]!]);
    expect(refused.statusCode).toBe(422);
  });

  /**
   * FAILING TOWARD HIDING is the direction that matters: a fix for "the arm
   * never fires" must not become "the arm fires early". A poll that has not
   * reached its close time, and one with no close time at all, both stay open
   * and both keep their ballot secret.
   */
  it("does not reveal a ballot early, and a poll with no close time never closes", async () => {
    await clearVotes();
    const later = await seedOpenBallot("Lukker senere", {
      results: "on_close",
      closeAt: "+1 hour",
    });
    const never = await seedOpenBallot("Lukker aldrig", { results: "on_close" });
    await vote(postId, later.id, member, [later.digests[0]!]);
    await vote(postId, never.id, member, [never.digests[0]!]);

    const seen = await get(`/api/v1/posts/${postId}`, member);
    const pollOf = (id: number) =>
      seen.json().data.polls.find((p: { id: number }) => p.id === id);

    expect(pollOf(later.id).can.vote).toBe(true);
    expect(stackOf(seen, later.id)).toEqual([]);

    expect(pollOf(never.id).can.vote).toBe(true);
    expect(stackOf(seen, never.id)).toEqual([]);
  });

  it("holds an `on_vote` ballot back until THIS reader has voted", async () => {
    await clearVotes();
    const open = await seedOpenBallot("Stem først", { results: "on_vote" });
    await vote(postId, open.id, author, [open.digests[0]!]);

    // `member` can see the poll and has not answered it.
    expect(stackOf(await get(`/api/v1/posts/${postId}`, member), open.id)).toEqual([]);
    // The author, who has, sees both ballots once `member` adds one.
    await vote(postId, open.id, member, [open.digests[1]!]);
    expect(stackOf(await get(`/api/v1/posts/${postId}`, author), open.id)).toHaveLength(2);
  });

  it("gives a `staff_only` ballot to staff and to nobody else", async () => {
    await clearVotes();
    const open = await seedOpenBallot("Kun for stab", { results: "staff_only" });
    await vote(postId, open.id, member, [open.digests[0]!]);

    expect(stackOf(await get(`/api/v1/posts/${postId}`, member), open.id)).toEqual([]);

    const staff = await createUser({ name: "Stab", admin: true });
    // A MEMBER of the group who is also staff: arm 2 and arm 3 intersect, and
    // ruling 3 gives platform staff no ambient READ bypass to sit above it.
    await createMembership(staff.id, publicG.id);
    cookies[staff.id] = await signIn(staff.id);
    expect(stackOf(await get(`/api/v1/posts/${postId}`, staff), open.id)).toHaveLength(1);

    const outsider = await createUser({ name: "Stab udenfor", admin: true });
    cookies[outsider.id] = await signIn(outsider.id);
    expect(stackOf(await get(`/api/v1/posts/${postId}`, outsider), open.id)).toEqual([]);
  });

  /**
   * The vote endpoint answers with the SAME object the card carries, so it has
   * to apply the SAME gate — a stack that appeared only in the response to
   * your own vote would be the leak with an extra step. This is the arm that
   * the old `poll.votersVisible ? … : new Map()` ternary in `pollDetail` could
   * have got wrong on its own; the rule is inside the query now.
   */
  it("applies the same gate to the vote response as to the card", async () => {
    await clearVotes();
    const open = await seedOpenBallot("Samme spærre", { results: "staff_only" });

    const voted = await vote(postId, open.id, member, [open.digests[0]!]);
    expect(voted.statusCode).toBe(200);
    expect(
      voted.json().data.options.flatMap((o: { voters: unknown[] }) => o.voters),
    ).toEqual([]);

    const card = await get(`/api/v1/posts/${postId}`, member);
    expect(
      card.json().data.polls.find((p: { id: number }) => p.id === open.id),
    ).toEqual(voted.json().data);
  });

  /**
   * A SOFT-DELETED VOTER IS STILL A FACE, because they are still a vote. The
   * stack filtered `users.deleted_at` and neither `voteCount` nor `voterCount`
   * did, so three votes drew two faces and a permanent "+1" that corresponded
   * to nobody. `eventsRepo.goingAvatars` does not filter either.
   */
  it("keeps a soft-deleted voter in the stack, because the count keeps them too", async () => {
    await clearVotes();
    const open = await seedOpenBallot("Slettet bruger");
    const optionRows = await admin<{ id: number }[]>`
      SELECT id FROM poll_options
       WHERE poll_id = ${open.id} AND digest = ${open.digests[0]!}`;
    const optionId = Number(optionRows[0]!.id);

    const gone = await createUser({ name: "Væk", deletedAt: new Date() });
    await admin`
      INSERT INTO poll_votes (poll_id, poll_option_id, user_id)
      VALUES (${open.id}, ${optionId}, ${member.id}),
             (${open.id}, ${optionId}, ${gone.id})`;

    const poll = (await get(`/api/v1/posts/${postId}`, member))
      .json()
      .data.polls.find((p: { id: number }) => p.id === open.id);
    const first = poll.options.find(
      (o: { digest: string }) => o.digest === open.digests[0]!,
    );
    expect(first.voteCount).toBe(2);
    expect(first.voters).toHaveLength(2);
  });
});

/**
 * WHO MAY SEE THE RESULT — the counts, OSO-462 part (a)
 *
 * OSO-447 gated the identities and said in as many words that the tallies
 * stayed open. So a `staff_only` poll answered `voters: []` and then the whole
 * count, and the client drew the bars from it. `voterCount` and every option's
 * `voteCount` are now `null` under a `results` the reader has not earned —
 * the SAME arm `pollVotersVisibleTo` uses, and only that arm: an anonymous
 * poll and a non-member of a public group still get the numbers.
 */
describe("who may see the counts", () => {
  async function seedCounted(
    name: string,
    overrides: { results?: string; votersVisible?: boolean; closeAt?: string } = {},
  ) {
    const poll = await seedPoll({ postId, name, status: "open", options: ["Ja", "Nej"] });
    await admin`
      UPDATE polls SET voters_visible = ${overrides.votersVisible ?? false},
                       results = ${overrides.results ?? "always"}
       WHERE id = ${poll.id}`;
    if (overrides.closeAt != null) {
      await admin`
        UPDATE polls SET close_at = now() + ${overrides.closeAt}::interval
         WHERE id = ${poll.id}`;
    }
    return poll;
  }

  const pollOn = (res: { json: () => any }, pollId: number) =>
    res.json().data.polls.find((p: { id: number }) => p.id === pollId);
  const countsOf = (poll: any) => ({
    voterCount: poll.voterCount,
    voteCounts: poll.options.map((o: { voteCount: unknown }) => o.voteCount),
  });
  const WITHHELD = { voterCount: null, voteCounts: [null, null] };

  it("withholds a `staff_only` result from a plain voter and gives it to staff", async () => {
    await clearVotes();
    const open = await seedCounted("Kun stab ser tallene", { results: "staff_only" });
    const voted = await vote(postId, open.id, member, [open.digests[0]!]);
    expect(voted.statusCode).toBe(200);

    // The voter's own ballot is echoed back; the result is not.
    expect(countsOf(voted.json().data)).toEqual(WITHHELD);
    expect(voted.json().data.myVotes).toEqual([open.digests[0]]);
    expect(countsOf(pollOn(await get(`/api/v1/posts/${postId}`, member), open.id))).toEqual(WITHHELD);

    const staff = await createUser({ name: "Stab med tal", admin: true });
    cookies[staff.id] = await signIn(staff.id);
    // No membership: the counts take the `results` arm only, not arm 2.
    expect(countsOf(pollOn(await get(`/api/v1/posts/${postId}`, staff), open.id))).toEqual({
      voterCount: 1,
      voteCounts: [1, 0],
    });
  });

  it("holds an `on_close` result back until the poll closes, then shows it to everyone", async () => {
    await clearVotes();
    const open = await seedCounted("Tal ved lukning", { results: "on_close", closeAt: "+1 hour" });
    await vote(postId, open.id, member, [open.digests[1]!]);
    expect(countsOf(pollOn(await get(`/api/v1/posts/${postId}`, member), open.id))).toEqual(WITHHELD);
    expect(countsOf(pollOn(await get(`/api/v1/posts/${postId}`), open.id))).toEqual(WITHHELD);

    await admin`UPDATE polls SET close_at = now() - interval '1 minute' WHERE id = ${open.id}`;
    const shown = { voterCount: 1, voteCounts: [0, 1] };
    expect(countsOf(pollOn(await get(`/api/v1/posts/${postId}`, member), open.id))).toEqual(shown);
    // Signed out, on a public group: readable, and closed means closed for all.
    expect(countsOf(pollOn(await get(`/api/v1/posts/${postId}`), open.id))).toEqual(shown);
  });

  it("holds an `on_vote` result back until THIS reader has voted", async () => {
    await clearVotes();
    const open = await seedCounted("Stem for at se tal", { results: "on_vote" });
    await vote(postId, open.id, member, [open.digests[0]!]);

    expect(countsOf(pollOn(await get(`/api/v1/posts/${postId}`, stranger), open.id))).toEqual(WITHHELD);
    expect(countsOf(pollOn(await get(`/api/v1/posts/${postId}`, member), open.id))).toEqual({
      voterCount: 1,
      voteCounts: [1, 0],
    });
  });

  it("keeps the counts on an anonymous `always` poll — a count is not an identity", async () => {
    await clearVotes();
    const open = await seedCounted("Anonym, men talt", { votersVisible: false });
    await vote(postId, open.id, member, [open.digests[0]!]);

    const anon = pollOn(await get(`/api/v1/posts/${postId}`), open.id);
    expect(anon.votersVisible).toBe(false);
    expect(countsOf(anon)).toEqual({ voterCount: 1, voteCounts: [1, 0] });
    expect(anon.options.flatMap((o: { voters: unknown[] }) => o.voters)).toEqual([]);
  });

  it("withholds the same numbers from the vote response as from the card", async () => {
    await clearVotes();
    const open = await seedCounted("Samme tal", { results: "staff_only" });
    const voted = await vote(postId, open.id, member, [open.digests[0]!]);
    const card = pollOn(await get(`/api/v1/posts/${postId}`, member), open.id);
    expect(card).toEqual(voted.json().data);
    expect(card.voterCount).toBeNull();
  });
});

/**
 * OSO-1668. The group feed's token is a per-group version counter, bumped by
 * triggers on writes — and a poll crossing `close_at` writes nothing. The
 * counter's row carries the group's deadlines (`poll_closes`) so the token
 * moves the moment one passes; without it a polling feed would keep drawing
 * an open ballot that the post page already reports as closed.
 */
describe("the group feed's token and a poll that closes by the clock", () => {
  const feedState = async () => {
    const res = await get(`/api/v1/groups/${publicG.slug}/posts`, member);
    expect(res.statusCode).toBe(200);
    return res.json().meta.state as string;
  };

  it("moves when the deadline passes, with nothing written", async () => {
    const poll = await seedPoll({ postId: otherPostId, name: "Lukker straks", options: ["Ja", "Nej"] });
    await admin`UPDATE polls SET close_at = now() + interval '1500 milliseconds' WHERE id = ${poll.id}`;

    const before = await feedState();
    // Unchanged while the poll is open: the conditional read still holds.
    const again = await get(
      `/api/v1/groups/${publicG.slug}/posts?ifChanged=${encodeURIComponent(before)}`,
      member,
    );
    expect(again.json().meta.unchanged).toBe(true);

    await new Promise((r) => setTimeout(r, 1700));
    const [before1] = await admin<{ writes: string }[]>`
      SELECT version::text AS writes FROM group_feed_versions WHERE group_id = ${publicG.id}`;
    const after = await feedState();
    expect(after).not.toBe(before);
    // …and not because something was written in the meantime.
    const [after1] = await admin<{ writes: string }[]>`
      SELECT version::text AS writes FROM group_feed_versions WHERE group_id = ${publicG.id}`;
    expect(after1!.writes).toBe(before1!.writes);
  });

  /**
   * Two transactions adding timed polls to one group at once. T1 runs its
   * trigger early and holds the counter row; T2's commit-time trigger queues
   * behind it. A refresh that read the polls from a snapshot taken BEFORE that
   * wait would write T2's deadline without T1's. (This exact interleaving did
   * not lose the deadline even with the earlier single-statement refresh —
   * review reproduced it by hand — so this pins the outcome rather than
   * proving the fix; the fix is that 0166 takes the lock before it reads.)
   */
  it("keeps both deadlines when two timed polls land in one group at once", async () => {
    const url = process.env.DATABASE_ADMIN_URL!;
    const c1 = postgres(url, { max: 1, prepare: false });
    const c2 = postgres(url, { max: 1, prepare: false });
    try {
      const a = await seedPoll({ postId: otherPostId, name: "Samtidig A", options: ["Ja"] });
      const b = await seedPoll({ postId: postId, name: "Samtidig B", options: ["Ja"] });
      // From NO counter row, as for a group's first write after the migration:
      // both transactions then race to insert it.
      await admin`DELETE FROM group_feed_versions WHERE group_id = ${publicG.id}`;
      const t1 = c1.reserve();
      const r1 = await t1;
      await r1`BEGIN`;
      await r1`SET CONSTRAINTS ALL IMMEDIATE`;
      await r1`UPDATE polls SET close_at = now() + interval '1 day' WHERE id = ${a.id}`;
      // T2 commits; its deferred trigger blocks on the row T1 now holds.
      const t2 = c2.begin(async (tx) => {
        await tx`UPDATE polls SET close_at = now() + interval '2 days' WHERE id = ${b.id}`;
      });
      await new Promise((r) => setTimeout(r, 300));
      await r1`COMMIT`;
      r1.release();
      await t2;

      const [row] = await admin<{ closes: string[] }[]>`
        SELECT poll_closes::text[] AS closes FROM group_feed_versions WHERE group_id = ${publicG.id}`;
      const [exp] = await admin<{ expected: string[] }[]>`
        SELECT array_agg(pl.close_at ORDER BY pl.close_at)::text[] AS expected
          FROM polls pl JOIN posts pp ON pp.id = pl.post_id
         WHERE pp.group_id = ${publicG.id} AND pp.deleted_at IS NULL
           AND pl.close_at IS NOT NULL`;
      expect(row!.closes).toEqual(exp!.expected);
    } finally {
      await c1.end();
      await c2.end();
    }
  });

  it("moves for another member's vote", async () => {
    const poll = await seedPoll({ postId: otherPostId, name: "Stem her", options: ["Ja", "Nej"] });
    const before = await feedState();
    await admin`
      INSERT INTO poll_votes (poll_id, poll_option_id, user_id)
      SELECT ${poll.id}, o.id, ${author.id} FROM poll_options o
       WHERE o.poll_id = ${poll.id} AND o.digest = ${poll.digests[0]!}`;
    expect(await feedState()).not.toBe(before);
  });
});
