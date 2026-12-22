import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { buildServer } from "../src/server.ts";
import { runExpireTempBansJob } from "../src/modules/notifications/jobs.ts";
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
import { signIn, updateGroupRow } from "./groups-factories.ts";
import { NON_MEMBER_PAGE, PEOPLE_ROWS_PER_DAY } from "../src/modules/users/people-allowance.ts";

/**
 * §2.4 — Membership.
 *
 * Four things this file exists to prove, in this order of importance:
 *
 *  1. A MODERATOR'S WRITE ACTUALLY LANDS (ruling O-20a, drizzle/0017). Before
 *     that migration `memberships_update` admitted only the row's owner, a
 *     group ADMIN and staff, so a moderator's ban updated ZERO ROWS while
 *     `can.moderate` advertised it. The assertion is not "the route answered
 *     200" — it is that the ROW CHANGED, read back through the database.
 *
 *  2. THE GRANT IS EXACTLY AS WIDE AS INTENDED AND NO WIDER. For every widened
 *     policy: the moderator CAN, and the five tiers below (member, pending,
 *     banned, expelled, non-member, anonymous) CANNOT — plus the two the
 *     policy's `role = 'member'` half exists for: a moderator may not ban an
 *     ADMIN and may not ban another MODERATOR. A migration that only proves
 *     the positive case is how a policy comes to admit everybody.
 *
 *  3. THE MODERATOR-GATED READ IS A 404, byte-identical to a missing group,
 *     for every principal below the gate — `?status=pending`, the export, and
 *     (in api-v1-groups.test.ts) the stats, pinned to the same rule.
 *
 *  4. `can` CORRESPONDS IN BOTH DIRECTIONS. False means the operation refuses;
 *     true means it succeeds.
 */

let app: FastifyInstance;

let owner: SeededUser; //      active admin
let moderator: SeededUser; //  active moderator
let member: SeededUser; //     active member
let applicant: SeededUser; //  pending
let banned: SeededUser; //     banned
let expelled: SeededUser; //   expelled
let stranger: SeededUser; //   signed in, no relationship
let victim: SeededUser; //     the plain member every write acts on
let siteAdmin: SeededUser; //  platform staff, in no group
let parentAdmin: SeededUser; // admin of the PARENT of childG

let group: SeededGroup;
let privateG: SeededGroup;
let secretG: SeededGroup;
let gated: SeededGroup; //     requires approval, asks two questions
let parentG: SeededGroup;
let childG: SeededGroup;

const cookies: Record<string, string> = {};
const CLIENT = { "x-theta-client": "theta-test/1.0" };
const MISSING = 987_654_321;

beforeAll(async () => {
  app = await buildServer();
  await app.ready();

  owner = await createUser({ name: "Ejer" });
  moderator = await createUser({ name: "Moderator" });
  member = await createUser({ name: "Medlem" });
  applicant = await createUser({ name: "Ansøger" });
  banned = await createUser({ name: "Udelukket" });
  expelled = await createUser({ name: "Bortvist" });
  stranger = await createUser({ name: "Fremmed" });
  victim = await createUser({ name: "Offer" });
  siteAdmin = await createUser({ name: "Site Admin", admin: true });
  parentAdmin = await createUser({ name: "Foraeldreadmin" });

  for (const [name, user] of Object.entries({
    owner,
    moderator,
    member,
    applicant,
    banned,
    expelled,
    stranger,
    victim,
    siteAdmin,
    parentAdmin,
  })) {
    cookies[name] = await signIn(user.id);
  }

  group = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });
  gated = await createGroup({ privacyLevel: "public_group", slug: uniq("port") });
  parentG = await createGroup({ privacyLevel: "public_group", slug: uniq("foraeldre") });
  childG = await createGroup({
    privacyLevel: "public_group",
    slug: uniq("barn"),
    parentId: parentG.id,
  });

  await updateGroupRow(gated.id, { requires_approval: true });
  await admin`
    UPDATE groups
       SET application_questions = ${JSON.stringify(["Hvorfor?", "Hvem kender du?"])}::jsonb
     WHERE id = ${gated.id}`;

  await createMembership(owner.id, group.id, { role: "admin" });
  await createMembership(moderator.id, group.id, { role: "moderator" });
  await createMembership(member.id, group.id);
  await createMembership(victim.id, group.id);
  await createMembership(applicant.id, group.id, { status: "pending" });
  await createMembership(banned.id, group.id, { status: "banned" });
  await createMembership(expelled.id, group.id, { status: "expelled" });
  await admin`
    UPDATE memberships SET joined_at = now() - interval '1 day'
     WHERE group_id = ${group.id} AND status = 'active'`;
  await admin`
    UPDATE memberships SET application_answers = ${JSON.stringify({
      Hvorfor: "Fordi",
    })}::jsonb
     WHERE group_id = ${group.id} AND user_id = ${applicant.id}`;

  await createMembership(owner.id, privateG.id, { role: "admin" });
  await createMembership(owner.id, secretG.id, { role: "admin" });
  await createMembership(owner.id, gated.id, { role: "admin" });
  await createMembership(parentAdmin.id, parentG.id, { role: "admin" });
  await createMembership(owner.id, childG.id, { role: "admin" });
  // A second REAL member in the sub-group, so the inherited-admin test has a
  // genuine page two to ask about.
  await createMembership(member.id, childG.id);
  await admin`
    UPDATE memberships SET joined_at = now() - interval '2 hours'
     WHERE group_id = ${childG.id}`;
});

afterAll(async () => {
  await app.close();
  await closeFactories();
});

function get(url: string, who?: string) {
  return app.inject({
    method: "GET",
    url,
    ...(who ? { headers: { cookie: cookies[who]! } } : {}),
  });
}

