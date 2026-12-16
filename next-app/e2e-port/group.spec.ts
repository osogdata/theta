import { test, expect } from "@playwright/test";
import { API, dataOf, sharedApi, authPage } from "./helpers";

/**
 * The group page is the spec's chosen proving slice (§4.2), so it gets the
 * deepest UI coverage. These drive the real rendered page rather than the API,
 * because the question they answer is "does the app work against the new
 * backend", which an API assertion cannot settle.
 *
 * The one API assertion here (F-3, below) moved from `/theta/groups/{id}` to
 * `GET /api/v1/groups/{ref}` — `{ref}` is the numeric id OR the slug (D8) —
 * and with it the field names: `privacy_level` -> `privacyLevel`,
 * `member_count` -> `memberCount`, and the envelope is `{data: …}`.
 */
const PUBLIC_GROUP = { id: 44, slug: "albumklubben", name: "Albumklubben" };
const PRIVATE_MEMBER_GROUP = {
  id: 15909,
  slug: "halsnaes-groenne-nabofaellesskaber",
  name: "Halsnæs Grønne Nabofællesskaber",
};
/** Private, and the seeded account is deliberately NOT a member. */
const PRIVATE_FOREIGN_GROUP = {
  id: 9242,
  slug: "baaring-banke-groenne-nabofaellesskaber",
};

interface GroupDoc {
  id: number;
  slug: string;
  privacyLevel: "public_group" | "private_group" | "secret_group";
  memberCount: number;
  can: { readContent: boolean; createPost: boolean };
}

test("a member sees a public group's page and its posts", async ({ page }) => {
  await authPage(page);
  await page.goto(`/grupper/${PUBLIC_GROUP.slug}`);
  await page.waitForLoadState("networkidle");

  await expect(page.getByText(PUBLIC_GROUP.name).first()).toBeVisible({
    timeout: 20000,
  });
  // The group has 49 posts in the corpus, so the feed must not be empty.
  await expect(page.getByText(/Reagér|Kommenter/).first()).toBeVisible({
    timeout: 20000,
  });
});

test("a member sees a PRIVATE group they belong to", async ({ page }) => {
  await authPage(page);
  await page.goto(`/grupper/${PRIVATE_MEMBER_GROUP.slug}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(PRIVATE_MEMBER_GROUP.name).first()).toBeVisible({
    timeout: 20000,
  });
});

test("a non-member sees a private group's REAL member count (blocker F-3)", async () => {
  // F-3: member_count came back 0 for a private group seen by a non-member,
  // because the count ran inside the viewer's own RLS transaction and the
  // memberships it needed to count were invisible to that viewer.
  //
  // This is the surface where it is observable. Per spec §4.2 a private group's
  // SHELL is readable (200) while its posts are not (404), so a non-member does
  // get a memberCount back — and it must be the real one.
  //
  // The seeded account is deliberately not a member of group 9242.
  // Measured on the pre-fix build: 0.
  //
  // The assertion is "> 0", NOT a hard-coded count. Since OSO-401 the field is
  // the live active-membership count and nothing else, so this now depends on
  // group 9242 really having active rows — VERIFIED against the seeded corpus:
  // `SELECT status, count(*) FROM memberships WHERE group_id = 9242` is
  // `active | 8`, beside a 154-strong group import that no longer speaks
  // for it. Pinning 8 would fail the moment the corpus is reseeded; what F-3
  // is actually about is that the number is not RLS-zeroed.
  const request = await sharedApi();
  const res = await request.get(`${API}/groups/${PRIVATE_FOREIGN_GROUP.id}`);
  expect(
    res.status(),
    "a private group's shell is readable by a non-member",
  ).toBe(200);

  const group = await dataOf<GroupDoc>(res, "the private group's shell");
  expect(group.privacyLevel).toBe("private_group");
  expect(
    group.memberCount,
    "F-3: a non-member must see a real member count, not the RLS-zeroed one",
  ).toBeGreaterThan(0);
  // `memberCountBasis` is NOT asserted here any more. OSO-401 made it the
  // constant `"live"`, so a check on it cannot fail and guards nothing; the
  // field's deprecation is stated in the schema and pinned by the backend
  // suite. What this test still guards is the NUMBER.

  /**
   * D11, on the same document: the shell is readable and the CONTENT is not,
   * and the client is told so by one boolean instead of recomputing
   * `privacyLevel === "private_group" && !member` — the same rule in a second
   * language, in a place that cannot enforce it. The 404 below is the other
   * half of this assertion.
   */
  expect(
    group.can.readContent,
    "a non-member of a private group may see the shell and not the content",
  ).toBe(false);
});

test("the same group resolves by slug and by id (D8)", async () => {
  const request = await sharedApi();
  const bySlug = await request.get(`${API}/groups/${PUBLIC_GROUP.slug}`);
  const byId = await request.get(`${API}/groups/${PUBLIC_GROUP.id}`);
  expect(bySlug.status()).toBe(200);
  expect(byId.status()).toBe(200);

  const a = await dataOf<GroupDoc>(bySlug, "group by slug");
  const b = await dataOf<GroupDoc>(byId, "group by id");
  expect(a.id).toBe(b.id);
  expect(a.slug).toBe(b.slug);
});

test("a private group the user is not in is not reachable by slug", async ({
  page,
}) => {
  await authPage(page);
  const res = await page.goto(`/grupper/${PRIVATE_FOREIGN_GROUP.slug}`);
  await page.waitForLoadState("networkidle");

  // Whatever the frontend chooses to render, the page must not disclose the
  // group's content. A 404 page or a "not found" message are both acceptable;
  // showing its posts is not.
  const body = (await page.textContent("body")) ?? "";
  expect(
    body.includes("Reagér") && body.includes("Kommenter"),
    "a non-member must not see a private group's post actions",
  ).toBe(false);
  if (res) expect([200, 403, 404]).toContain(res.status());
});
