import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";

/**
 * The RLS backstop on the tables 0006 added.
 *
 * `test/rls.test.ts` proves the five relations migration 0001 covered. This
 * file proves 0006, and it is written the same way on purpose: raw SQL over
 * the UNPRIVILEGED `theta_app` connection, so what is asserted is the database
 * refusing, not a repository remembering.
 *
 * Every table gets BOTH halves, because a policy that only ever refuses is an
 * outage waiting to happen:
 *
 *   NEGATIVE — the row a stranger must not see.
 *   POSITIVE — the read the product actually makes, still working.
 *
 * The two questions PR #107 answered for anonymous callers in production are
 * named in the test titles, because they are the reason this migration exists:
 * "who is in this secret group" and "what is this private group doing".
 */

const ADMIN_URL =
  process.env.DATABASE_ADMIN_URL ??
  "postgres://theta:theta@127.0.0.1:5432/theta_stage";
const APP_URL =
  process.env.DATABASE_URL ??
  "postgres://theta_app:theta_app@127.0.0.1:5432/theta_stage";

const admin = postgres(ADMIN_URL, { max: 1, prepare: false });
const app = postgres(APP_URL, { max: 1, prepare: false });

async function asViewer<T>(
  viewerId: number | null,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  return app.begin(async (tx) => {
    await tx`select set_config('app.user_id', ${viewerId == null ? "" : String(viewerId)}, true)`;
    return fn(tx);
  }) as Promise<T>;
}

// --- the cast --------------------------------------------------------------
const ALICE = 9100001; // active member+admin of the private, secret and parent groups
const MALLORY = 9100002; // member of nothing; PENDING on the private group
const STAFF = 9100003; // users.admin — a platform moderator, in no group
const CHILD_MEMBER = 9100004; // active in the SUB-group only, not in its parent
const INVITEE = 9100005; // holds the invited address, has no membership

const PUBLIC_G = 9100010;
const PRIVATE_G = 9100011;
const SECRET_G = 9100012;
const PARENT_G = 9100013;
const CHILD_G = 9100014;

const PUBLIC_EVENT = 9100100; // in the private group, is_private = false
const PRIVATE_EVENT = 9100101; // in the private group, is_private = true
const CONVO = 9100400;

