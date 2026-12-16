// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { thetaApi } from "../theta";

/**
 * OSO-1924: the browser sends back the furthest database position any answer
 * has told it, so no database copy that is behind it answers the next read.
 */

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const meta = { requestId: "req_test" };

describe("X-Theta-Position", () => {
  it("sends nothing first, then the furthest position seen, never an older one", async () => {
    const sent: (string | null)[] = [];
    const answers = ["0/A", "0/9", "1/0", "nonsense", null];
    server.use(
      http.get("*/api/v1/meta", ({ request }) => {
        sent.push(request.headers.get("X-Theta-Position"));
        const position = answers.shift();
        return HttpResponse.json(
          { data: {}, meta },
          { headers: position ? { "X-Theta-Position": position } : {} },
        );
      }),
    );

    for (let i = 0; i < 6; i++) await thetaApi.http.GET("/meta", {});

    // 0/9 after 0/A is older: kept 0/A. 1/0 is further than 0/FFFFFFFF would be.
    // A malformed or missing header changes nothing.
    expect(sent).toEqual([null, "0/A", "0/A", "1/0", "1/0", "1/0"]);
  });
});
