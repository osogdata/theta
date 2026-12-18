import { describe, expect, it } from "vitest";
import type { GroupAccessRow } from "../src/data/groups.ts";
import {
  canAdminister,
  canChangeRole,
  canModerate,
  canSuspend,
  contentRuleAllows,
  currentUserMembership,
  joinNeedsApproval,
  effectiveRole,
  groupCapabilities,
  canInvite,
} from "../src/modules/groups/access.ts";
import { slugify } from "../src/modules/groups/slug.ts";

/**
 * The permission rule, as a truth table.
 *
 * These are pure functions over ONE loaded row, which is the whole point:
 * every "may this viewer…" question in the domain is answered here, so the
 * four places the plugin answered it in cannot drift apart again.
 */
function access(overrides: Partial<GroupAccessRow> = {}): GroupAccessRow {
  return {
    groupId: 1,
    parentId: null,
    privacyLevel: "public_group",
    name: "Gruppe",
    requiresApproval: false,
    applicationQuestions: [],
    moderationMode: "flag_mode",
    documentsWhoCanUpload: "moderators_only",
    whoCanInvite: "admins",
    audience: "open",
    depth: 1,
    viewerInParent: false,
    viewerIsStaff: false,
    staffPeekUntil: null,
    status: null,
    role: null,
    parentAdmin: false,
    suspendedUntil: null,
    suspensionReason: null,
    ...overrides,
  };
}

describe("effectiveRole", () => {
  it("is null for a stranger, an applicant, a banned and an expelled member", () => {
    expect(effectiveRole(access())).toBeNull();
    for (const status of ["pending", "invited", "banned", "expelled"] as const) {
      expect(effectiveRole(access({ status, role: "admin" }))).toBeNull();
    }
  });

  it("is the member's own role when the membership is active", () => {
    expect(effectiveRole(access({ status: "active", role: "member" }))).toBe("member");
    expect(effectiveRole(access({ status: "active", role: "moderator" }))).toBe(
      "moderator",
    );
  });

  it("elevates a parent-group admin, membership or not", () => {
    expect(effectiveRole(access({ parentAdmin: true }))).toBe("admin");
    expect(
      effectiveRole(access({ status: "active", role: "member", parentAdmin: true })),
    ).toBe("admin");
  });

});

describe("canAdminister / canModerate", () => {
  it("admits admins and parent admins — and nothing that is not a role", () => {
    expect(canAdminister(access({ status: "active", role: "admin" }))).toBe(true);
    expect(canAdminister(access({ parentAdmin: true }))).toBe(true);
    expect(canAdminister(access())).toBe(false);
  });

  it("refuses moderators and ordinary members admin actions", () => {
    expect(canAdminister(access({ status: "active", role: "moderator" }))).toBe(false);
    expect(canModerate(access({ status: "active", role: "moderator" }))).toBe(true);
    expect(canModerate(access({ status: "active", role: "member" }))).toBe(false);
  });

  it("gives a banned admin nothing", () => {
    expect(canAdminister(access({ status: "banned", role: "admin" }))).toBe(false);
    expect(canModerate(access({ status: "banned", role: "admin" }))).toBe(false);
  });
});

/**
 * THE CONTENT RULE, and it used to be two functions.
 *
 * `/theta/*` had its own predicate with a platform-staff arm; `/api/v1` has
 * always asked this one, which has none. That surface is gone and so is the
 * other function (OSO-472) — these cases moved here, with the staff row
 * FLIPPED, because the flip is the interesting half: no ambient superuser
 * (§6.1 ruling 3), and the database says the same thing.
 */
describe("contentRuleAllows", () => {
  it("lets anyone read a public group", () => {
    expect(contentRuleAllows(access())).toBe(true);
  });

  it("keeps a private group from a non-member and a PENDING applicant", () => {
    expect(contentRuleAllows(access({ privacyLevel: "private_group" }))).toBe(false);
    expect(
      contentRuleAllows(access({ privacyLevel: "private_group", status: "pending" })),
    ).toBe(false);
    expect(
      contentRuleAllows(access({ privacyLevel: "secret_group", status: "invited" })),
    ).toBe(false);
  });

  it("admits an active member and an inherited parent admin", () => {
    expect(
      contentRuleAllows(access({ privacyLevel: "secret_group", status: "active" })),
    ).toBe(true);
    expect(
      contentRuleAllows(access({ privacyLevel: "private_group", parentAdmin: true })),
    ).toBe(true);
  });

  /**
   * `app_can_see_group_content` carries no `OR app_is_staff()`, so a service
   * layer that granted anyone without a role would advertise a read the
   * database refuses — 200 followed by an empty list, and an oracle for
   * whether a private group exists at a slug. The row no longer carries a
   * staff flag at all (OSO-517), so "a staff non-member" IS this row.
   */
  it("refuses anyone who was never added — no ambient superuser", () => {
    expect(contentRuleAllows(access({ privacyLevel: "private_group" }))).toBe(false);
    expect(contentRuleAllows(access({ privacyLevel: "secret_group" }))).toBe(false);
    // A PUBLIC group reads for everybody.
    expect(contentRuleAllows(access())).toBe(true);
  });
});