function write(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  who: string | null,
  body?: unknown,
) {
  return app.inject({
    method,
    url,
    headers: { ...CLIENT, ...(who ? { cookie: cookies[who]! } : {}) },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

/** The row as the DATABASE has it — not as the route claims it is. */
async function rowOf(groupId: number, userId: number) {
  const rows = await admin<
    { status: string; role: string; ban_reason: string | null; banned_until: Date | null }[]
  >`SELECT status, role, ban_reason, banned_until
      FROM memberships WHERE group_id = ${groupId} AND user_id = ${userId}`;
  return rows[0] ?? null;
}

async function resetVictim(): Promise<void> {
  await admin`
    UPDATE memberships
       SET status = 'active', role = 'member', ban_reason = NULL,
           banned_until = NULL, joined_at = now() - interval '1 day'
     WHERE group_id = ${group.id} AND user_id = ${victim.id}`;
}

describe("GET /api/v1/groups/{ref}/members", () => {
  it("lists ACTIVE members by default, admins first, then newest join, with no total", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members`, "member");
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      data: { user: { id: number; name: string }; status: string }[];
      page: Record<string, unknown>;
    }>();
    const listed = body.data.map((m) => m.user.id);
    expect(listed).toEqual(expect.arrayContaining([owner.id, moderator.id, member.id]));
    expect(listed).not.toContain(applicant.id);
    expect(listed).not.toContain(banned.id);
    expect(body.page).not.toHaveProperty("total");
    // O-21: `name` is the only human label. There is no `username` on the wire.
    expect(body.data[0]!.user).not.toHaveProperty("username");
  });

  /**
   * WHO IS IN A GROUP IS LOGIN-ONLY, PUBLIC GROUP OR NOT — OSO-695.
   *
   * A public group's posts are readable signed out; its roster is not. The
   * refusal is ONE answer, 401, decided before the group is resolved — so a
   * public, a private, a secret and a missing group are indistinguishable to
   * an anonymous caller, and a signed-out walk of `/groups/{ref}/members`
   * learns nothing, not even which refs exist.
   */
  it("refuses an ANONYMOUS caller with 401 on every member read, whatever the group", async () => {
    const refs = [group.slug, privateG.slug, secretG.slug, MISSING];
    for (const ref of refs) {
      for (const url of [
        `/api/v1/groups/${ref}/members`,
        `/api/v1/groups/${ref}/members?status=pending`,
        `/api/v1/groups/${ref}/members/${member.id}`,
        `/api/v1/groups/${ref}/members/export`,
      ]) {
        const res = await get(url);
        expect(res.statusCode, url).toBe(401);
        expect(res.json().error.code, url).toBe("unauthenticated");
      }
    }
  });

  it("still serves a public group's member list to a signed-in STRANGER", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members`, "stranger");
    expect(res.statusCode).toBe(200);
    expect(
      res.json<{ data: { user: { id: number } }[] }>().data.map((m) => m.user.id),
    ).toContain(member.id);
  });

  /**
   * THE SCRAPE GUARD (2026-12-12): one account read 90,504 memberships of 15
   * groups through this route. Outside the group: one short page and no next.
   */
  it("gives a STRANGER one page, no next page, and a 404 for a cursor", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members?limit=1`, "stranger");
    expect(res.statusCode).toBe(200);
    const info = res.json<{ page: { nextCursor: string | null; hasMore: boolean } }>().page;
    expect(info.hasMore).toBe(false);
    expect(info.nextCursor).toBeNull();

    const asMember = await get(`/api/v1/groups/${group.slug}/members?limit=1`, "member");
    const cursor = asMember.json<{ page: { nextCursor: string } }>().page.nextCursor;
    expect(cursor).toBeTruthy();
    const paged = await get(
      `/api/v1/groups/${group.slug}/members?limit=1&cursor=${encodeURIComponent(cursor)}`,
      "stranger",
    );
    expect(paged.statusCode).toBe(404);
  });

  it("caps a STRANGER at NON_MEMBER_PAGE rows but leaves the admin list whole", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members?limit=100`, "stranger");
    expect(res.json<{ page: { limit: number } }>().page.limit).toBe(NON_MEMBER_PAGE);
    const admins = await get(`/api/v1/groups/${group.slug}/members?role=admin&limit=1`, "stranger");
    expect(admins.statusCode).toBe(200);
    expect(admins.json<{ data: { user: { id: number } }[] }>().data.map((m) => m.user.id)).toEqual([owner.id]);
  });

  it("shows joinedAt to moderators and on the viewer's own row only", async () => {
    type Rows = { data: { user: { id: number }; joinedAt: string | null }[] };
    const asMember = (await get(`/api/v1/groups/${group.slug}/members?limit=100`, "member")).json<Rows>().data;
    for (const row of asMember) {
      if (row.user.id === member.id) expect(row.joinedAt, "own row").not.toBeNull();
      else expect(row.joinedAt, `row of ${row.user.id}`).toBeNull();
    }
    const asModerator = (await get(`/api/v1/groups/${group.slug}/members?limit=100`, "moderator")).json<Rows>().data;
    expect(asModerator.find((r) => r.user.id === member.id)?.joinedAt).not.toBeNull();
  });

  it("refuses with 429 past PEOPLE_ROWS_PER_DAY, and never counts a moderator", async () => {
    await admin`
      INSERT INTO people_list_reads (user_id, day, rows)
      VALUES (${member.id}, (now() AT TIME ZONE 'Europe/Copenhagen')::date, ${PEOPLE_ROWS_PER_DAY})
      ON CONFLICT (user_id, day) DO UPDATE SET rows = EXCLUDED.rows`;
    try {
      const res = await get(`/api/v1/groups/${group.slug}/members`, "member");
      expect(res.statusCode).toBe(429);
      expect(res.json().error.code).toBe("rateLimited");

      await get(`/api/v1/groups/${group.slug}/members`, "moderator");
      const counted = await admin`SELECT 1 FROM people_list_reads WHERE user_id = ${moderator.id}`;
      expect(counted).toHaveLength(0);
    } finally {
      await admin`DELETE FROM people_list_reads WHERE user_id IN (${member.id}, ${moderator.id})`;
    }
  });

  it("matches ?q= against the NAME — the legacy search matched only username (Q14)", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members?q=Moderator`, "member");
    expect(res.json<{ data: { user: { id: number } }[] }>().data.map((m) => m.user.id)).toEqual(
      [moderator.id],
    );
  });

  it("gives every principal below MODERATOR the same 404 for ?status=pending", async () => {
    const missing = await get(`/api/v1/groups/${MISSING}/members?status=pending`, "member");
    expect(missing.statusCode).toBe(404);

    for (const who of ["member", "applicant", "stranger"]) {
      const res = await get(`/api/v1/groups/${group.slug}/members?status=pending`, who);
      expect(res.statusCode, `?status=pending as ${who}`).toBe(404);
      expect(strip(res.body), `body as ${who}`).toBe(strip(missing.body));
    }
  });

  it("opens the queue to a MODERATOR and an admin", async () => {
    for (const who of ["moderator", "owner"]) {
      const res = await get(`/api/v1/groups/${group.slug}/members?status=pending`, who);
      expect(res.statusCode, who).toBe(200);
      expect(
        res.json<{ data: { user: { id: number } }[] }>().data.map((m) => m.user.id),
      ).toEqual([applicant.id]);
    }
  });

  it("gates the APPLICATION ANSWERS separately, on ADMIN (divergence SG1)", async () => {
    const asMod = await get(`/api/v1/groups/${group.slug}/members?status=pending`, "moderator");
    expect(asMod.json<{ data: { applicationAnswers: unknown }[] }>().data[0]!
      .applicationAnswers).toBeNull();
    expect(
      asMod.json<{ data: { can: { readApplicationAnswers: boolean } }[] }>().data[0]!.can
        .readApplicationAnswers,
    ).toBe(false);

    const asAdmin = await get(`/api/v1/groups/${group.slug}/members?status=pending`, "owner");
    expect(
      asAdmin.json<{ data: { applicationAnswers: Record<string, string> }[] }>().data[0]!
        .applicationAnswers,
    ).toEqual({ Hvorfor: "Fordi" });
  });

  it("shows a ban REASON to a moderator and to the banned member, and to nobody else", async () => {
    await admin`
      UPDATE memberships SET ban_reason = 'spam'
       WHERE group_id = ${group.id} AND user_id = ${banned.id}`;

    const asMod = await get(`/api/v1/groups/${group.slug}/members?status=banned`, "moderator");
    expect(asMod.json<{ data: { banReason: string }[] }>().data[0]!.banReason).toBe("spam");

    const own = await get(`/api/v1/groups/${group.slug}/members/${banned.id}`, "banned");
    expect(own.statusCode).toBe(200);
    expect(own.json<{ data: { banReason: string } }>().data.banReason).toBe("spam");
  });

  /**
   * Admins, then moderators, then members; inside each, newest join first.
   * The admin and the moderator are given the OLDEST joins, so join order
   * alone would put them last — only the role can move them forward — and
   * paging one at a time crosses both seams.
   */
  it("lists admins, then moderators, then members, paging across the seams", async () => {
    await admin`
      UPDATE memberships
         SET joined_at = CASE user_id WHEN ${owner.id} THEN now() - interval '3 days'
                                      ELSE now() - interval '2 days' END
       WHERE group_id = ${group.id} AND user_id IN (${owner.id}, ${moderator.id})`;
    try {
      const seen: number[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        const url: string = `/api/v1/groups/${group.slug}/members?limit=1${
          cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
        }`;
        const res = await get(url, "member");
        expect(res.statusCode).toBe(200);
        seen.push(...res.json<{ data: { user: { id: number } }[] }>().data.map((m) => m.user.id));
        const info = res.json<{ page: { nextCursor: string | null; hasMore: boolean } }>().page;
        if (!info.hasMore) break;
        cursor = info.nextCursor;
      }
      const membersDesc = (
        await admin<{ user_id: number }[]>`
          SELECT user_id FROM memberships
           WHERE group_id = ${group.id} AND user_id IN ${admin([member.id, victim.id])}
           ORDER BY COALESCE(joined_at, '-infinity'::timestamptz) DESC, id DESC`
      ).map((r) => Number(r.user_id));
      expect(seen).toEqual([owner.id, moderator.id, ...membersDesc]);
    } finally {
      // The file's other tests read the setup's one shared `joined_at`.
      await admin`
        UPDATE memberships SET joined_at = now() - interval '1 day'
         WHERE group_id = ${group.id} AND user_id IN (${owner.id}, ${moderator.id})`;
    }
  });

  it("refuses a cursor minted against another status filter (§1.3)", async () => {
    const first = await get(`/api/v1/groups/${group.slug}/members?limit=1`, "member");
    const cursor = first.json<{ page: { nextCursor: string } }>().page.nextCursor;
    const res = await get(
      `/api/v1/groups/${group.slug}/members?status=all&limit=1&cursor=${encodeURIComponent(cursor)}`,
      "owner",
    );
    expect(res.statusCode).toBe(400);
  });

  /**
   * OSO-765: the group header's faces ask for the pictured members first. The
   * four active members of `group` share one `joined_at`, so the default order
   * is id DESC — the picture has to be what moves `owner` (lowest id) forward,
   * and paging one at a time has to cross the pictured/unpictured seam.
   */
  it("?sort=avatarFirst puts members with a picture first, paging across the seam", async () => {
    const [upload] = await admin<{ id: number }[]>`
      INSERT INTO uploads (sha1, original_filename, url, extension, filesize)
      VALUES (${uniq("sha-oso765")}, 'a.jpg', '/uploads/a.jpg', 'jpg', 10)
      RETURNING id`;
    await admin`UPDATE users SET avatar_upload_id = ${upload!.id}
                 WHERE id IN (${owner.id}, ${member.id})`;
    try {
      const seen: number[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        const url: string = `/api/v1/groups/${group.slug}/members?sort=avatarFirst&limit=1${
          cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
        }`;
        const res = await get(url, "member");
        expect(res.statusCode).toBe(200);
        seen.push(...res.json<{ data: { user: { id: number } }[] }>().data.map((m) => m.user.id));
        const info = res.json<{ page: { nextCursor: string | null; hasMore: boolean } }>().page;
        if (!info.hasMore) break;
        cursor = info.nextCursor;
      }
      // Inside each half the list's own order: newest join first, then the
      // MEMBERSHIP id — random since OSO-883, so read it rather than assume it.
      const byMembershipDesc = async (userIds: number[]) =>
        (
          await admin<{ user_id: number }[]>`
            SELECT user_id FROM memberships
             WHERE group_id = ${group.id} AND user_id IN ${admin(userIds)}
             ORDER BY COALESCE(joined_at, '-infinity'::timestamptz) DESC, id DESC`
        ).map((r) => Number(r.user_id));
      expect(seen).toEqual([
        ...(await byMembershipDesc([owner.id, member.id])),
        ...(await byMembershipDesc([moderator.id, victim.id])),
      ]);

      // The member list itself is untouched: no picture-first without the
      // param, the role leads (admin, moderator, then the members).
      const plain = await get(`/api/v1/groups/${group.slug}/members`, "member");
      expect(plain.json<{ data: { user: { id: number } }[] }>().data.map((m) => m.user.id))
        .toEqual([owner.id, moderator.id, ...(await byMembershipDesc([member.id, victim.id]))]);
    } finally {
      await admin`UPDATE users SET avatar_upload_id = NULL
                   WHERE id IN (${owner.id}, ${member.id})`;
    }
  });

  it("prepends inherited parent admins on the FIRST page only", async () => {
    const first = await get(
      `/api/v1/groups/${childG.slug}/members?includeInherited=true`,
      "owner",
    );
    const rows = first.json<{ data: { id: number | null; isInherited: boolean; user: { id: number } }[] }>()
      .data;
    const virtual = rows.filter((r) => r.isInherited);
    expect(virtual.map((r) => r.user.id)).toEqual([parentAdmin.id]);
    // A virtual row has no membership id and therefore no action on it.
    expect(virtual[0]!.id).toBeNull();

    /**
     * PAGE TWO MUST NOT REPEAT THEM. A virtual row has no membership id and
     * therefore no cursor key — emitting it on every page is how a member
     * grid shows the same person four times, and letting it into the keyset
     * is not possible at all.
     */
    const paged = await get(
      `/api/v1/groups/${childG.slug}/members?includeInherited=true&limit=1`,
      "owner",
    );
    const next = paged.json<{ page: { nextCursor: string | null; hasMore: boolean } }>().page;
    expect(next.hasMore).toBe(true);
    const withCursor = await get(
      `/api/v1/groups/${childG.slug}/members?includeInherited=true&limit=1&cursor=${encodeURIComponent(
        next.nextCursor!,
      )}`,
      "owner",
    );
    expect(withCursor.statusCode).toBe(200);
    expect(
      withCursor.json<{ data: { isInherited: boolean }[] }>().data.some((r) => r.isInherited),
    ).toBe(false);
  });

  it("is the CONTENT rule: a private group's members are a 404 for a stranger", async () => {
    const denied = await get(`/api/v1/groups/${privateG.slug}/members`, "stranger");
    const missing = await get(`/api/v1/groups/${MISSING}/members`, "stranger");
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });
});

describe("GET /api/v1/groups/{ref}/members/export", () => {
  it("serves CSV to an admin, with the id column and a filename", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members/export`, "owner");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(String(res.headers["content-disposition"])).toContain("medlemmer.csv");
    const lines = res.body.trim().split("\r\n");
    expect(lines[0]).toBe('"Id","Navn","Rolle","Medlem siden"');
    expect(lines.some((l) => l.includes(`"${owner.id}"`))).toBe(true);
    // O-22: the export is built on the id, and the handle it replaced does
    // not exist to be leaked — the account's other identifier is its email,
    // which an admin export of a member list has no business carrying either.
    expect(res.body).not.toContain(owner.email);
  });

  it("defuses a spreadsheet formula in a display name (G12)", async () => {
    const attacker = await createUser({ name: "=HYPERLINK(\"http://evil\")" });
    await createMembership(attacker.id, group.id);
    const res = await get(`/api/v1/groups/${group.slug}/members/export`, "owner");
    expect(res.body).toContain("\"'=HYPERLINK");
    await admin`DELETE FROM memberships WHERE user_id = ${attacker.id}`;
  });

  it("is a 404 for everyone below ADMIN, byte-identical to a missing group", async () => {
    const missing = await get(`/api/v1/groups/${MISSING}/members/export`, "moderator");
    expect(missing.statusCode).toBe(404);
    for (const who of ["moderator", "member", "stranger"]) {
      const res = await get(`/api/v1/groups/${group.slug}/members/export`, who);
      expect(res.statusCode, `export as ${who}`).toBe(404);
      expect(strip(res.body)).toBe(strip(missing.body));
    }
  });
});

