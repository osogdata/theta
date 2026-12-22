import { expect, test } from "@playwright/test";
import {
  apiAs, createGroupViaApi, createPostViaApi, seedApi, uniqueGroupName, uniqueSuffix,
} from "./helpers";

test("the private feed renders only for members and hydrates without a second read", async ({ browser, request }) => {
  const owner = await seedApi();
  const group = await createGroupViaApi(owner, {
    name: uniqueGroupName("PrivateFeed"), privacyLevel: "private_group",
  });
  const title = `Privat opslag ${uniqueSuffix()}`;
  await createPostViaApi(owner, group.id, { title, bodyMarkdown: "Kun for medlemmer" });
  const storageState = await owner.storageState();
  const plain = await browser.newPage({ storageState, javaScriptEnabled: false });
  await plain.goto("/feed");
  await expect(plain.getByText(title, { exact: true })).toBeVisible();
  await plain.close();

  // Check the whole wire document, including the serialized RSC payload.
  const anonymous = await request.get("/feed", { maxRedirects: 0 });
  expect(anonymous.status()).toBeLessThan(400);
  expect(await anonymous.text()).not.toContain(title);
  // Copied invitations require email activation. Use an independent fixture account.
  if (process.env.E2E_OUTSIDER_EMAIL) {
    const outsider = await apiAs(process.env.E2E_OUTSIDER_EMAIL, process.env.E2E_OUTSIDER_PASSWORD);
    const response = await outsider.get("/feed", { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(await response.text()).not.toContain(title);
    await outsider.dispose();
  }

  const feed = await owner.get("/api/v1/feed?sort=newest");
  const { meta } = await feed.json();
  expect(meta.state).toBeTruthy();
  const page = await browser.newPage({ storageState });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" && /hydrat|react error #41[89]|react error #42[0-5]/i.test(msg.text())) {
      errors.push(msg.text());
    }
  });
  const reads: { url: URL; elapsed: number }[] = [];
  const start = Date.now();
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/api/v1/feed") reads.push({ url, elapsed: Date.now() - start });
  });
  await page.goto("/feed");
  await expect(page.getByText(title, { exact: true })).toBeVisible();
  await expect.poll(() => reads.length, { timeout: meta.pollAfterMs + 8000 }).toBe(1);
  expect(reads[0].elapsed).toBeGreaterThanOrEqual(meta.pollAfterMs - 250);
  expect(reads[0].url.searchParams.get("ifChanged")).toBe(meta.state);
  expect(errors).toEqual([]);
  await page.getByRole("button", { name: "Sortér opslag: Seneste opslag" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Seneste kommentarer" }).click();
  await expect.poll(() => reads.at(-1)?.url.searchParams.get("sort")).toBe("recent_comments");
  await page.close();
});