describe("currentUserMembership", () => {
  it("is null for anyone with no relationship at all", () => {
    expect(currentUserMembership(access())).toBeNull();
  });

  it("reports a real membership verbatim, pending included", () => {
    expect(
      currentUserMembership(access({ status: "pending", role: "member" })),
    ).toEqual({ status: "pending", role: "member" });
  });

  it("elevates the role for a parent admin and invents one when there is none", () => {
    expect(
      currentUserMembership(
        access({ status: "active", role: "member", parentAdmin: true }),
      ),
    ).toEqual({ status: "active", role: "admin" });
    // OSO-1508: and says it is invented, so the client still offers to join.
    expect(currentUserMembership(access({ parentAdmin: true }))).toEqual({
      status: "active",
      role: "admin",
      isInherited: true,
    });
  });
});

describe("joinNeedsApproval", () => {
  it("lets an inherited admin straight into a group that approves its members (OSO-1508)", () => {
    const privateGroup = { requiresApproval: true, privacyLevel: "private_group" as const };
    expect(joinNeedsApproval(privateGroup)).toBe(true);
    expect(joinNeedsApproval({ ...privateGroup, parentAdmin: false })).toBe(true);
    expect(joinNeedsApproval({ ...privateGroup, parentAdmin: true })).toBe(false);
  });
});

describe("slugify", () => {
  it("transliterates Danish letters rather than dropping them", () => {
    expect(slugify("Nørrebro Fælleshave")).toBe("noerrebro-faelleshave");
    expect(slugify("Åbne Døre")).toBe("aabne-doere");
  });

  it("strips accents, punctuation and repeated separators", () => {
    expect(slugify("Café  Bar — 2026!")).toBe("cafe-bar-2026");
  });

  it("never produces an empty slug", () => {
    expect(slugify("!!!")).toBe("gruppe");
    expect(slugify("")).toBe("gruppe");
  });
});

/**
 * What used to be tested here, and where it went.
 *
 * `memberCountFields()` — "puts BOTH numbers on the wire and never picks one
 * for the client" — tested a wire shape the contract deliberately removed.
 * `member_count` + `source_member_count` became ONE `memberCount` plus
 * `memberCountBasis` (SQ 7 / G1), precisely because shipping two numbers made
 * every label in the frontend reconcile them while `?sort=largest` reconciled
 * them differently. The assertion is retired with the shape.
 *
 * `displayMemberCount()` — "agrees with lib/memberCounts.ts on the headline
 * figure" — tested a behaviour OSO-401 then reversed: an imported group used
 * to show its imported size, and a member count in Theta is now rows in
 * `memberships`, full stop. There is no reconciliation left to unit-test, and
 * the number is pinned where it is observable — test/api-v1-groups.test.ts,
 * "counts live membership rows only", alongside the `?sort=largest` test that
 * pins the ordering half of G1 against the same figure.
 *
 * `uploadUrl()` was DELETED long before Step 4: a serialization-time CDN
 * rewrite cannot be authorized, which is exactly the hole the media endpoint
 * closes. `coverImageUrl` is `mediaUrlV1OrNull(row.coverImageId, …)` now, and
 * test/api-v1-media-urls.test.ts covers what the URL resolves to.
 */

/**
 * A site admin is not a group admin (OSO-452 → OSO-517)
 *
 * `canModerate`/`canAdminister` used to say yes to platform staff everywhere.
 * OSO-452 narrowed the ADVERTISEMENT (`can.moderate` false on a private group
 * a staff non-member could not read) and pinned the guards as unchanged;
 * OSO-517 flipped that pin: the predicates no longer know what staff is, so a
 * site admin holds in a group exactly the role they were given in it.
 *
 * `isStaff` is not a field of `GroupAccessRow` any more, so the row cannot
 * even express the old arm. What these pin is that a viewer with NO role — the
 * only shape a staff non-member can take — administers nothing, on every
 * privacy level, and that a real role or an inherited one still does.
 */
describe("groupCapabilities and the guards: no staff arm (OSO-517)", () => {
  const stranger = (overrides: Partial<GroupAccessRow> = {}) =>
    access({ status: null, role: null, parentAdmin: false, ...overrides });

  it("offers a PUBLIC group's admin surfaces to nobody without a role", () => {
    const can = groupCapabilities(stranger({ privacyLevel: "public_group" }), 99);
    expect(can.readContent).toBe(true);
    expect(can.moderate).toBe(false);
    expect(can.administer).toBe(false);
  });

  it("nor a private or secret group's", () => {
    for (const privacyLevel of ["private_group", "secret_group"] as const) {
      const can = groupCapabilities(stranger({ privacyLevel }), 99);
      expect(can.readContent, privacyLevel).toBe(false);
      expect(can.moderate, privacyLevel).toBe(false);
      expect(can.administer, privacyLevel).toBe(false);
    }
  });

  it("offers them to an actual admin, and moderation to an actual moderator", () => {
    const admin = groupCapabilities(
      access({ privacyLevel: "private_group", status: "active", role: "admin" }),
      99,
    );
    expect(admin.moderate).toBe(true);
    expect(admin.administer).toBe(true);

    const mod = groupCapabilities(
      access({ privacyLevel: "private_group", status: "active", role: "moderator" }),
      99,
    );
    expect(mod.moderate).toBe(true);
    expect(mod.administer).toBe(false);
  });

  it("leaves an INHERITED parent admin alone — no membership row, still real", () => {
    const can = groupCapabilities(
      access({ privacyLevel: "private_group", parentAdmin: true }),
      99,
    );
    expect(can.moderate).toBe(true);
    expect(can.administer).toBe(true);
  });

  it("the guards refuse a role-less viewer on every privacy level — the pin OSO-452 left flipped", () => {
    for (const privacyLevel of ["public_group", "private_group", "secret_group"] as const) {
      const row = stranger({ privacyLevel });
      expect(canModerate(row), privacyLevel).toBe(false);
      expect(canAdminister(row), privacyLevel).toBe(false);
    }
  });
});