beforeAll(async () => {
  await admin.begin(async (tx) => {
    await tx`DELETE FROM events WHERE id IN (${PUBLIC_EVENT}, ${PRIVATE_EVENT})`;
    await tx`DELETE FROM groups WHERE id IN (${CHILD_G}, ${PUBLIC_G}, ${PRIVATE_G}, ${SECRET_G}, ${PARENT_G})`;
    await tx`DELETE FROM conversations WHERE id = ${CONVO}`;
    await tx`DELETE FROM users WHERE id IN (${ALICE}, ${MALLORY}, ${STAFF}, ${CHILD_MEMBER}, ${INVITEE})`;

    await tx`INSERT INTO users (id, first_name, last_name, email, active, admin) VALUES
      (${ALICE},        'Cov', 'Alice',   'cov-alice@example.test',   true, false),
      (${MALLORY},      'Cov', 'Mallory', 'cov-mallory@example.test', true, false),
      (${STAFF},        'Cov', 'Staff',   'cov-staff@example.test',   true, true),
      (${CHILD_MEMBER}, 'Cov', 'Child',   'cov-child@example.test',   true, false),
      (${INVITEE},      'Cov', 'Invitee', 'cov-invitee@example.test', true, false)`;

    await tx`INSERT INTO groups (id, name, legacy_slug, privacy_level) VALUES
      (${PUBLIC_G},  'cov public',  'cov-public',  'public_group'),
      (${PRIVATE_G}, 'cov private', 'cov-private', 'private_group'),
      (${SECRET_G},  'cov secret',  'cov-secret',  'secret_group'),
      (${PARENT_G},  'cov parent',  'cov-parent',  'public_group')`;
    // A private sub-group of a public parent: the shape `affiliationContext`
    // walks when it renders the inherited-admin chip.
    await tx`INSERT INTO groups (id, name, legacy_slug, privacy_level, parent_id)
             VALUES (${CHILD_G}, 'cov child', 'cov-child', 'private_group', ${PARENT_G})`;

    await tx`INSERT INTO memberships (user_id, group_id, role, status) VALUES
      (${ALICE},        ${PRIVATE_G}, 'admin',  'active'),
      (${ALICE},        ${SECRET_G},  'admin',  'active'),
      (${ALICE},        ${PARENT_G},  'admin',  'active'),
      (${MALLORY},      ${PRIVATE_G}, 'member', 'pending'),
      (${CHILD_MEMBER}, ${CHILD_G},   'member', 'active')`;

    await tx`INSERT INTO events (id, author_id, title, starts_at, is_private) VALUES
      (${PUBLIC_EVENT},  ${ALICE}, 'cov offentlig begivenhed', now(), false),
      (${PRIVATE_EVENT}, ${ALICE}, 'cov privat begivenhed',    now(), true)`;
    await tx`INSERT INTO event_groups (event_id, group_id) VALUES
      (${PUBLIC_EVENT},  ${PRIVATE_G}),
      (${PRIVATE_EVENT}, ${PRIVATE_G})`;
    await tx`INSERT INTO event_rsvps (event_id, user_id, status)
             VALUES (${PRIVATE_EVENT}, ${ALICE}, 'going')`;

    await tx`INSERT INTO uploads (id, sha1, original_filename, url, extension, filesize)
             VALUES (${PRIVATE_EVENT}, 'covsha1', 'hemmelig.pdf', '/uploads/cov.pdf', 'pdf', 10)
             ON CONFLICT (id) DO NOTHING`;
    await tx`INSERT INTO documents (group_id, upload_id, uploaded_by_id, title)
             VALUES (${PRIVATE_G}, ${PRIVATE_EVENT}, ${ALICE}, 'cov hemmeligt dokument')`;

    await tx`INSERT INTO posts (id, container_type, container_id, group_id, author_id, body_raw, body_html)
             VALUES (${PRIVATE_EVENT}, 'group', ${PRIVATE_G}, ${PRIVATE_G}, ${ALICE}, 'privat', '<p>privat</p>')`;
    await tx`INSERT INTO moderation_flags (post_id, group_id, flagged_by_id, reason)
             VALUES (${PRIVATE_EVENT}, ${PRIVATE_G}, ${ALICE}, 'cov flag-grund')`;
    await tx`INSERT INTO moderation_words (group_id, word) VALUES (${PRIVATE_G}, 'covord')`;

    await tx`INSERT INTO conversations (id, created_by_id) VALUES (${CONVO}, ${ALICE})`;
    await tx`INSERT INTO conversation_participants (conversation_id, user_id, state)
             VALUES (${CONVO}, ${ALICE}, 'accepted')`;

    await tx`INSERT INTO invites (group_id, invited_by_id, email, token_hash)
             VALUES (${PRIVATE_G}, ${ALICE}, 'cov-invitee@example.test', 'cov-token-hash')`;

    await tx`INSERT INTO user_profiles (user_id, bio_text, mitid_cpr_hash)
             VALUES (${ALICE}, 'cov bio', 'cov-cpr-hash')
             ON CONFLICT (user_id) DO UPDATE SET bio_text = excluded.bio_text`;
  });
});

afterAll(async () => {
  await admin.begin(async (tx) => {
    await tx`DELETE FROM events WHERE id IN (${PUBLIC_EVENT}, ${PRIVATE_EVENT})`;
    await tx`DELETE FROM groups WHERE id IN (${CHILD_G}, ${PUBLIC_G}, ${PRIVATE_G}, ${SECRET_G}, ${PARENT_G})`;
    await tx`DELETE FROM conversations WHERE id = ${CONVO}`;
    await tx`DELETE FROM users WHERE id IN (${ALICE}, ${MALLORY}, ${STAFF}, ${CHILD_MEMBER}, ${INVITEE})`;
    await tx`DELETE FROM uploads WHERE id = ${PRIVATE_EVENT}`;
  });
  await admin.end();
  await app.end();
});


