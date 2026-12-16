/**
 * The API's shapes, from the GENERATED client (`packages/api-client`, built
 * from `backend/openapi.json`) — not copied by hand, so an API change breaks
 * this app at compile time (OSO-779). Type-only: nothing of the client's
 * runtime is bundled; requests go through `Transport` (fixtures in tests).
 *
 * `@theta/api-client` resolves through `paths` in tsconfig.json.
 */
import type { components } from "@theta/api-client";

type S = components["schemas"];

export type Avatar = S["Avatar"];
export type UserSummary = S["UserSummary"];
/** A people-search row: the person, and the groups the reader shares with them (OSO-1232). */
export type UserSearchResult = S["UserSearchResult"];
export type UserProfile = S["UserProfile"];
export type GroupSummary = S["GroupSummary"];
export type SharedGroup = S["TenuredGroup"];
export type Conversation = S["Conversation"];
/** A message that holds the searched words (OSO-815). */
export type MessageSearchHit = S["MessageSearchHit"];
export type ConversationCapabilities = S["ConversationCapabilities"];
export type Message = S["Message"];
/** A group conversation's invite link, and what its page shows somebody who holds it (OSO-1713). */
export type ConversationInviteLink = S["ConversationInviteLink"];
export type ConversationInvitePreview = S["PublicConversationInviteLink"];
export type MessageReaction = S["MessageReaction"];
export type Attachment = S["Attachment"];
export type Reactor = S["Reactor"];
export type CustomEmoji = S["CustomEmoji"];
export type EmojiUse = S["EmojiUse"];
export type ReportTargets = S["ReportTargets"];
export type UserMessaging = S["UserMessaging"];
export type Upload = S["Upload"];
export type PostParticipants = S["PostParticipants"];

export type Page = { nextCursor?: string | null; prevCursor?: string | null; hasMore?: boolean };

export type Envelope<T> = {
  data: T;
  page?: Page;
  meta: { state?: string; unchanged?: true; pollAfterMs?: number };
};