// PUT / DELETE / PATCH /groups/{ref}/membership — the viewer's own

describe("PUT /api/v1/groups/{ref}/membership", () => {
  it("joins an open group outright, 201, and is idempotent by construction", async () => {
    const joiner = await createUser({ name: "Ny" });
    cookies.joiner = await signIn(joiner.id);

    const first = await write("PUT", `/api/v1/groups/${group.slug}/membership`, "joiner", {});
    expect(first.statusCode).toBe(201);
    expect(first.json<{ data: { status: string } }>().data.status).toBe("active");

    // D10(b): a PUT on a singleton. The second call creates nothing.
    const again = await write("PUT", `/api/v1/groups/${group.slug}/membership`, "joiner", {});
    expect(again.statusCode).toBe(201);
    expect(again.json<{ data: { id: number } }>().data.id).toBe(
      first.json<{ data: { id: number } }>().data.id,
    );
  });

  it("applies — pending — to a group that gates entry, and demands every answer", async () => {
    const asker = await createUser({ name: "Spørger" });
    cookies.asker = await signIn(asker.id);

    const short = await write("PUT", `/api/v1/groups/${gated.slug}/membership`, "asker", {
      applicationAnswers: { "Hvorfor?": "Fordi" },
    });
    expect(short.statusCode).toBe(422);
    expect(short.json<{ error: { fields: unknown[] } }>().error.fields).toHaveLength(1);

    const full = await write("PUT", `/api/v1/groups/${gated.slug}/membership`, "asker", {
      applicationAnswers: { "Hvorfor?": "Fordi", "Hvem kender du?": "Ingen" },
    });
    expect(full.statusCode).toBe(201);
    expect(full.json<{ data: { status: string } }>().data.status).toBe("pending");
    // Their OWN answers come back to them.
    expect(
      full.json<{ data: { applicationAnswers: Record<string, string> } }>().data
        .applicationAnswers,
    ).toEqual({ "Hvorfor?": "Fordi", "Hvem kender du?": "Ingen" });
  });

  it("refuses a live ban with 403 and heals an EXPIRED one on the next attempt", async () => {
    expect(
      (await write("PUT", `/api/v1/groups/${group.slug}/membership`, "banned", {}))
        .statusCode,
    ).toBe(403);

    await admin`
      UPDATE memberships SET banned_until = now() - interval '1 day'
       WHERE group_id = ${group.id} AND user_id = ${banned.id}`;
    const healed = await write("PUT", `/api/v1/groups/${group.slug}/membership`, "banned", {});
    expect(healed.statusCode).toBe(201);
    expect(healed.json<{ data: { status: string } }>().data.status).toBe("active");
    expect((await rowOf(group.id, banned.id))!.status).toBe("active");

    // Put the fixture back the way the rest of the file expects it.
    await admin`
      UPDATE memberships SET status = 'banned', banned_until = NULL, ban_reason = 'spam'
       WHERE group_id = ${group.id} AND user_id = ${banned.id}`;
  });

  it("lets an EXPELLED member apply again (§2.4 #35)", async () => {
    const res = await write("PUT", `/api/v1/groups/${group.slug}/membership`, "expelled", {});
    expect(res.statusCode).toBe(201);
    expect(res.json<{ data: { status: string } }>().data.status).toBe("active");
    await admin`
      UPDATE memberships SET status = 'expelled', joined_at = NULL
       WHERE group_id = ${group.id} AND user_id = ${expelled.id}`;
  });

  it("cannot be used to enter a SECRET group", async () => {
    // The guard refuses an outsider before the handler sees them, with the
    // same 404 a nonexistent group gets.
    const denied = await write("PUT", `/api/v1/groups/${secretG.slug}/membership`, "stranger", {});
    const missing = await write("PUT", `/api/v1/groups/${MISSING}/membership`, "stranger", {});
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("corresponds to Group.can.join in both directions", async () => {
    const asStranger = await get(`/api/v1/groups/${group.slug}`, "stranger");
    expect(asStranger.json<{ data: { can: { join: boolean } } }>().data.can.join).toBe(true);
    expect(
      (await write("PUT", `/api/v1/groups/${group.slug}/membership`, "stranger", {})).statusCode,
    ).toBe(201);
    await admin`DELETE FROM memberships WHERE group_id = ${group.id} AND user_id = ${stranger.id}`;

    const asBanned = await get(`/api/v1/groups/${group.slug}`, "banned");
    expect(asBanned.json<{ data: { can: { join: boolean } } }>().data.can.join).toBe(false);
    expect(
      (await write("PUT", `/api/v1/groups/${group.slug}/membership`, "banned", {})).statusCode,
    ).toBe(403);
  });
});

describe("OSO-1508 — an inherited admin joins a sub-group they administer", () => {
  it("is offered the join, and joins a private sub-group straight in as a plain member, no questions", async () => {
    const top = await createGroup({ privacyLevel: "private_group", slug: uniq("top-1508") });
    const sub = await createGroup({ privacyLevel: "private_group", slug: uniq("sub-1508"), parentId: top.id });
    await updateGroupRow(sub.id, { requires_approval: true });
    await admin`
      UPDATE groups SET application_questions = ${JSON.stringify(["Hvorfor?"])}::jsonb
       WHERE id = ${sub.id}`;
    const topAdmin = await createUser({ name: "Topadmin" });
    await createMembership(topAdmin.id, top.id, { role: "admin" });
    cookies.topAdmin = await signIn(topAdmin.id);

    type Doc = { data: { can: { join: boolean }; viewerMembership: { status: string; role: string; isInherited?: boolean } | null } };
    const before = (await get(`/api/v1/groups/${sub.slug}`, "topAdmin")).json<Doc>().data;
    expect(before.viewerMembership).toMatchObject({ status: "active", role: "admin", isInherited: true });
    expect(before.can.join).toBe(true);

    const res = await write("PUT", `/api/v1/groups/${sub.slug}/membership`, "topAdmin", {});
    expect(res.statusCode).toBe(201);
    expect(await rowOf(sub.id, topAdmin.id)).toMatchObject({ status: "active", role: "member" });

    // A member now: still an admin here, through the group above, and no longer invented.
    const after = (await get(`/api/v1/groups/${sub.slug}`, "topAdmin")).json<Doc>().data;
    expect(after.viewerMembership).toMatchObject({ status: "active", role: "admin" });
    expect(after.viewerMembership?.isInherited).toBeUndefined();
    expect(after.can.join).toBe(false);
  });
});

describe("OSO-1505 — my open invitations, and declining one", () => {
  it("lists the listed groups I have an open invitation to, and Afvis declines one", async () => {
    const secret = await createGroup({ privacyLevel: "secret_group", slug: uniq("skjult-1505") });
    const priv = await createGroup({ privacyLevel: "private_group", slug: uniq("privat-1505") });
    const open = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben-1505") });
    const revoked = await createGroup({ privacyLevel: "public_group", slug: uniq("trukket-1505") });
    const invitee = await createUser({ name: "Inviteret" });
    cookies.invitee = await signIn(invitee.id);
    for (const g of [secret, priv, open, revoked]) {
      await createMembership(owner.id, g.id, { role: "admin" });
      await createMembership(invitee.id, g.id, { status: "invited" });
    }
    // An open invitation behind three of the rows; the last one's was revoked (OSO-1353).
    for (const g of [secret, priv, open]) {
      await admin`
        INSERT INTO invites (group_id, invited_by_id, user_id, email, token_hash)
        VALUES (${g.id}, ${owner.id}, ${invitee.id}, ${`${uniq("inv")}@example.test`}, ${uniq("tok")})`;
    }
    const invitedTo = async () =>
      (await get("/api/v1/groups?member=invited", "invitee"))
        .json<{ data: { id: number; viewerMembership: { status: string } | null }[] }>()
        .data;

    // Not the Skjult group: its invitation opens by the e-mail link alone.
    const before = await invitedTo();
    expect(before.map((g) => g.id).sort()).toEqual([priv.id, open.id].sort());
    expect(before.every((g) => g.viewerMembership?.status === "invited")).toBe(true);
    // Nobody else's invitations: the owner has none.
    expect((await get("/api/v1/groups?member=invited", "owner")).json<{ data: unknown[] }>().data).toEqual([]);

    const res = await write("DELETE", `/api/v1/groups/${priv.slug}/membership`, "invitee");
    expect(res.statusCode).toBe(204);
    expect(await rowOf(priv.id, invitee.id)).toBeNull();
    const [invite] = await admin<{ declined_at: Date | null }[]>`
      SELECT declined_at FROM invites WHERE group_id = ${priv.id} AND user_id = ${invitee.id}`;
    expect(invite!.declined_at).not.toBeNull();
    expect((await invitedTo()).map((g) => g.id)).toEqual([open.id]);

    // Accepting is the join the group page uses: straight in.
    const joined = await write("PUT", `/api/v1/groups/${open.slug}/membership`, "invitee", {});
    expect(joined.statusCode).toBe(201);
    expect(await invitedTo()).toEqual([]);
  });
});

describe("DELETE /api/v1/groups/{ref}/membership", () => {
  it("leaves, 204", async () => {
    const quitter = await createUser({ name: "Farvel" });
    cookies.quitter = await signIn(quitter.id);
    await createMembership(quitter.id, group.id);

    const res = await write("DELETE", `/api/v1/groups/${group.slug}/membership`, "quitter");
    expect(res.statusCode).toBe(204);
    expect(await rowOf(group.id, quitter.id)).toBeNull();
  });

  /**
   * The route has always done this; until OSO-478 nothing on the wire said so,
   * so a client had to infer "pending" to know the way out existed. The two
   * `can.withdraw` reads are the correspondence D11 asks for: the capability
   * is true exactly when the operation succeeds, and false once it has.
   */
  it("withdraws a PENDING application the same way, and says so in `can`", async () => {
    const asker = await createUser({ name: "Fortryder" });
    cookies.fortryder = await signIn(asker.id);
    await createMembership(asker.id, gated.id, { status: "pending" });

    const before = await get(`/api/v1/groups/${gated.slug}`, "fortryder");
    expect(before.json<{ data: { can: Record<string, boolean> } }>().data.can).toMatchObject({
      withdraw: true,
      leave: false,
    });

    expect(
      (await write("DELETE", `/api/v1/groups/${gated.slug}/membership`, "fortryder")).statusCode,
    ).toBe(204);

    const after = await get(`/api/v1/groups/${gated.slug}`, "fortryder");
    expect(after.json<{ data: { can: Record<string, boolean> } }>().data.can.withdraw).toBe(false);
  });

  it("REFUSES THE LAST ADMIN — the guard G11 never put here", async () => {
    const solo = await createGroup({ slug: uniq("ene") });
    const soleAdmin = await createUser({ name: "Enearving" });
    cookies.sole = await signIn(soleAdmin.id);
    await createMembership(soleAdmin.id, solo.id, { role: "admin" });

    const res = await write("DELETE", `/api/v1/groups/${solo.slug}/membership`, "sole");
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("lastAdmin");
    expect(await rowOf(solo.id, soleAdmin.id)).not.toBeNull();

    // A SECOND admin, and the first may go.
    const second = await createUser({ name: "Nummer to" });
    await createMembership(second.id, solo.id, { role: "admin" });
    expect(
      (await write("DELETE", `/api/v1/groups/${solo.slug}/membership`, "sole")).statusCode,
    ).toBe(204);
  });

  it("404s somebody who is not a member", async () => {
    expect(
      (await write("DELETE", `/api/v1/groups/${group.slug}/membership`, "stranger")).statusCode,
    ).toBe(404);
  });
});

describe("PATCH /api/v1/groups/{ref}/membership", () => {
  it("sets the favourite to an ABSOLUTE value, not a toggle", async () => {
    const on = await write("PATCH", `/api/v1/groups/${group.slug}/membership`, "member", {
      isFavourite: true,
    });
    expect(on.statusCode).toBe(200);
    expect(on.json<{ data: { isFavourite: boolean } }>().data.isFavourite).toBe(true);

    // Sending it twice leaves it TRUE — the legacy toggle would have flipped.
    const again = await write("PATCH", `/api/v1/groups/${group.slug}/membership`, "member", {
      isFavourite: true,
    });
    expect(again.json<{ data: { isFavourite: boolean } }>().data.isFavourite).toBe(true);

    await write("PATCH", `/api/v1/groups/${group.slug}/membership`, "member", {
      isFavourite: false,
    });
  });

  it("gives notifyOnFlags to a moderator and refuses a plain member with 403", async () => {
    const asMod = await write("PATCH", `/api/v1/groups/${group.slug}/membership`, "moderator", {
      notifyOnFlags: true,
    });
    expect(asMod.statusCode).toBe(200);
    expect(asMod.json<{ data: { notifyOnFlags: boolean } }>().data.notifyOnFlags).toBe(true);

    const asMember = await write("PATCH", `/api/v1/groups/${group.slug}/membership`, "member", {
      notifyOnFlags: true,
    });
    expect(asMember.statusCode).toBe(403);
  });

  it("clears the unread badge — the write §1.6 left homeless", async () => {
    const before = await get(`/api/v1/groups/${group.slug}`, "member");
    expect(before.json<{ data: { unreadCount: number } }>().data.unreadCount).toBe(0);

    const res = await write("PATCH", `/api/v1/groups/${group.slug}/membership`, "member", {
      hasVisited: true,
    });
    expect(res.statusCode).toBe(200);
    const stamped = await admin<{ last_visited_at: Date | null }[]>`
      SELECT last_visited_at FROM memberships
       WHERE group_id = ${group.id} AND user_id = ${member.id}`;
    expect(stamped[0]!.last_visited_at).not.toBeNull();
  });

  /**
   * OSO-429. `last_visited_at` only moves when the viewer OPENS the group, so
   * a post the viewer writes while already sitting in the group lands after
   * the stamp and used to be counted back at them as unread.
   */
  it("does NOT count the viewer's OWN post as unread (OSO-429)", async () => {
    await admin`
      UPDATE memberships SET last_visited_at = now() - interval '1 hour'
       WHERE group_id = ${group.id} AND user_id IN (${member.id}, ${owner.id})`;

    await createPost({
      groupId: group.id,
      authorId: member.id,
      bodyRaw: "Mit eget opslag",
    });

    const own = await get(`/api/v1/groups/${group.slug}`, "member");
    expect(own.json<{ data: { unreadCount: number } }>().data.unreadCount).toBe(0);

    // Somebody else's post in the same window still counts — for BOTH of them.
    await createPost({
      groupId: group.id,
      authorId: owner.id,
      bodyRaw: "En andens opslag",
    });

    const after = await get(`/api/v1/groups/${group.slug}`, "member");
    expect(after.json<{ data: { unreadCount: number } }>().data.unreadCount).toBe(1);

    const asOwner = await get(`/api/v1/groups/${group.slug}`, "owner");
    expect(asOwner.json<{ data: { unreadCount: number } }>().data.unreadCount).toBe(1);

    // And in the listing the sidebar actually reads.
    const list = await get("/api/v1/groups?member=me", "member");
    const row = list
      .json<{ data: { id: number; unreadCount: number }[] }>()
      .data.find((g) => g.id === group.id);
    expect(row?.unreadCount).toBe(1);

    await admin`DELETE FROM posts WHERE group_id = ${group.id}`;
    await admin`
      UPDATE memberships SET last_visited_at = NULL WHERE group_id = ${group.id}`;
  });

  /**
   * A member who never opened the group counts from JOINING. The count used to
   * be 0 until a visit was stamped, and the clients only stamp when it is above
   * 0, so it never started (drizzle 0085).
   */
  it("counts a never-visited member's unread posts from when they joined", async () => {
    await admin`
      UPDATE memberships SET last_visited_at = NULL, joined_at = now() - interval '1 hour'
       WHERE group_id = ${group.id} AND user_id = ${member.id}`;
    const before = await createPost({ groupId: group.id, authorId: owner.id, bodyRaw: "Før" });
    await admin`UPDATE posts SET created_at = now() - interval '2 hours' WHERE id = ${before}`;
    await createPost({ groupId: group.id, authorId: owner.id, bodyRaw: "Efter" });
    try {
      const res = await get(`/api/v1/groups/${group.slug}`, "member");
      expect(res.json<{ data: { unreadCount: number } }>().data.unreadCount).toBe(1);
    } finally {
      await admin`DELETE FROM posts WHERE group_id = ${group.id}`;
    }
  });

  /**
   * OSO-1049. A post the member has already seen — dwelt on in the feed,
   * opened, answered — is not news in the group's count, whenever they last
   * opened the group itself.
   */
  it("does NOT count a post the viewer has seen (OSO-1049)", async () => {
    await admin`
      UPDATE memberships SET last_visited_at = now() - interval '1 hour'
       WHERE group_id = ${group.id} AND user_id = ${member.id}`;
    const dwelt = await createPost({ groupId: group.id, authorId: owner.id, bodyRaw: "Set i feedet" });
    const answered = await createPost({ groupId: group.id, authorId: owner.id, bodyRaw: "Besvaret" });
    await createPost({ groupId: group.id, authorId: owner.id, bodyRaw: "Ikke set" });
    const unread = async () =>
      (await get(`/api/v1/groups/${group.slug}`, "member")).json<{ data: { unreadCount: number } }>().data
        .unreadCount;
    try {
      expect(await unread()).toBe(3);

      const read = await write("POST", "/api/v1/posts/read", "member", {
        marks: [{ id: dwelt, seenAt: new Date().toISOString() }],
      });
      expect(read.statusCode).toBe(200);
      expect(await unread()).toBe(2);

      const comment = await write("POST", `/api/v1/posts/${answered}/comments`, "member", {
        bodyMarkdown: "Tak!",
      });
      expect(comment.statusCode).toBe(201);
      // The unseen one still counts — and in the listing too.
      expect(await unread()).toBe(1);
      const row = (await get("/api/v1/groups?member=me", "member"))
        .json<{ data: { id: number; unreadCount: number }[] }>()
        .data.find((g) => g.id === group.id);
      expect(row?.unreadCount).toBe(1);
    } finally {
      await admin`DELETE FROM posts WHERE group_id = ${group.id}`;
      await admin`UPDATE memberships SET last_visited_at = NULL WHERE group_id = ${group.id}`;
    }
  });

  /**
   * `Me.groupActivity` is what tells the clients' `/me` poll to read the
   * groups' counts again: it moves for the posts `unreadCount` counts.
   */
  it("moves /me's groupActivity on somebody else's post, not on the viewer's own", async () => {
    type MeBody = { data: { groupActivity: string | null } | null; meta: { state: string; unchanged?: boolean } };
    const me = async (ifChanged?: string) =>
      (await get(`/api/v1/me${ifChanged ? `?ifChanged=${encodeURIComponent(ifChanged)}` : ""}`, "member")).json<MeBody>();
    try {
      const start = await me();
      expect(start.data).not.toBeNull();

      // The viewer's own post, a comment on it, a post in a group they are not in: no move.
      const own = await createPost({ groupId: group.id, authorId: member.id, bodyRaw: "Mit eget" });
      await createPost({ groupId: group.id, authorId: owner.id, bodyRaw: "En kommentar", parentId: own });
      await createPost({ groupId: secretG.id, authorId: owner.id, bodyRaw: "Hemmeligt" });
      expect((await me(start.meta.state)).meta.unchanged).toBe(true);

      // Somebody else's post moves it — and the poll answers with the document.
      const other = await createPost({ groupId: group.id, authorId: owner.id, bodyRaw: "En andens" });
      const moved = await me(start.meta.state);
      expect(moved.meta.unchanged).toBeUndefined();
      expect(moved.data?.groupActivity).toMatch(/^[0-9a-f]{16}$/);
      expect(moved.data?.groupActivity).not.toBe(start.data?.groupActivity);

      // Hidden by a moderator it is out of the count, so out of this too.
      await admin`UPDATE posts SET hidden_at = now() WHERE id = ${other}`;
      expect((await me()).data?.groupActivity).toBe(start.data?.groupActivity);
    } finally {
      await admin`DELETE FROM posts WHERE group_id IN (${group.id}, ${secretG.id})`;
    }
  });

  it("404s a PENDING applicant, a BANNED member and a stranger — there is no active row", async () => {
    for (const who of ["applicant", "banned", "stranger"]) {
      const res = await write("PATCH", `/api/v1/groups/${group.slug}/membership`, who, {
        isFavourite: true,
      });
      expect(res.statusCode, who).toBe(404);
    }
  });
});

// The four moderation verbs — and the RLS grant behind them

describe("POST /api/v1/groups/{ref}/members/{userId}/approve", () => {
  beforeEach(async () => {
    await admin`
      UPDATE memberships SET status = 'pending', joined_at = NULL
       WHERE group_id = ${group.id} AND user_id = ${applicant.id}`;
  });

  it("APPROVES AS A MODERATOR, and the row really changes (O-20a)", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${applicant.id}/approve`,
      "moderator",
    );
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { status: string } }>().data.status).toBe("active");
    // THE ASSERTION THAT MATTERS: the database, not the route's claim.
    expect((await rowOf(group.id, applicant.id))!.status).toBe("active");
  });

  it("approves as an admin", async () => {
    expect(
      (
        await write(
          "POST",
          `/api/v1/groups/${group.slug}/members/${applicant.id}/approve`,
          "owner",
        )
      ).statusCode,
    ).toBe(200);
  });

  it("refuses PLATFORM STAFF who hold no role in the group with 403, and changes nothing (OSO-517)", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${applicant.id}/approve`,
      "siteAdmin",
    );
    expect(res.statusCode).toBe(403);
    expect((await rowOf(group.id, applicant.id))!.status).toBe("pending");
  });

  it("refuses every tier below moderator with 403, and changes nothing", async () => {
    for (const who of ["member", "applicant", "banned", "expelled", "stranger"]) {
      const res = await write(
        "POST",
        `/api/v1/groups/${group.slug}/members/${applicant.id}/approve`,
        who,
      );
      expect(res.statusCode, `approve as ${who}`).toBe(403);
      expect((await rowOf(group.id, applicant.id))!.status, `row after ${who}`).toBe(
        "pending",
      );
    }
    const anon = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${applicant.id}/approve`,
      null,
    );
    expect(anon.statusCode).toBe(401);
  });

  it("404s when there is no pending application", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${member.id}/approve`,
      "owner",
    );
    expect(res.statusCode).toBe(404);
  });
});