describe("RLS: memberships — 'who is in this secret group'", () => {
  const membersOf = (tx: postgres.TransactionSql, groupId: number) =>
    tx<{ user_id: number }[]>`
      SELECT user_id FROM memberships WHERE group_id = ${groupId} ORDER BY user_id`;

  it("tells an anonymous caller nothing about a secret group's members", async () => {
    const rows = await asViewer(null, (tx) => membersOf(tx, SECRET_G));
    expect(rows).toHaveLength(0);
  });

  it("tells a signed-in outsider nothing about a private group's members", async () => {
    const rows = await asViewer(MALLORY, (tx) => membersOf(tx, SECRET_G));
    expect(rows).toHaveLength(0);
  });

  it("still shows a PENDING applicant their OWN row, and only that one", async () => {
    // The join button reads this to say "afventer godkendelse". Losing it
    // would be the outage a too-tight policy causes.
    const rows = await asViewer(MALLORY, (tx) => membersOf(tx, PRIVATE_G));
    expect(rows.map((r) => Number(r.user_id))).toEqual([MALLORY]);
  });

  it("shows an active member the whole roster of their own group", async () => {
    const rows = await asViewer(ALICE, (tx) => membersOf(tx, PRIVATE_G));
    expect(rows.map((r) => Number(r.user_id)).sort()).toEqual(
      [ALICE, MALLORY].sort(),
    );
  });

  it("still shows platform staff any group's roster", async () => {
    // The MEMBERSHIP policy carries `OR app_is_staff()` on purpose — unlike
    // `app_can_see_group_content` — because who is in a group is not the same
    // secret as what they said in it. A policy without the arm is a
    // regression; reaching these rows still goes through audited `/admin/*`.
    const rows = await asViewer(STAFF, (tx) => membersOf(tx, SECRET_G));
    expect(rows.map((r) => Number(r.user_id))).toEqual([ALICE]);
  });

  it("still shows a SUB-group member the parent's admins (the inherited chip)", async () => {
    // groupsRepo.listInheritedAdmins reads the PARENT's memberships from the
    // context of a viewer who is only in the CHILD.
    const rows = await asViewer(CHILD_MEMBER, (tx) => membersOf(tx, PARENT_G));
    expect(rows.map((r) => Number(r.user_id))).toEqual([ALICE]);
  });
});

describe("RLS: events — 'what is this private group doing'", () => {
  const titles = (tx: postgres.TransactionSql) =>
    tx<{ title: string }[]>`
      SELECT title FROM events WHERE id IN (${PUBLIC_EVENT}, ${PRIVATE_EVENT}) ORDER BY id`;

  it("hides both of a private group's events from an anonymous caller", async () => {
    expect(await asViewer(null, titles)).toHaveLength(0);
  });

  it("hides them from a PENDING applicant", async () => {
    expect(await asViewer(MALLORY, titles)).toHaveLength(0);
  });

  it("shows an active member both", async () => {
    const rows = await asViewer(ALICE, titles);
    expect(rows.map((r) => r.title)).toEqual([
      "cov offentlig begivenhed",
      "cov privat begivenhed",
    ]);
  });

  it("hides which group is running an event (event_groups)", async () => {
    const rows = await asViewer(
      MALLORY,
      (tx) =>
        tx`SELECT group_id FROM event_groups WHERE event_id IN (${PUBLIC_EVENT}, ${PRIVATE_EVENT})`,
    );
    expect(rows).toHaveLength(0);
  });

  it("hides who is going (event_rsvps)", async () => {
    const rows = await asViewer(
      MALLORY,
      (tx) => tx`SELECT user_id FROM event_rsvps WHERE event_id = ${PRIVATE_EVENT}`,
    );
    expect(rows).toHaveLength(0);
  });

  it("lets an author read back an event that has no groups yet", async () => {
    // This is `eventsRepo.createEvent`'s `INSERT ... RETURNING id`: at that
    // instant no `event_groups` row exists, so every group-derived arm of the
    // policy is false and only `author_id = viewer` saves it.
    const rows = await asViewer(ALICE, async (tx) => {
      const inserted = await tx<{ id: string }[]>`
        INSERT INTO events (author_id, title, starts_at)
        VALUES (${ALICE}, 'cov uden gruppe', now())
        RETURNING id`;
      // Same viewer, same transaction: the DELETE proves the write policy
      // admits the author too, and leaves nothing behind.
      await tx`DELETE FROM events WHERE title = 'cov uden gruppe'`;
      return inserted;
    });
    expect(rows).toHaveLength(1);
  });
});

