import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { PostCapabilities } from "@theta/api-client";
import { patchCommentEverywhere, patchPostCan } from "../patchPostCan";

const can = (shareInChat: boolean) => ({ pin: false, shareInChat }) as unknown as PostCapabilities;

describe("patchPostCan (OSO-1634)", () => {
  it("gives every cached copy of the post the new can, and leaves other queries as they were", () => {
    const qc = new QueryClient();
    const feed = { pages: [{ items: [{ id: 1, can: can(true) }, { id: 2, can: can(true) }] }] };
    const other = { items: [{ id: 3, can: can(true) }] };
    qc.setQueryData(["v1", "groups", "haven", "posts"], feed);
    qc.setQueryData(["v1", "posts", 1], { id: 1, can: can(true), comments: [{ id: 9, can: { reply: true } }] });
    qc.setQueryData(["v1", "home"], other);

    patchPostCan(qc, 1, can(false));

    const patched = qc.getQueryData<typeof feed>(["v1", "groups", "haven", "posts"])!;
    expect(patched.pages[0]!.items[0]!.can.shareInChat).toBe(false);
    expect(patched.pages[0]!.items[1]!.can.shareInChat).toBe(true);
    expect(qc.getQueryData<{ can: PostCapabilities }>(["v1", "posts", 1])!.can.shareInChat).toBe(false);
    // Untouched by reference: no needless success dispatched on it.
    expect(qc.getQueryData(["v1", "home"])).toBe(other);
  });
});

describe("patchCommentEverywhere (OSO-2354)", () => {
  it("flags the comment wherever it is cached, and nothing else that has a can.reply", () => {
    const qc = new QueryClient();
    const thread = [{ id: 9, isBookmarked: false, can: { reply: true, bookmark: true } }];
    // A conversation (or a feedback row) with the same id: `can.reply`, no `can.bookmark`.
    const conversation = { id: 9, can: { reply: true } };
    qc.setQueryData(["v1", "comments", 1], thread);
    qc.setQueryData(["v1", "posts", 1], { id: 1, can: { pin: false }, comments: thread });
    qc.setQueryData(["v1", "conversations", 9], conversation);

    patchCommentEverywhere(qc, 9, { isBookmarked: true });

    expect(qc.getQueryData<typeof thread>(["v1", "comments", 1])![0]!.isBookmarked).toBe(true);
    expect(qc.getQueryData<{ comments: typeof thread }>(["v1", "posts", 1])!.comments[0]!.isBookmarked).toBe(true);
    expect(qc.getQueryData(["v1", "conversations", 9])).toBe(conversation);
  });
});
