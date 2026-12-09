import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import type { Block } from "../src/lib/body-blocks.ts";
import { isOwnImageSrc, ownImagesBlocks, ownImagesHtml } from "../src/lib/own-images.ts";
import { buildServer } from "../src/server.ts";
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
    ]) {
      expect(isOwnImageSrc(src), src).toBe(false);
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
    expect(ownImagesBlocks(null)).toBeNull();
  });
});

describe("the API serves a stored body with only our own pictures", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await closeFactories();
  });

  it("a post written before the rule", async () => {
    const author = await createUser({ name: "Anna Holm" });
    const group = await createGroup({ privacyLevel: "public_group", slug: uniq("billeder") });
    await createMembership(author.id, group.id);
    const id = await createPost({
      groupId: group.id,
      authorId: author.id,
      bodyRaw: "x",
      bodyHtml: '<p>Se <img src="https://andet.example/k.png" alt="kortet"></p>',
    });
    await admin`UPDATE posts SET body_blocks = ${admin.json([
      { type: "image", src: "https://andet.example/k.png", alt: "kortet" },
    ])} WHERE id = ${id}`;
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/posts/${id}`,
      headers: { cookie: await signIn(author.id), "x-theta-client": "theta-test/1.0" },
    });
    expect(res.statusCode, res.body).toBe(200);
    const post = res.json<{ data: { bodyHtml: string; bodyBlocks: unknown } }>().data;
    expect(post.bodyHtml).not.toContain("<img");
    expect(post.bodyHtml).toContain('<a href="https://andet.example/k.png"');
    expect(post.bodyBlocks).toEqual([
      { type: "paragraph", content: [{ type: "link", href: "https://andet.example/k.png", content: [{ type: "text", text: "kortet" }] }] },
    ]);
  });
});
