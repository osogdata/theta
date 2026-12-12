import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import {
  ISSUE_STATES_BATCH,
  linearClient,
  parseIssueIdentifier,
  type LinearClient,
} from "../src/modules/feedback/linear.ts";
import { SINGLE_LOOKUPS_PER_PASS, syncLinearStates } from "../src/modules/feedback/linear-sync.ts";

/**
 * THE SYNC READS LINEAR IN BATCHES
 *
 * The 15-minute sync used to ask Linear for one issue per request: 543
 * issues every quarter hour on prod (2026-12), which ran into Linear's
 * hourly request limit. These pin the batched read and the cap on the
 * one-issue fallback, so the pass cannot drift back to one request per issue.
 */

const saved = {
  key: process.env.THETA_LINEAR_API_KEY,
  team: process.env.THETA_LINEAR_TEAM_ID,
};
let realFetch: typeof fetch;
let requests: { filter: { team: { key: { eq: string } }; number: { in: number[] } }; first: number }[] = [];
let queries: string[] = [];
let respond: (variables: (typeof requests)[number]) => Response;

beforeAll(() => {
  process.env.THETA_LINEAR_API_KEY = "test-key";
  process.env.THETA_LINEAR_TEAM_ID = "team-1";
  resetConfig();
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables: (typeof requests)[number] };
    requests.push(body.variables);
    queries.push(body.query);
    return respond(body.variables);
  }) as typeof fetch;
});

afterEach(() => {
  requests = [];
  queries = [];
});

afterAll(() => {
  globalThis.fetch = realFetch;
  if (saved.key === undefined) delete process.env.THETA_LINEAR_API_KEY;
  else process.env.THETA_LINEAR_API_KEY = saved.key;
  if (saved.team === undefined) delete process.env.THETA_LINEAR_TEAM_ID;
  else process.env.THETA_LINEAR_TEAM_ID = saved.team;
  resetConfig();
});

