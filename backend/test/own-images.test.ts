import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import type { Block } from "../src/lib/body-blocks.ts";
import { isOwnImageSrc, ownImagesBlocks, ownImagesHtml } from "../src/lib/own-images.ts";
import { buildServer } from "../src/server.ts";
import { randomUUID } from "node:crypto";
import { insertSealedMessages } from "./dm-crypto-helpers.ts";
import { seedEvent } from "./events-fixtures.ts";
import { admin, closeFactories, createGroup, createMembership, createPost, createUser, uniq } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * OSO-2213 — a picture in a body is shown only from Theta's own media; any
 * other is a link. The write-time half is in markdown.test.ts; this is the
 * rule itself and the read-time pass every serializer runs over a stored body.
 */

const saved = {
  UPLOADS_PUBLIC_BASE_URL: process.env.UPLOADS_PUBLIC_BASE_URL,
  OWN_IMAGE_LEGACY_ORIGINS: process.env.OWN_IMAGE_LEGACY_ORIGINS,
};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetConfig();
});

describe("isOwnImageSrc", () => {
  it("takes Theta's media paths, relative or on its own origin", () => {
    const own = config().frontendUrl;
    for (const src of [
      "/api/v1/media/9/full",
      "/api/v1/media/9/emoji?exp=1&sig=x",
      "/theta/media/9",
      "/uploads/default/original/1X/abc.png",
      `${own}/uploads/default/original/1X/abc.png`,
    ]) {
      expect(isOwnImageSrc(src), src).toBe(true);
    }
  });

  it("refuses a same-origin path that is not media, however it is spelled", () => {
    const own = config().frontendUrl;
    for (const src of [
      "/api/v1/me/verifications/1/start",
      "/api/v1/link-previews/image?url=https%3A%2F%2Fandet.example%2Fk.png&sig=x",
      `${own}/api/v1/link-previews/image?url=x&sig=y`,
      "/uploads/../api/v1/me/verifications/1/start",
      "/uploads/%2e%2e/api/v1/me/verifications/1/start",
      "/grupper/haven",
      "kort.png",
    ]) {
      expect(isOwnImageSrc(src), src).toBe(false);
    }
  });

  it("refuses every other host, and lookalikes of ours", () => {
    const own = config().frontendUrl;
    for (const src of [
      "https://andet.example/uploads/k.png",
      "//andet.example/uploads/k.png",
      "/\\andet.example/uploads/k.png",
      "/\t/andet.example/uploads/k.png",
      `${own}.andet.example/uploads/k.png`,
      `${own}@andet.example/uploads/k.png`,
      "data:image/png;base64,AAAA",
      // A URL parser reads one slash as two for http(s): only `//` counts.
      `${own.replace("//", "/")}/api/v1/media/1`,
      "https:/api/v1/media/1",
    ]) {
      expect(isOwnImageSrc(src), src).toBe(false);
    }
  });

  it("refuses at boot an older origin that is not an absolute http(s) origin", () => {
    for (const bad of ["theta.dk", "https://gammel.example.org/uploads", "ftp://gammel.example.org"]) {
      process.env.OWN_IMAGE_LEGACY_ORIGINS = bad;
      resetConfig();
      expect(() => config(), bad).toThrow(/OWN_IMAGE_LEGACY_ORIGINS/);
    }
  });

  it("takes the upload CDN, under its prefix, and the configured older origins' media paths", () => {
    process.env.UPLOADS_PUBLIC_BASE_URL = "https://cdn.example.org/theta/";
    process.env.OWN_IMAGE_LEGACY_ORIGINS = "https://gammel.example.org";
    resetConfig();
    expect(isOwnImageSrc("https://cdn.example.org/theta/original/1X/a.png")).toBe(true);
    expect(isOwnImageSrc("https://cdn.example.org/andet/a.png")).toBe(false);
    expect(isOwnImageSrc("https://gammel.example.org/uploads/default/original/1X/a.png")).toBe(true);
    expect(isOwnImageSrc("https://gammel.example.org/admin")).toBe(false);
  });
});