describe("RLS: the rest of a private group's private data", () => {
  it("hides its documents", async () => {
    const rows = await asViewer(
      MALLORY,
      (tx) => tx`SELECT title FROM documents WHERE group_id = ${PRIVATE_G}`,
    );
    expect(rows).toHaveLength(0);
    const mine = await asViewer(
      ALICE,
      (tx) => tx`SELECT title FROM documents WHERE group_id = ${PRIVATE_G}`,
    );
    expect(mine).toHaveLength(1);
  });

  it("hides its moderation flags — including who reported what", async () => {
    const rows = await asViewer(
      MALLORY,
      (tx) => tx`SELECT flagged_by_id FROM moderation_flags WHERE group_id = ${PRIVATE_G}`,
    );
    expect(rows).toHaveLength(0);
    const mine = await asViewer(
      ALICE,
      (tx) => tx`SELECT flagged_by_id FROM moderation_flags WHERE group_id = ${PRIVATE_G}`,
    );
    expect(mine).toHaveLength(1);
  });

  it("hides its moderation wordlist", async () => {
    const rows = await asViewer(
      MALLORY,
      (tx) => tx`SELECT word FROM moderation_words WHERE group_id = ${PRIVATE_G}`,
    );
    expect(rows).toHaveLength(0);
  });
});

describe("RLS: conversation_participants — who is in this DM", () => {
  it("hides the participant list from a non-participant", async () => {
    for (const viewer of [null, MALLORY]) {
      const rows = await asViewer(
        viewer,
        (tx) =>
          tx`SELECT user_id FROM conversation_participants WHERE conversation_id = ${CONVO}`,
      );
      expect(rows).toHaveLength(0);
    }
  });

  it("shows a participant their own conversation's roster", async () => {
    const rows = await asViewer(
      ALICE,
      (tx) =>
        tx`SELECT user_id FROM conversation_participants WHERE conversation_id = ${CONVO}`,
    );
    expect(rows).toHaveLength(1);
  });
});

describe("RLS: invites — the email address the invitee never gave Theta", () => {
  const invites = (tx: postgres.TransactionSql) =>
    tx<{ email: string }[]>`SELECT email FROM invites WHERE group_id = ${PRIVATE_G}`;

  it("hides an invitation from a signed-in stranger", async () => {
    expect(await asViewer(MALLORY, invites)).toHaveLength(0);
  });

  it("shows it to the group's admin", async () => {
    expect(await asViewer(ALICE, invites)).toHaveLength(1);
  });

  it("shows it to the invited ADDRESS, whose invite carries no user_id", async () => {
    expect(await asViewer(INVITEE, invites)).toHaveLength(1);
  });

  it("still admits the anonymous token flow", async () => {
    // GET /theta/invites/:token and signup-with-invite both run with no
    // viewer, and find the row by token hash. Blocking that arm would make
    // every emailed invitation a dead link.
    expect(await asViewer(null, invites)).toHaveLength(1);
  });
});

describe("RLS: user_profiles — writes only", () => {
  it("refuses to let one user overwrite another's profile", async () => {
    await expect(
      asViewer(
        MALLORY,
        (tx) =>
          tx`UPDATE user_profiles SET bio_text = 'kapret' WHERE user_id = ${ALICE} RETURNING user_id`,
      ),
    ).resolves.toHaveLength(0);

    const [row] = await admin<{ bio_text: string }[]>`
      SELECT bio_text FROM user_profiles WHERE user_id = ${ALICE}`;
    expect(row?.bio_text).toBe("cov bio");
  });

  it("refuses to let one user claim another's MitID verification", async () => {
    await expect(
      asViewer(
        MALLORY,
        (tx) =>
          tx`UPDATE user_profiles SET mitid_cpr_hash = 'kapret' WHERE user_id = ${ALICE} RETURNING user_id`,
      ),
    ).resolves.toHaveLength(0);
  });

  it("still lets the owner edit their own", async () => {
    const rows = await asViewer(
      ALICE,
      (tx) =>
        tx`UPDATE user_profiles SET bio_text = 'cov bio' WHERE user_id = ${ALICE} RETURNING user_id`,
    );
    expect(rows).toHaveLength(1);
  });

  it("keeps the profile row itself readable — it is a public page", async () => {
    // The secret on this table is a COLUMN, not a row. Asserted so nobody
    // "tightens" this into an own-rows-only policy and empties /u/:username.
    const rows = await asViewer(
      MALLORY,
      (tx) => tx`SELECT bio_text FROM user_profiles WHERE user_id = ${ALICE}`,
    );
    expect(rows).toHaveLength(1);
  });
});