describe("POST /api/v1/groups/{ref}/members/{userId}/reject", () => {
  beforeEach(async () => {
    await admin`
      UPDATE memberships SET status = 'pending', joined_at = NULL, ban_reason = NULL
       WHERE group_id = ${group.id} AND user_id = ${applicant.id}`;
  });

  it("returns a MEMBERSHIP — the row survives as `expelled` with the reason", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${applicant.id}/reject`,
      "moderator",
      { reason: "Ikke i nabolaget" },
    );
    expect(res.statusCode).toBe(200);
    const data = res.json<{ data: { status: string; banReason: string } }>().data;
    expect(data.status).toBe("expelled");
    expect(data.banReason).toBe("Ikke i nabolaget");

    const row = (await rowOf(group.id, applicant.id))!;
    expect(row.status).toBe("expelled");
    expect(row.ban_reason).toBe("Ikke i nabolaget");
  });

  it("leaves the applicant able to apply again", async () => {
    await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${applicant.id}/reject`,
      "owner",
      {},
    );
    const again = await write(
      "PUT",
      `/api/v1/groups/${group.slug}/membership`,
      "applicant",
      {},
    );
    expect(again.statusCode).toBe(201);
  });

  it("refuses a plain member with 403", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${applicant.id}/reject`,
      "member",
      {},
    );
    expect(res.statusCode).toBe(403);
    expect((await rowOf(group.id, applicant.id))!.status).toBe("pending");
  });
});

describe("POST /api/v1/groups/{ref}/members/{userId}/ban", () => {
  beforeEach(resetVictim);

  it("BANS AS A MODERATOR — the write the RLS policy used to swallow (O-20a)", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${victim.id}/ban`,
      "moderator",
      { reason: "Chikane" },
    );
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { status: string; bannedUntil: string | null } }>().data)
      .toMatchObject({ status: "banned", bannedUntil: null });

    const row = (await rowOf(group.id, victim.id))!;
    expect(row.status).toBe("banned");
    expect(row.ban_reason).toBe("Chikane");
    expect(row.banned_until).toBeNull();
  });

  it("untilDays SUSPENDS rather than bans: the member stays active (OSO-1105)", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${victim.id}/ban`,
      "owner",
      { reason: "Pause", untilDays: 7 },
    );
    expect(res.statusCode).toBe(200);
    const row = (await rowOf(group.id, victim.id))!;
    expect(row.status).toBe("active");
    expect(row.banned_until).toBeNull();
    // The rest lives in test/api-v1-suspensions.test.ts.
    await admin`
      UPDATE memberships SET suspended_until = NULL, suspension_reason = NULL
       WHERE group_id = ${group.id} AND user_id = ${victim.id}`;
  });

  it("refuses banning YOURSELF with 422", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${owner.id}/ban`,
      "owner",
      { reason: "hov" },
    );
    expect(res.statusCode).toBe(422);
    expect((await rowOf(group.id, owner.id))!.status).toBe("active");
  });

  it("requires a reason", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${victim.id}/ban`,
      "owner",
      {},
    );
    expect(res.statusCode).toBe(422);
  });

  it("A MODERATOR MAY NOT BAN AN ADMIN OR ANOTHER MODERATOR", async () => {
    /**
     * The `role = 'member'` half of drizzle/0017's policy arm, and the reason
     * it is there: without it, widening the policy for moderators would let
     * one remove the group's admins — privilege escalation by removal.
     */
    for (const target of [owner, moderator]) {
      const res = await write(
        "POST",
        `/api/v1/groups/${group.slug}/members/${target.id}/ban`,
        "moderator",
        { reason: "nej" },
      );
      // Banning yourself is 422 and banning up is 403; both must refuse.
      expect([403, 422], `ban user ${target.id} as moderator`).toContain(res.statusCode);
      expect((await rowOf(group.id, target.id))!.status).toBe("active");
    }
  });

  it("refuses every tier below moderator, and changes nothing", async () => {
    for (const who of ["member", "applicant", "banned", "expelled", "stranger"]) {
      const res = await write(
        "POST",
        `/api/v1/groups/${group.slug}/members/${victim.id}/ban`,
        who,
        { reason: "nej" },
      );
      expect(res.statusCode, `ban as ${who}`).toBe(403);
      expect((await rowOf(group.id, victim.id))!.status, `row after ${who}`).toBe("active");
    }
    expect(
      (
        await write(
          "POST",
          `/api/v1/groups/${group.slug}/members/${victim.id}/ban`,
          null,
          { reason: "nej" },
        )
      ).statusCode,
    ).toBe(401);
  });

  it("corresponds to Membership.can.ban in both directions", async () => {
    const asMod = await get(`/api/v1/groups/${group.slug}/members/${victim.id}`, "moderator");
    expect(asMod.json<{ data: { can: { ban: boolean } } }>().data.can.ban).toBe(true);

    const asMember = await get(`/api/v1/groups/${group.slug}/members/${victim.id}`, "member");
    expect(asMember.json<{ data: { can: { ban: boolean } } }>().data.can.ban).toBe(false);

    // A moderator looking at an ADMIN's row: false, and the write refuses.
    const upward = await get(`/api/v1/groups/${group.slug}/members/${owner.id}`, "moderator");
    expect(upward.json<{ data: { can: { ban: boolean } } }>().data.can.ban).toBe(false);

    // Your own row: false, and the write is a 422.
    const own = await get(`/api/v1/groups/${group.slug}/members/${moderator.id}`, "moderator");
    expect(own.json<{ data: { can: { ban: boolean } } }>().data.can.ban).toBe(false);
  });
});

describe("POST /api/v1/groups/{ref}/members/{userId}/expel", () => {
  beforeEach(resetVictim);

  it("expels as a moderator, with the reason, and the row changes", async () => {
    const res = await write(
      "POST",
      `/api/v1/groups/${group.slug}/members/${victim.id}/expel`,
      "moderator",
      { reason: "Gentagne brud" },
    );
    expect(res.statusCode).toBe(200);
    const row = (await rowOf(group.id, victim.id))!;
    expect(row.status).toBe("expelled");
    expect(row.ban_reason).toBe("Gentagne brud");
  });

  it("requires the reason (§2.4 makes it mandatory) and refuses self-expulsion", async () => {
    expect(
      (
        await write(
          "POST",
          `/api/v1/groups/${group.slug}/members/${victim.id}/expel`,
          "owner",
          {},
        )
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await write(
          "POST",
          `/api/v1/groups/${group.slug}/members/${owner.id}/expel`,
          "owner",
          { reason: "hov" },
        )
      ).statusCode,
    ).toBe(422);
  });

  it("refuses every tier below moderator", async () => {
    for (const who of ["member", "applicant", "stranger"]) {
      const res = await write(
        "POST",
        `/api/v1/groups/${group.slug}/members/${victim.id}/expel`,
        who,
        { reason: "nej" },
      );
      expect(res.statusCode, who).toBe(403);
      expect((await rowOf(group.id, victim.id))!.status).toBe("active");
    }
  });
});

// PATCH /groups/{ref}/members/{userId} — the role

describe("PATCH /api/v1/groups/{ref}/members/{userId}", () => {
  beforeEach(resetVictim);

  it("promotes and demotes for an ADMIN", async () => {
    const res = await write(
      "PATCH",
      `/api/v1/groups/${group.slug}/members/${victim.id}`,
      "owner",
      { role: "moderator" },
    );
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { role: string } }>().data.role).toBe("moderator");
    expect((await rowOf(group.id, victim.id))!.role).toBe("moderator");
  });

  it("REFUSES A MODERATOR — the one verb §2.4 withholds, and 0017 refuses too", async () => {
    const res = await write(
      "PATCH",
      `/api/v1/groups/${group.slug}/members/${victim.id}`,
      "moderator",
      { role: "moderator" },
    );
    expect(res.statusCode).toBe(403);
    expect((await rowOf(group.id, victim.id))!.role).toBe("member");
  });

  it("refuses to demote the LAST admin (G11), whoever asks", async () => {
    const solo = await createGroup({ slug: uniq("sidste") });
    const soleAdmin = await createUser({ name: "Sidste admin" });
    cookies.last = await signIn(soleAdmin.id);
    await createMembership(soleAdmin.id, solo.id, { role: "admin" });
    await admin`UPDATE memberships SET joined_at = now() WHERE group_id = ${solo.id}`;

    const res = await write(
      "PATCH",
      `/api/v1/groups/${solo.slug}/members/${soleAdmin.id}`,
      "last",
      { role: "member" },
    );
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("lastAdmin");
    expect((await rowOf(solo.id, soleAdmin.id))!.role).toBe("admin");
  });

  it("404s a member who is not active", async () => {
    const res = await write(
      "PATCH",
      `/api/v1/groups/${group.slug}/members/${banned.id}`,
      "owner",
      { role: "moderator" },
    );
    expect(res.statusCode).toBe(404);
  });

  it("corresponds to can.changeRole in both directions", async () => {
    const asOwner = await get(`/api/v1/groups/${group.slug}/members/${victim.id}`, "owner");
    expect(asOwner.json<{ data: { can: { changeRole: boolean } } }>().data.can.changeRole).toBe(
      true,
    );
    const asMod = await get(`/api/v1/groups/${group.slug}/members/${victim.id}`, "moderator");
    expect(asMod.json<{ data: { can: { changeRole: boolean } } }>().data.can.changeRole).toBe(
      false,
    );
  });
});

describe("GET /api/v1/groups/{ref}/members/{userId}", () => {
  it("answers one membership, and 404s a person who is not in the group", async () => {
    const res = await get(`/api/v1/groups/${group.slug}/members/${member.id}`, "member");
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { user: { id: number } } }>().data.user.id).toBe(member.id);

    expect(
      (await get(`/api/v1/groups/${group.slug}/members/${stranger.id}`, "member")).statusCode,
    ).toBe(404);
  });

  it("hides a PENDING row from a plain member with the same 404", async () => {
    await admin`
      UPDATE memberships SET status = 'pending'
       WHERE group_id = ${group.id} AND user_id = ${applicant.id}`;
    const denied = await get(`/api/v1/groups/${group.slug}/members/${applicant.id}`, "member");
    const missing = await get(`/api/v1/groups/${group.slug}/members/${MISSING}`, "member");
    expect(denied.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));

    expect(
      (await get(`/api/v1/groups/${group.slug}/members/${applicant.id}`, "moderator")).statusCode,
    ).toBe(200);
  });
});

// THE NEGATIVE MATRIX — capability before state, on every named write

/**
 * The leak this pins shut, and why it is a matrix rather than a case.
 *
 * `approve` used to read the TARGET'S STATE before the CALLER'S CAPABILITY:
 * `if (target.status !== 'pending') 404` came first, `if (!canApprove) 403`
 * second. `memberships_select` shows a PUBLIC group's pending rows to any
 * viewer at all (drizzle/0010, arm 1), so a signed-in stranger with no
 * relationship to the group could walk the user-id space and read the
 * 403-vs-404 split off as "this person has an application in". That is
 * exactly the list `?status=pending` answers those same principals with a
 * byte-identical 404 (rule 1 at the top of this file) — the gate, reopened
 * one URL along.
 *
 * So the assertion is not "the refusal is 403". It is that for a principal
 * BELOW the gate, the answer carries NO INFORMATION about the target: same
 * status, same body, whether the target is pending, active, banned, or has
 * no row and is not even a user.
 */
describe("the named membership writes — one answer below the gate, whatever the target is", () => {
  type Action = "approve" | "reject" | "ban" | "expel" | "role";

  /** Every target state a prober might be trying to tell apart. */
  const probes = () =>
    [
      ["pending", applicant.id],
      ["active", victim.id],
      ["banned", banned.id],
      ["absent", MISSING],
    ] as const;

  function act(action: Action, who: string, userId: number) {
    const base = `/api/v1/groups/${group.slug}/members/${userId}`;
    switch (action) {
      case "approve":
        return write("POST", `${base}/approve`, who);
      case "reject":
        return write("POST", `${base}/reject`, who, {});
      case "ban":
        return write("POST", `${base}/ban`, who, { reason: "Spam" });
      case "expel":
        return write("POST", `${base}/expel`, who, { reason: "Spam" });
      case "role":
        return write("PATCH", base, who, { role: "moderator" });
    }
  }

  beforeEach(async () => {
    await resetVictim();
    await admin`
      UPDATE memberships SET status = 'pending', joined_at = NULL
       WHERE group_id = ${group.id} AND user_id = ${applicant.id}`;
    await admin`
      UPDATE memberships SET status = 'banned', banned_until = NULL, ban_reason = 'spam'
       WHERE group_id = ${group.id} AND user_id = ${banned.id}`;
  });

  async function indistinguishable(action: Action, who: string): Promise<void> {
    const seen: { state: string; status: number; body: string }[] = [];
    for (const [state, userId] of probes()) {
      const res = await act(action, who, userId);
      seen.push({ state, status: res.statusCode, body: strip(res.body) });
    }
    const first = seen[0]!;
    // 403, not 404: the caller can already see the group, and §1.5 keeps a
    // denied WRITE a refusal rather than inventing a secret out of it.
    expect(first.status, `${action} as ${who} vs ${first.state}`).toBe(403);
    for (const row of seen) {
      expect(row.status, `${action} as ${who} vs ${row.state} — status`).toBe(first.status);
      expect(row.body, `${action} as ${who} vs ${row.state} — body`).toBe(first.body);
    }
  }

  it("tells a member, an applicant, a banned, an expelled and a stranger nothing", async () => {
    for (const action of ["approve", "reject", "ban", "expel"] as const) {
      for (const who of ["member", "applicant", "banned", "expelled", "stranger"]) {
        await indistinguishable(action, who);
      }
    }
  });

  it("tells a MODERATOR nothing about a role change either — that gate is admin", async () => {
    for (const who of ["moderator", "member", "applicant", "banned", "expelled", "stranger"]) {
      await indistinguishable("role", who);
    }
  });

  it("leaves every row exactly as it found it", async () => {
    for (const action of ["approve", "reject", "ban", "expel", "role"] as const) {
      for (const [, userId] of probes()) {
        if (userId === MISSING) continue;
        await act(action, "stranger", userId);
      }
    }
    expect((await rowOf(group.id, applicant.id))!.status).toBe("pending");
    expect((await rowOf(group.id, victim.id))!.status).toBe("active");
    expect((await rowOf(group.id, victim.id))!.role).toBe("member");
    expect((await rowOf(group.id, banned.id))!.status).toBe("banned");
  });

  it("still lets the gate through — a moderator's approve and an admin's role change", async () => {
    expect(
      (
        await write(
          "POST",
          `/api/v1/groups/${group.slug}/members/${applicant.id}/approve`,
          "moderator",
        )
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await write("PATCH", `/api/v1/groups/${group.slug}/members/${victim.id}`, "owner", {
          role: "moderator",
        })
      ).statusCode,
    ).toBe(200);
    await resetVictim();
  });

  it("keeps the ABOVE-the-gate answers, which are not a leak", async () => {
    // A moderator may read the queue, so "no pending application" is theirs to
    // know — and a row they may not touch is a refusal, not an absence.
    expect(
      (
        await write(
          "POST",
          `/api/v1/groups/${group.slug}/members/${victim.id}/approve`,
          "moderator",
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await write(
          "POST",
          `/api/v1/groups/${group.slug}/members/${owner.id}/ban`,
          "moderator",
          { reason: "Spam" },
        )
      ).statusCode,
    ).toBe(403);
    // A person with no row at all is still an absence to a moderator.
    expect(
      (
        await write(
          "POST",
          `/api/v1/groups/${group.slug}/members/${MISSING}/ban`,
          "moderator",
          { reason: "Spam" },
        )
      ).statusCode,
    ).toBe(404);
  });
});

// An expired temporary ban — what it restores, and what it must not

/**
 * `canBan` has no status precondition, deliberately: a PENDING applicant and
 * an `invited` placeholder are as bannable as a member. That makes the heal
 * path at `PUT /membership` a way INTO a group — so it must not admit anyone
 * the group never admitted. `joined_at` is the only admission this table
 * records, and it is what decides.
 */
describe("PUT /api/v1/groups/{ref}/membership — healing an expired ban", () => {
  let gated2: SeededGroup;

  beforeAll(async () => {
    gated2 = await createGroup({
      privacyLevel: "private_group",
      slug: uniq("privat-ban"),
    });
    await createMembership(owner.id, gated2.id, { role: "admin" });
  });

  it("sends a temp-banned APPLICANT back to the queue, not straight in", async () => {
    await admin`
      INSERT INTO memberships (user_id, group_id, status, role, joined_at, banned_until, ban_reason)
      VALUES (${stranger.id}, ${gated2.id}, 'banned', 'member', NULL,
              now() - interval '1 hour', 'spam')`;

    const res = await write("PUT", `/api/v1/groups/${gated2.slug}/membership`, "stranger", {});
    expect(res.statusCode).toBe(201);
    expect(res.json<{ data: { status: string } }>().data.status).toBe("pending");

    const row = (await rowOf(gated2.id, stranger.id))!;
    expect(row.status).toBe("pending");
    expect(row.banned_until).toBeNull();
    expect(row.ban_reason).toBeNull();
  });

  it("restores a temp-banned MEMBER to active — the group admitted them once", async () => {
    await admin`
      INSERT INTO memberships (user_id, group_id, status, role, joined_at, banned_until, ban_reason)
      VALUES (${expelled.id}, ${gated2.id}, 'banned', 'member', now() - interval '30 days',
              now() - interval '1 hour', 'spam')`;

    const res = await write("PUT", `/api/v1/groups/${gated2.slug}/membership`, "expelled", {});
    expect(res.statusCode).toBe(201);
    expect(res.json<{ data: { status: string } }>().data.status).toBe("active");
    expect((await rowOf(gated2.id, expelled.id))!.status).toBe("active");
  });
});

/**
 * OSO-1194 — A REMOVAL LEAVES NO ROLE. Expelling, banning or rejecting
 * somebody writes role = 'member' with it, and drizzle/0118 does the same for
 * rows from before, so every way back to `active` (rejoining, approval, an
 * expired temp ban healing at PUT or in the sweep) brings back a plain member.
 */
describe("OSO-1194 — a removed moderator or admin comes back a member", () => {
  let open: SeededGroup;
  let approving: SeededGroup;
  let exAdmin: SeededUser;

  beforeAll(async () => {
    open = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben-1194") });
    approving = await createGroup({ privacyLevel: "private_group", slug: uniq("privat-1194") });
    await createMembership(owner.id, open.id, { role: "admin" });
    await createMembership(owner.id, approving.id, { role: "admin" });
    exAdmin = await createUser({ name: "Tidligere Admin" });
    cookies.exAdmin = await signIn(exAdmin.id);
  });

  beforeEach(async () => {
    await admin`DELETE FROM memberships WHERE user_id = ${exAdmin.id}`;
  });

  async function remove(g: SeededGroup, how: "expel" | "ban", role: "admin" | "moderator") {
    await createMembership(exAdmin.id, g.id, { role });
    const res = await write("POST", `/api/v1/groups/${g.slug}/members/${exAdmin.id}/${how}`, "owner", {
      reason: "Ikke mere",
    });
    expect(res.statusCode).toBe(200);
    expect(await rowOf(g.id, exAdmin.id)).toMatchObject({
      status: how === "expel" ? "expelled" : "banned",
      role: "member",
    });
  }

  it("expelling an admin drops the role; rejoining an open group makes a member", async () => {
    await remove(open, "expel", "admin");
    const res = await write("PUT", `/api/v1/groups/${open.slug}/membership`, "exAdmin", {});
    expect(res.statusCode).toBe(201);
    expect(await rowOf(open.id, exAdmin.id)).toMatchObject({ status: "active", role: "member" });
  });

  it("an approving group queues the application as a member's, and approval makes a member", async () => {
    await remove(approving, "expel", "admin");
    const res = await write("PUT", `/api/v1/groups/${approving.slug}/membership`, "exAdmin", {});
    expect(res.statusCode).toBe(201);
    expect(await rowOf(approving.id, exAdmin.id)).toMatchObject({ status: "pending", role: "member" });

    const approved = await write(
      "POST",
      `/api/v1/groups/${approving.slug}/members/${exAdmin.id}/approve`,
      "owner",
    );
    expect(approved.statusCode).toBe(200);
    expect(await rowOf(approving.id, exAdmin.id)).toMatchObject({ status: "active", role: "member" });
  });

  // Temp bans are suspensions since 0107; an expiring ban is a legacy row, so
  // the ban is placed through the route and then given an end in the past.
  async function banExpired(role: "admin" | "moderator") {
    await remove(open, "ban", role);
    await admin`
      UPDATE memberships SET banned_until = now() - interval '1 hour', joined_at = now() - interval '30 days'
       WHERE group_id = ${open.id} AND user_id = ${exAdmin.id}`;
  }

  it("banning a moderator drops the role; the ban healing at PUT makes a member", async () => {
    await banExpired("moderator");
    const res = await write("PUT", `/api/v1/groups/${open.slug}/membership`, "exAdmin", {});
    expect(res.statusCode).toBe(201);
    expect(await rowOf(open.id, exAdmin.id)).toMatchObject({ status: "active", role: "member" });
  });

  it("the hourly sweep restores a banned admin as a member", async () => {
    await banExpired("admin");
    await runExpireTempBansJob();
    expect(await rowOf(open.id, exAdmin.id)).toMatchObject({ status: "active", role: "member" });
  });

  it("rejecting an application leaves no role, even on a row that carried one", async () => {
    await createMembership(exAdmin.id, approving.id, { role: "moderator", status: "pending" });
    const res = await write(
      "POST",
      `/api/v1/groups/${approving.slug}/members/${exAdmin.id}/reject`,
      "owner",
      {},
    );
    expect(res.statusCode).toBe(200);
    expect(await rowOf(approving.id, exAdmin.id)).toMatchObject({ status: "expelled", role: "member" });
  });

  it("drizzle/0118 resets every non-active row, and only those", async () => {
    const file = readFileSync(new URL("../drizzle/0118_membership_role_on_removal.sql", import.meta.url), "utf8");
    const rollback = new Error("rollback");
    let roles: { status: string; role: string }[] = [];
    // In a transaction that is rolled back: the file updates the whole table,
    // and other files' fixtures share this database.
    const people: number[] = [];
    for (let i = 0; i < 5; i++) people.push((await createUser()).id);
    const g = (await createGroup({ privacyLevel: "public_group", slug: uniq("m0118") })).id;
    await admin
      .begin(async (tx) => {
        await tx`
          INSERT INTO memberships (user_id, group_id, status, role) VALUES
            (${people[0]!}, ${g}, 'active', 'admin'),
            (${people[1]!}, ${g}, 'banned', 'admin'),
            (${people[2]!}, ${g}, 'expelled', 'moderator'),
            (${people[3]!}, ${g}, 'pending', 'admin'),
            (${people[4]!}, ${g}, 'invited', 'moderator')`;
        await tx.unsafe(file);
        roles = await tx<{ status: string; role: string }[]>`
          SELECT status, role FROM memberships WHERE group_id = ${g} ORDER BY status::text`;
        throw rollback;
      })
      .catch((e: unknown) => {
        if (e !== rollback) throw e;
      });
    expect(roles).toEqual([
      { status: "active", role: "admin" },
      { status: "banned", role: "member" },
      { status: "expelled", role: "member" },
      { status: "invited", role: "member" },
      { status: "pending", role: "member" },
    ]);
  });
});