/** Linear answering every asked-for number as an issue in `stateType`. */
function answerAll(stateType: string): (variables: (typeof requests)[number]) => Response {
  return (variables) =>
    Response.json({
      data: {
        issues: {
          nodes: variables.filter.number.in.map((n) => ({
            identifier: `${variables.filter.team.key.eq}-${n}`,
            state: { type: stateType },
          })),
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    });
}

describe("parseIssueIdentifier", () => {
  it("splits a Linear identifier into team key and number", () => {
    expect(parseIssueIdentifier("OSO-123")).toEqual({ team: "OSO", number: 123 });
    expect(parseIssueIdentifier("oso-7")).toEqual({ team: "OSO", number: 7 });
  });

  it("refuses anything else", () => {
    expect(parseIssueIdentifier("OSO-C-1")).toBeNull();
    expect(parseIssueIdentifier("3f2c9a1e-8b4d-4c2a-9f1e-2d7b6a5c4e3f")).toBeNull();
    expect(parseIssueIdentifier("")).toBeNull();
  });
});

describe("issueStates", () => {
  it("asks once per batch of numbers per team, archived issues included", async () => {
    respond = answerAll("completed");
    const identifiers = [
      ...Array.from({ length: ISSUE_STATES_BATCH + 5 }, (_, i) => `OSO-${i + 1}`),
      "ABC-1",
      "OSO-1", // a duplicate is asked for once
    ];

    const states = await linearClient().issueStates(identifiers);

    expect(requests).toHaveLength(3);
    expect(requests.map((r) => [r.filter.team.key.eq, r.filter.number.in.length])).toEqual([
      ["OSO", ISSUE_STATES_BATCH],
      ["OSO", 5],
      ["ABC", 1],
    ]);
    expect(queries.every((q) => q.includes("includeArchived: true"))).toBe(true);
    expect(states?.get("OSO-1")).toBe("completed");
    expect(states?.get("ABC-1")).toBe("completed");
    expect(states?.size).toBe(ISSUE_STATES_BATCH + 6);
  });

  it("leaves out what Linear did not answer for, and never asks for an unparseable one", async () => {
    respond = () =>
      Response.json({
        data: {
          issues: {
            nodes: [{ identifier: "OSO-1", state: { type: "started" } }],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });

    const states = await linearClient().issueStates(["OSO-1", "OSO-2", "not-an-id-x"]);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.filter.number.in).toEqual([1, 2]);
    expect([...(states ?? new Map()).entries()]).toEqual([["OSO-1", "started"]]);
  });

  it("answers null when Linear refuses, rather than a partial map", async () => {
    respond = () => Response.json({ errors: [{ message: "Rate limit exceeded" }] }, { status: 429 });
    expect(await linearClient().issueStates(["OSO-1"])).toBeNull();
  });
});

describe("syncLinearStates", () => {
  const noData = <T>(): Promise<T> => Promise.resolve(undefined as T);

  function client(input: {
    batch: Map<string, string | null> | null;
    single?: (id: string) => string | null;
    /** The name Linear answers the one-issue lookup with, when it is not the one asked. */
    rename?: (id: string) => string;
    singleCalls: string[];
  }): LinearClient {
    return {
      configured: true,
      createIssue: () => Promise.reject(new Error("unused")),
      uploadFile: async () => null,
      findIssue: async () => null,
      createComment: async () => "unused",
      issueStates: async () => input.batch,
      issueState: async (id) => {
        input.singleCalls.push(id);
        const stateType = input.single?.(id);
        return stateType === undefined || stateType === null ? null : { identifier: input.rename?.(id) ?? id, stateType };
      },
    };
  }

  it("reads found issues from the batch and asks one at a time only for the rest", async () => {
    const singleCalls: string[] = [];
    const result = await syncLinearStates({
      candidates: [
        { id: 1, linearIssueIdentifier: "OSO-1" },
        { id: 2, linearIssueIdentifier: "OSO-2" },
        { id: 3, linearIssueIdentifier: "OSO-1" },
        { id: 4, linearIssueIdentifier: "OLD-9" },
      ],
      runData: noData,
      client: client({
        batch: new Map([
          ["OSO-1", "completed"],
          ["OSO-2", "started"],
        ]),
        single: () => "canceled",
        singleCalls,
      }),
    });

    expect(singleCalls).toEqual(["OLD-9"]);
    expect(result.moved).toEqual([
      { id: 1, status: "solved" },
      { id: 3, status: "solved" },
      { id: 4, status: "ignored" },
    ]);
    expect(result.skipped).toBe(0);
  });

  it("caps the one-at-a-time lookups and skips the rest", async () => {
    const singleCalls: string[] = [];
    const candidates = Array.from({ length: SINGLE_LOOKUPS_PER_PASS + 10 }, (_, i) => ({
      id: i + 1,
      linearIssueIdentifier: `MOVED-${i + 1}`,
    }));
    const result = await syncLinearStates({
      candidates,
      runData: noData,
      client: client({ batch: new Map(), single: () => "started", singleCalls }),
    });

    expect(singleCalls).toHaveLength(SINGLE_LOOKUPS_PER_PASS);
    expect(result.skipped).toBe(10);
  });

  it("writes a moved issue's new name back, so the next pass finds it in the batch", async () => {
    const singleCalls: string[] = [];
    let wrote = 0;
    const result = await syncLinearStates({
      candidates: [{ id: 1, linearIssueIdentifier: "OSO-12" }],
      runData: async () => {
        wrote += 1;
        return undefined as never;
      },
      client: client({ batch: new Map(), single: () => "started", rename: () => "BAS-3", singleCalls }),
    });
    expect(result.renamed).toEqual([["OSO-12", "BAS-3"]]);
    expect(wrote).toBe(1);
  });

  it("does not ask for the same missing issues first every time", async () => {
    const candidates = Array.from({ length: SINGLE_LOOKUPS_PER_PASS * 4 }, (_, i) => ({
      id: i + 1,
      linearIssueIdentifier: `GONE-${i + 1}`,
    }));
    const asked = new Set<string>();
    for (let pass = 0; pass < 6; pass++) {
      const singleCalls: string[] = [];
      await syncLinearStates({ candidates, runData: noData, client: client({ batch: new Map(), singleCalls }) });
      expect(singleCalls).toHaveLength(SINGLE_LOOKUPS_PER_PASS);
      for (const id of singleCalls) asked.add(id);
    }
    // Six passes of 25 from 100, in a fixed order, would ask the same 25.
    expect(asked.size).toBeGreaterThan(SINGLE_LOOKUPS_PER_PASS);
  });

  it("asks nothing one at a time when the batch could not be read", async () => {
    const singleCalls: string[] = [];
    const result = await syncLinearStates({
      candidates: [
        { id: 1, linearIssueIdentifier: "OSO-1" },
        { id: 2, linearIssueIdentifier: "OSO-2" },
      ],
      runData: noData,
      client: client({ batch: null, singleCalls }),
    });

    expect(singleCalls).toEqual([]);
    expect(result).toEqual({ moved: [], skipped: 2, renamed: [] });
  });
});