describe("a suspension (OSO-1105)", () => {
  const until = new Date(Date.now() + 86_400_000);
  const suspended = access({
    privacyLevel: "private_group",
    status: "active",
    role: "member",
    documentsWhoCanUpload: "members",
    suspendedUntil: until,
  });

  it("withdraws taking part and nothing else", () => {
    const can = groupCapabilities(suspended, 99);
    expect(can).toMatchObject({
      readContent: true,
      leave: true,
      createPost: false,
      comment: false,
      react: false,
      uploadDocument: false,
    });
    expect(groupCapabilities({ ...suspended, suspendedUntil: null }, 99)).toMatchObject({
      createPost: true,
      comment: true,
      react: true,
      uploadDocument: true,
    });
  });

  it("is imposed on an active plain member only, and blocks a promotion", () => {
    const moderator = access({ status: "active", role: "moderator" });
    const member = { id: 1, userId: 2, role: "member" as const, status: "active", suspendedUntil: null };
    expect(canSuspend(moderator, member, 99)).toBe(true);
    expect(canSuspend(moderator, { ...member, status: "pending" }, 99)).toBe(false);

    const owner = access({ status: "active", role: "admin" });
    expect(canSuspend(owner, { ...member, role: "moderator" }, 99)).toBe(false);
    expect(canChangeRole(owner, member)).toBe(true);
    expect(canChangeRole(owner, { ...member, suspendedUntil: until })).toBe(false);
  });
});

describe("canInvite (drizzle/0177)", () => {
  const member = { status: "active" as const, role: "member" as const };
  const moderator = { status: "active" as const, role: "moderator" as const };
  const admin = { status: "active" as const, role: "admin" as const };
  const until = new Date(Date.now() + 60_000);

  it("lets every member of a public group invite, whatever the setting says", () => {
    expect(canInvite(access({ ...member, whoCanInvite: "admins" }))).toBe(true);
    expect(canInvite(access({ status: null, role: null }))).toBe(false);
    expect(canInvite(access({ status: "pending", role: "member" }))).toBe(false);
    expect(canInvite(access({ ...member, suspendedUntil: until }))).toBe(false);
  });

  it("follows the setting in a private or hidden group", () => {
    for (const privacyLevel of ["private_group", "secret_group"] as const) {
      expect(canInvite(access({ privacyLevel, ...member, whoCanInvite: "admins" }))).toBe(false);
      expect(canInvite(access({ privacyLevel, ...moderator, whoCanInvite: "admins" }))).toBe(false);
      expect(canInvite(access({ privacyLevel, ...admin, whoCanInvite: "admins" }))).toBe(true);

      expect(canInvite(access({ privacyLevel, ...member, whoCanInvite: "moderators" }))).toBe(false);
      expect(canInvite(access({ privacyLevel, ...moderator, whoCanInvite: "moderators" }))).toBe(true);

      expect(canInvite(access({ privacyLevel, ...member, whoCanInvite: "members" }))).toBe(true);
      expect(canInvite(access({ privacyLevel, ...member, whoCanInvite: "members", suspendedUntil: until }))).toBe(false);
    }
  });

  it("keeps a members-only sub-group with its admins: its invitation also joins the parents", () => {
    const sub = { parentId: 1, audience: "members_only" as const, whoCanInvite: "members" as const };
    expect(canInvite(access({ ...sub, ...member }))).toBe(false);
    expect(canInvite(access({ ...sub, ...moderator, whoCanInvite: "moderators" }))).toBe(false);
    expect(canInvite(access({ ...sub, ...admin }))).toBe(true);
    // An open sub-group follows its own setting.
    expect(canInvite(access({ ...sub, audience: "open", ...member }))).toBe(true);
  });

  it("lets a parent group's admin invite, and says so in can.invite", () => {
    const inherited = access({ privacyLevel: "private_group", parentAdmin: true });
    expect(canInvite(inherited)).toBe(true);
    expect(groupCapabilities(inherited, 7).invite).toBe(true);
    expect(groupCapabilities(access(member), null).invite).toBe(false);
  });
});