describe("RLS: bookmarks — a saved post is the saver's alone (0212)", () => {
  it("hides one person's saves from another, and refuses a save in their name", async () => {
    await admin`INSERT INTO bookmarks (user_id, post_id) VALUES (${ALICE}, ${PRIVATE_EVENT})
                ON CONFLICT DO NOTHING`;
    const seen = await asViewer(MALLORY, (tx) => tx`SELECT id FROM bookmarks WHERE user_id = ${ALICE}`);
    expect(seen).toHaveLength(0);
    await expect(
      asViewer(MALLORY, (tx) => tx`INSERT INTO bookmarks (user_id, post_id) VALUES (${ALICE}, ${PRIVATE_EVENT})`),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asViewer(MALLORY, (tx) => tx`DELETE FROM bookmarks WHERE user_id = ${ALICE} RETURNING id`),
    ).resolves.toHaveLength(0);
  });

  it("still shows the owner their own", async () => {
    await admin`INSERT INTO bookmarks (user_id, post_id) VALUES (${ALICE}, ${PRIVATE_EVENT})
                ON CONFLICT DO NOTHING`;
    const rows = await asViewer(ALICE, (tx) => tx`SELECT id FROM bookmarks WHERE user_id = ${ALICE}`);
    expect(rows).toHaveLength(1);
  });
});

/**
 * The one piece of duplicated rule in 0006, pinned.
 *
 * `app_can_see_memberships` writes out the bodies of `app_is_active_member`,
 * `app_is_group_admin` and `app_is_staff` instead of calling them, because a
 * SECURITY DEFINER function cannot be inlined and each nested call costs ~25us
 * PER ROW — 5x on a 1,000-member roster, and the migration carries the
 * measurements.
 *
 * CONVENTIONS.md is explicit that a visibility rule is written once, so the
 * duplication is not left on trust. This asserts that the fast function and
 * the composition of the named helpers give the SAME ANSWER for every
 * (viewer, group) pair in the fixture — which covers public, private, secret,
 * parent and sub-group, against a member, a pending applicant, an admin, an
 * inherited admin, platform staff and anonymous.
 *
 * If this fails, the two definitions have drifted. Fix the fast one; do not
 * relax the test.
 */
describe("the fast membership predicate matches the rule it inlines", () => {
  it("agrees with the composed helpers for every viewer and every group", async () => {
    const viewers = [null, ALICE, MALLORY, STAFF, CHILD_MEMBER, INVITEE];
    const groups = [PUBLIC_G, PRIVATE_G, SECRET_G, PARENT_G, CHILD_G];

    const disagreements: string[] = [];
    const verdicts: boolean[] = [];
    for (const viewer of viewers) {
      for (const groupId of groups) {
        const [row] = await asViewer(
          viewer,
          (tx) => tx<{ fast: boolean; composed: boolean }[]>`
            SELECT
              app_can_see_memberships(${groupId}) AS fast,
              (   app_can_see_group_content(${groupId})
               OR app_is_group_admin(${groupId})
               OR app_is_staff()
               OR EXISTS (SELECT 1 FROM groups c
                          WHERE c.parent_id = ${groupId}
                            AND c.deleted_at IS NULL
                            AND app_can_see_group_content(c.id))
              ) AS composed`,
        );
        if (row) verdicts.push(row.fast);
        if (row && row.fast !== row.composed) {
          disagreements.push(
            `viewer=${viewer ?? "anon"} group=${groupId}: fast=${row.fast} composed=${row.composed}`,
          );
        }
      }
    }

    // The matrix has to actually discriminate: two predicates that both say
    // "yes" to everything agree trivially and prove nothing.
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);

    expect(
      disagreements,
      "app_can_see_memberships() inlines app_is_active_member / " +
        "app_is_group_admin / app_is_staff for speed. The two definitions have " +
        "drifted — see the measurements in drizzle/0006_membership_event_rls.sql.",
    ).toEqual([]);
  });

  /**
   * The same pin for the group-content rule, which 0006 rewrote flat because
   * `app_can_see_group_content` -> `app_is_active_member` was costing the
   * `posts` policy two un-inlinable calls per row.
   *
   * THE COMPOSED SIDE GAINED AN ARM IN 0010, and that is the G4 closure, not a
   * drift: the content rule is now "public, OR an EFFECTIVE membership", where
   * effective means an active row OR the admin a parent group's admins inherit
   * over a sub-group. The service layer has always granted that
   * (`src/modules/groups/access.ts#contentRuleAllows`); before 0010 the
   * policies did not, so a parent admin could administer a private sub-group
   * and not read it. ALICE is an admin of
   * PARENT_G and CHILD_G is its private sub-group, so this matrix discriminates
   * the change rather than agreeing with it vacuously.
   */
  it("keeps app_can_see_group_content equal to public-OR-effective-member", async () => {
    const viewers = [null, ALICE, MALLORY, STAFF, CHILD_MEMBER];
    const groups = [PUBLIC_G, PRIVATE_G, SECRET_G, PARENT_G, CHILD_G];

    const disagreements: string[] = [];
    for (const viewer of viewers) {
      for (const groupId of groups) {
        const [row] = await asViewer(
          viewer,
          (tx) => tx<{ fast: boolean; composed: boolean }[]>`
            SELECT
              app_can_see_group_content(${groupId}) AS fast,
              (EXISTS (SELECT 1 FROM groups g
                       WHERE g.id = ${groupId}
                         AND g.deleted_at IS NULL
                         AND g.privacy_level = 'public_group')
               OR app_is_effective_member(${groupId})) AS composed`,
        );
        if (row && row.fast !== row.composed) {
          disagreements.push(
            `viewer=${viewer ?? "anon"} group=${groupId}: fast=${row.fast} composed=${row.composed}`,
          );
        }
      }
    }
    expect(disagreements).toEqual([]);
  });

  /**
   * And for events: `app_event_visible` was rewritten flat, so it is pinned
   * against `src/db/visibility.ts#eventVisible`'s composition — a private
   * event needs an ACTIVE membership in one of its groups, a public one needs
   * only content access to one of them.
   */
  it("keeps app_event_visible equal to the eventVisible composition", async () => {
    const viewers = [null, ALICE, MALLORY, STAFF];
    const events: [number, boolean][] = [
      [PUBLIC_EVENT, false],
      [PRIVATE_EVENT, true],
    ];

    const disagreements: string[] = [];
    for (const viewer of viewers) {
      for (const [eventId, isPrivate] of events) {
        const [row] = await asViewer(
          viewer,
          (tx) => tx<{ fast: boolean; composed: boolean }[]>`
            SELECT
              app_event_visible(${eventId}, ${isPrivate}) AS fast,
              (CASE WHEN ${isPrivate}
                 THEN EXISTS (SELECT 1 FROM event_groups eg
                              WHERE eg.event_id = ${eventId}
                                AND app_is_active_member(eg.group_id))
                 ELSE EXISTS (SELECT 1 FROM event_groups eg
                              WHERE eg.event_id = ${eventId}
                                AND app_can_see_group_content(eg.group_id))
               END) AS composed`,
        );
        if (row && row.fast !== row.composed) {
          disagreements.push(
            `viewer=${viewer ?? "anon"} event=${eventId}: fast=${row.fast} composed=${row.composed}`,
          );
        }
      }
    }
    expect(disagreements).toEqual([]);
  });
});