describe("ownImagesHtml — a body stored before the write-time rule", () => {
  it("leaves a body without pictures, or with only ours, as it is", () => {
    const plain = "<p>Hej</p>";
    expect(ownImagesHtml(plain)).toBe(plain);
    const ours = '<p><img src="/api/v1/media/9/emoji?exp=1&sig=x" class="theta-emoji" alt=":sol:"></p>';
    expect(ownImagesHtml(ours)).toBe(ours);
    expect(ownImagesHtml(null)).toBeNull();
  });

  it("turns any other picture into the write-time link, its alt text or its address as the words", () => {
    expect(ownImagesHtml('<p><IMG src="https://andet.example/k.png" alt="kortet"></p>')).toBe(
      '<p><a href="https://andet.example/k.png" rel="nofollow ugc noopener" target="_blank">kortet</a></p>',
    );
    expect(ownImagesHtml('<img src="https://andet.example/k.png?a=1&amp;b=2" alt="">')).toBe(
      '<a href="https://andet.example/k.png?a=1&amp;b=2" rel="nofollow ugc noopener" target="_blank">https://andet.example/k.png?a=1&amp;b=2</a>',
    );
    expect(ownImagesHtml('<img src="/api/v1/me/verifications/1/start" alt="x">')).toBe(
      '<a href="/api/v1/me/verifications/1/start">x</a>',
    );
  });

  it("inside a link, in a poll option, or with no usable address: only the words", () => {
    expect(ownImagesHtml('<a href="https://x.dk"><img src="https://andet.example/k.png" alt="k"></a>')).toBe(
      '<a href="https://x.dk">k</a>',
    );
    expect(ownImagesHtml('Ja <img src="https://andet.example/k.png" alt="kortet">', { words: true })).toBe("Ja kortet");
    expect(ownImagesHtml('<img src="&sol;&sol;andet.example/k.png" alt="k">')).toBe("k");
    expect(ownImagesHtml("<img src='https://andet.example/k.png' alt=\"k\">")).toBe("k");
  });

  it("drops a srcset from a picture it keeps", () => {
    expect(ownImagesHtml('<img src="/uploads/a.png" srcset="https://andet.example/a.png 2x" alt="a">')).toBe(
      '<img src="/uploads/a.png" alt="a">',
    );
  });
});

describe("ownImagesBlocks", () => {
  it("an image block not ours is a paragraph holding its link", () => {
    const blocks: Block[] = [
      { type: "image", src: "/uploads/a.png", alt: "a" },
      { type: "image", src: "https://andet.example/k.png", alt: "kortet" },
      { type: "list", ordered: false, items: [[{ type: "image", src: "https://andet.example/l.png", alt: "", href: "https://x.dk" }]] },
    ];
    expect(ownImagesBlocks(blocks)).toEqual([
      { type: "image", src: "/uploads/a.png", alt: "a" },
      { type: "paragraph", content: [{ type: "link", href: "https://andet.example/k.png", content: [{ type: "text", text: "kortet" }] }] },
      {
        type: "list",
        ordered: false,
        items: [[{ type: "paragraph", content: [{ type: "link", href: "https://x.dk", content: [{ type: "text", text: "https://andet.example/l.png" }] }] }]],
      },
    ]);
  });

  it("an unchanged body comes back as the same object", () => {
    const blocks: Block[] = [{ type: "paragraph", content: [{ type: "text", text: "Hej" }] }];
    expect(ownImagesBlocks(blocks)).toBe(blocks);
    const ours: Block[] = [{ type: "image", src: "/uploads/a.png", alt: "a" }];
    expect(ownImagesBlocks(ours)).toBe(ours);
    expect(ownImagesBlocks(null)).toBeNull();
  });

  it("a picture with no words and no address to link leaves no block", () => {
    const blocks = [
      { type: "paragraph", content: [{ type: "text", text: "Hej" }] },
      { type: "image", src: "data:image/png;base64,AAAA", alt: "" },
    ] as Block[];
    expect(ownImagesBlocks(blocks)).toEqual([{ type: "paragraph", content: [{ type: "text", text: "Hej" }] }]);
  });
});

