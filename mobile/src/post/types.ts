/**
 * The post card's shapes. Everything comes from the GENERATED client
 * (`@theta/api-client`).
 */
import type { components } from "@theta/api-client";

type S = components["schemas"];

export type Attachment = S["Attachment"];
export type Poll = S["Poll"];
export type ReactionSummary = S["ReactionSummary"];
export type ReactionCount = ReactionSummary["counts"][number];
export type PostReactions = S["PostReactions"];
export type Reactor = S["Reactor"];
export type GroupRule = S["GroupRule"];
export type GroupSummary = S["GroupSummary"];
export type UserSummary = S["UserSummary"];
export type LinkPreview = S["LinkPreview"];
export type Group = S["Group"];
export type Post = S["Post"];
export type PostComment = S["PostComment"];
export type Comment = S["Comment"];
export type FeedEntry = S["FeedEntry"];
export type EventPostCard = S["EventPostCard"];
/** Gemte (OSO-2354): a saved post's card or a saved comment, out of its thread. */
export type SavedItem = S["SavedItem"];
export type SavedComment = S["SavedComment"];

// Body blocks (OSO-777, #460). Clients render what they know and skip the rest
// — the renderer's `default` arms — so a new block type is not a breaking change.
export type Inline = S["BodyInline"];
export type Block = S["BodyBlock"];

/**
 * What the card draws: a feed/group/event row (`PostCard`, which embeds a
 * comment preview) or the post's own document (`Post`, which does not).
 */
export type CardPost = Omit<S["PostCard"], "comments"> & { comments?: CardComment[] };

/** A comment row, from a card's preview (`PostComment`) or the thread (`Comment`). */
export type CardComment = PostComment & Partial<Pick<Comment, "depth" | "state">>;