describe("RLS coverage", () => {
  /**
   * The five relations the port brief mandates, plus everything 0003, 0004 and
   * 0006 added. Written as a list rather than a count so that dropping a policy
   * names the table it dropped.
   */
  const PROTECTED = [
    "bookmarks",
    "call_participants",
    "calls",
    "contact_requests",
    "contacts",
    "conversation_participants",
    "conversations",
    "custom_emojis",
    "documents",
    "event_editors",
    "event_groups",
    "event_invitees",
    "event_mutes",
    "event_rsvps",
    "events",
    "group_notification_overrides",
    "groups",
    "invites",
    "memberships",
    "messages",
    "moderation_flags",
    "moderation_words",
    "notification_preferences",
    "notifications",
    "pending_notification_emails",
    "personal_invite_links",
    "poll_options",
    "poll_votes",
    "polls",
    "post_attachments",
    "post_mutes",
    "post_reads",
    "posts",
    "reactions",
    "site_settings",
    "user_emoji_frequencies",
    "user_features",
    "user_profiles",
  ];

  it("has row-level security on every table that is supposed to have it", async () => {
    const rows = await admin<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
      ORDER BY c.relname`;
    const enabled = new Set(rows.map((r) => r.relname));
    const missing = PROTECTED.filter((t) => !enabled.has(t));
    expect(
      missing,
      "A table lost its RLS. Policies are the backstop for the class of bug " +
        "PR #107 shipped; do not drop one to make a query easier.",
    ).toEqual([]);
  });

  it("forces RLS on those tables, so the owner is filtered too", async () => {
    const rows = await admin<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND c.relrowsecurity AND NOT c.relforcerowsecurity
      ORDER BY c.relname`;
    // `user_profiles` is FORCEd too — read-open by policy, not by omission.
    expect(rows.map((r) => r.relname)).toEqual([]);
  });
});