describe("the API serves a stored body with only our own pictures", () => {
  const FOREIGN = '<p>Se <img src="https://andet.example/k.png" alt="kortet"></p>';
  const LINK = '<a href="https://andet.example/k.png" rel="nofollow ugc noopener" target="_blank">kortet</a>';
  const BLOCKS = [{ type: "image", src: "https://andet.example/k.png", alt: "kortet" }];
  const LINK_BLOCKS = [
    { type: "paragraph", content: [{ type: "link", href: "https://andet.example/k.png", content: [{ type: "text", text: "kortet" }] }] },
  ];
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await closeFactories();
  });

  async function get<T>(url: string, userId: number): Promise<T> {
    const res = await app.inject({
      method: "GET",
      url,
      headers: { cookie: await signIn(userId), "x-theta-client": "theta-test/1.0" },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ data: T }>().data;
  }

  async function storedPost(authorId: number): Promise<number> {
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("billeder") });
    await createMembership(authorId, group.id);
    const id = await createPost({ groupId: group.id, authorId, bodyRaw: "x", bodyHtml: FOREIGN });
    await admin`UPDATE posts SET body_blocks = ${admin.json(BLOCKS)} WHERE id = ${id}`;
    return id;
  }

  it("a post", async () => {
    const author = await createUser({ name: "Anna Holm" });
    const post = await get<{ bodyHtml: string; bodyBlocks: unknown }>(`/api/v1/posts/${await storedPost(author.id)}`, author.id);
    expect(post.bodyHtml).toBe(`<p>Se ${LINK}</p>`);
    expect(post.bodyBlocks).toEqual(LINK_BLOCKS);
  });

  it("a message", async () => {
    const [anna, bo] = [await createUser({ name: "Anna Holm" }), await createUser({ name: "Bo Berg" })];
    const [conv] = await admin<{ id: number }[]>`
      INSERT INTO conversations (created_by_id) VALUES (${anna.id}) RETURNING id`;
    const conversationId = Number(conv!.id);
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${conversationId}, ${anna.id}, 'accepted'), (${conversationId}, ${bo.id}, 'accepted')`;
    await insertSealedMessages(conversationId, [{ seq: 1, authorId: anna.id, bodyRaw: "x", bodyHtml: FOREIGN }]);
    const messages = await get<{ bodyHtml: string }[]>(`/api/v1/conversations/${conversationId}/messages`, bo.id);
    expect(messages.map((m) => m.bodyHtml)).toEqual([`<p>Se ${LINK}</p>`]);
  });

  it("an event's description and its FAQ answers", async () => {
    const author = await createUser({ name: "Anna Holm" });
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("begivenhed") });
    await createMembership(author.id, group.id);
    const { id } = await seedEvent({ authorId: author.id, groupIds: [group.id] });
    await admin`
      UPDATE events SET description = 'x', description_html = ${FOREIGN},
        description_blocks = ${admin.json(BLOCKS)},
        faq = ${admin.json([{ question: "Hvor?", answer: "x", answerHtml: FOREIGN, answerBlocks: BLOCKS }])}
      WHERE id = ${id}`;
    const event = await get<{
      descriptionHtml: string;
      descriptionBlocks: unknown;
      faq: { answerHtml: string; answerBlocks: unknown }[];
    }>(`/api/v1/events/${id}`, author.id);
    expect(event.descriptionHtml).toBe(`<p>Se ${LINK}</p>`);
    expect(event.descriptionBlocks).toEqual(LINK_BLOCKS);
    expect(event.faq.map((f) => f.answerHtml)).toEqual([`<p>Se ${LINK}</p>`]);
    expect(event.faq.map((f) => f.answerBlocks)).toEqual([LINK_BLOCKS]);
  });

  it("a content report's snapshot", async () => {
    const author = await createUser({ name: "Anna Holm" });
    const reporter = await createUser({ name: "Bo Berg" });
    const staff = await createUser({ name: "Staff Sigrid", admin: true });
    const postId = await storedPost(author.id);
    const reported = await app.inject({
      method: "POST",
      url: `/api/v1/posts/${postId}/reports`,
      headers: { cookie: await signIn(reporter.id), "x-theta-client": "theta-test/1.0", "idempotency-key": randomUUID() },
      payload: { category: "threats" },
    });
    expect(reported.statusCode, reported.body).toBe(201);
    const items = await get<{ postId: number; snapshot: { bodyHtml: string } | null }[]>(
      "/api/v1/admin/content-reports?limit=100",
      staff.id,
    );
    expect(items.find((i) => Number(i.postId) === postId)?.snapshot?.bodyHtml).toBe(`<p>Se ${LINK}</p>`);
  });
});
