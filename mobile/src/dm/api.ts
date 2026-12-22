import { adminCalls } from "../admin/api";
import { contactCalls } from "../contacts/api";
import type { IllegalContentCategory } from "../i18n/messages/illegalReport";
import { documentCalls } from "../documents/api";
import { eventCalls } from "../events/api";
import { feedbackFaqCalls } from "../faq/api";
import { thetaNewsCalls } from "../thetaNews/api";
import { newsCalls } from "../experiments/news/api";
import { callsCalls } from "../experiments/calls/api";
import { adminSettingsCalls } from "../admin/settings/api";
import { groupCalls } from "../group/api";
import { groupListCalls } from "../groups/api";
import { notificationCalls } from "../notifications/api";
import { postCalls } from "../post/api";
import { profileCalls } from "../profile/api";
import { searchCalls } from "../search/api";
import { settingsCalls } from "../settings/api";
import { ApiError, newIdempotencyKey, type ApiRequest, type ApiResponse, type LocalFile, type OnProgress, type Transport } from "./transport";
import type { AttachmentInput } from "./attachments";
import { gateRefusal, writeWentThrough } from "../verification/gate";
import type { PlatformMeta } from "@theta/api-client";
import type {
  Conversation,
  ConversationInviteLink,
  ConversationInvitePreview,
  CustomEmoji,
  EmojiUse,
  Envelope,
  Message,
  MessageReaction,
  MessageSearchHit,
  Reactor,
  ReportTargets,
  Upload,
  PostParticipants,
  UserMessaging,
  UserProfile,
  UserSearchResult,
} from "./types";

/**
 * Typed calls over a `Transport`. Every error is an `ApiError` with the
 * status; 401 means "signed out" to the screens.
 */
/**
 * A POST'S CARD IN ITS GROUP'S CHAT (OSO-1610) is served as `kind: "post_card"`
 * only to a client that asks for it; without this the server sends a plain
 * message with a line of text and the post's link (what a build from before
 * this one draws). On the thread, the conversation and the inbox reads.
 */
const CARDS = { kinds: "post_card" } as const;

export function createApi(transport: Transport) {
  /** An answer as its envelope, or the refusal as an ApiError (`what` names it in the dev log). */
  function envelope<T>(what: string, { status, body }: ApiResponse): Envelope<T> {
    if (status < 200 || status >= 300) {
      if (__DEV__) console.warn(`[api] ${what} → ${status}`, typeof body === "object" ? JSON.stringify(body).slice(0, 300) : body);
      // Read-only until verified (OSO-1577): the sheet, whichever screen asked.
      gateRefusal(status, body);
      throw new ApiError(status, body);
    }
    return (body ?? { data: null, meta: {} }) as Envelope<T>;
  }

  async function call<T>(req: ApiRequest): Promise<Envelope<T>> {
    // Like the web's generated client: every POST carries a key (D13 requires
    // it on the creating ones), unless the caller brought its own for a retry.
    const answer = envelope<T>(`${req.method} ${req.path}`, await transport.request(req.method === "POST" ? { ...req, idempotencyKey: req.idempotencyKey ?? newIdempotencyKey() } : req));
    // What is said next is this write's ("Gemt"), not a refusal's from just before (src/verification/gate.ts).
    if (req.method !== "GET") writeWentThrough();
    return answer;
  }

  // `/meta`: the upload limits, and how videos go (OSO-645, OSO-1450) — over
  // TUS, or the ordinary multipart upload. Asked once; a failed ask is not remembered, and rejects.
  let metaAsk: Promise<PlatformMeta> | null = null;
  const meta = () =>
    (metaAsk ??= call<PlatformMeta>({ method: "GET", path: "/meta" })
      .then((r) => r.data)
      .catch((e: unknown) => {
        metaAsk = null;
        throw e;
      }));

  const uploaded = (res: ApiResponse): Upload => envelope<Upload>("upload", res).data;

  // Over TUS (`POST /uploads/video`, to Bunny or to the server's own endpoint)
  // when `/meta` says `videoTus` (OSO-1450); a server from before that field
  // says it with `videoHost: "bunny"`.
  const goesOverTus = async (filename: string) => {
    const uploads = (await meta().catch(() => null))?.uploads;
    const ext = filename.includes(".") ? filename.split(".").pop()!.toLowerCase() : "";
    return Boolean(uploads && (uploads.videoTus ?? uploads.videoHost === "bunny") && uploads.videoExtensions.includes(ext));
  };
  /** The same answer's `videoHost`, for the transport's HDR step; unknown when `/meta` did not answer. */
  const videoHost = async () => (await meta().catch(() => null))?.uploads?.videoHost;
  /** A file for a post or comment, in its scope; a video goes over TUS when the server says so. */
  const threadUpload = async (scope: object, file: LocalFile, onProgress?: OnProgress, signal?: AbortSignal): Promise<Upload> => {
    const video = file.type.startsWith("video/") && (await goesOverTus(file.name));
    return uploaded(video ? await transport.uploadVideo(file, scope, onProgress, signal, await videoHost()) : await transport.upload(file, scope, onProgress, signal));
  };

  return {
    ...postCalls(call),
    ...groupCalls(call),
    ...notificationCalls(call),
    ...adminSettingsCalls(call),
    ...groupListCalls(call),
    ...profileCalls(call),
    ...eventCalls(call),
    ...documentCalls(call),
    ...settingsCalls(call),
    ...adminCalls(call),
    ...searchCalls(call),
    ...newsCalls(call),
    ...callsCalls(call),
    ...feedbackFaqCalls(call),
    ...thetaNewsCalls(call),
    ...contactCalls(call),

    /**
     * Whether this file takes the Bunny path: the server hosts video there,
     * and it is a format Bunny's ticket accepts. Anything else — a .3gp, a
     * name without an extension — is an ordinary attachment.
     */
    goesOverTus,
    meta,
    /** `/meta`'s `latestApp` (OSO-1682), asked afresh each time: `meta` keeps its first answer for the session. */
    latestApp: async () => (await call<PlatformMeta>({ method: "GET", path: "/meta" })).data.latestApp ?? null,

    /** A file for a message in this conversation; the id then goes on `send`. */
    upload: (conversationId: number, file: LocalFile, onProgress?: OnProgress, signal?: AbortSignal): Promise<Upload> =>
      transport.upload(file, { type: "conversation", id: conversationId }, onProgress, signal).then(uploaded),

    /** A video for a message here: the Upload comes back `processing`; the message waits for the transcode. */
    uploadVideo: async (conversationId: number, file: LocalFile, onProgress?: OnProgress, signal?: AbortSignal): Promise<Upload> =>
      uploaded(await transport.uploadVideo(file, { type: "conversation", id: conversationId }, onProgress, signal, await videoHost())),

    /**
     * A file for any other scope — a document (`{type:"document", groupId}`),
     * an emoji (`{type:"emoji", id}`), a picture (`{type:"avatar"}`,
     * `{type:"profile_cover"}`, `{type:"cover", id: groupId}`) whose id then
     * goes on the PATCH that uses it.
     */
    uploadFile: (file: LocalFile, scope: object, onProgress?: OnProgress, signal?: AbortSignal): Promise<Upload> =>
      transport.upload(file, scope, onProgress, signal).then(uploaded),
    /** A group's or an event's cover, with where its square sits, 0-100 (OSO-1429). */
    uploadCover: (file: LocalFile, scope: object, squareAt?: number): Promise<Upload> =>
      transport.upload(file, scope, undefined, undefined, squareAt == null ? undefined : { squareAt: String(squareAt) }).then(uploaded),

    /** A file for a post or comment in this group (the web's `useAttachments` scope). */
    uploadToGroup: (groupId: number, file: LocalFile, onProgress?: OnProgress, signal?: AbortSignal): Promise<Upload> =>
      threadUpload({ type: "group", id: groupId }, file, onProgress, signal),
    /** OSO-1643: a file for a post or comment in a GROUPLESS event's discussion, which no group holds. */
    uploadToEvent: (eventId: number, file: LocalFile, onProgress?: OnProgress, signal?: AbortSignal): Promise<Upload> =>
      threadUpload({ type: "event", id: eventId }, file, onProgress, signal),

    /** `unreadOnly` and `q` (names only): Ulæste and the inbox's search (OSO-1280). */
    conversations: (q: { state?: "accepted" | "pending"; unreadOnly?: "true"; q?: string; ifChanged?: string; limit?: number; cursor?: string } = {}) =>
      call<Conversation[] | null>({ method: "GET", path: "/conversations", query: { limit: 50, ...CARDS, ...q } }),

    /** The viewer's messages holding `q` (OSO-815); `cursor` searches further back. */
    searchMessages: (q: string, cursor?: string) =>
      call<MessageSearchHit[]>({ method: "GET", path: "/conversations/search", query: { q, ...(cursor ? { cursor } : {}) } }),

    conversation: (id: number) => call<Conversation>({ method: "GET", path: `/conversations/${id}`, query: CARDS }),

    messages: (id: number, q: { after?: number; before?: number; cursor?: string; limit?: number; ifChanged?: string }) =>
      call<Message[] | null>({ method: "GET", path: `/conversations/${id}/messages`, query: { ...CARDS, ...q } }),

    send: (id: number, bodyMarkdown: string, replyToMessageId?: number | null, attachments: AttachmentInput[] = [], idempotencyKey?: string) =>
      call<Message>({
        method: "POST",
        path: `/conversations/${id}/messages`,
        idempotencyKey,
        body: {
          bodyMarkdown,
          ...(replyToMessageId ? { replyToMessageId } : {}),
          ...(attachments.length ? { attachments } : {}),
        },
      }),

    createConversation: (recipientUserIds: number[], bodyMarkdown: string) =>
      call<Conversation>({ method: "POST", path: "/conversations", body: { recipientUserIds, bodyMarkdown } }),

    /**
     * A group conversation from the start (`startAsGroup`, OSO-1713), with nothing said: its invite
     * link fills it. A name and people are optional; with one person it is still a group, never their 1:1.
     */
    createGroupConversation: (name: string | null, recipientUserIds: number[] = []) =>
      call<Conversation>({ method: "POST", path: "/conversations", body: { recipientUserIds, startAsGroup: true, ...(name ? { name } : {}) } }),

    /** People the reader may write to, matching `q` — only `inGroup`'s members when given (OSO-890; then a whole group of ≤ 100 in one page). */
    /** `includeSelf`: the reader too, ranked where their name sorts — Ny besked's note to yourself. */
    /** `sharedGroupsOnly`: only people the reader shares a group with (OSO-1576) — a group invitation. */
    /** `notInGroup` (a slug or id): that group's members left out, for its own invitation (OSO-2343). */
    /** `invitableToEvent` (an event's id): only whom its "Inviter personer" would add (OSO-2342). */
    searchRecipients: (q: string, inGroup?: string, includeSelf?: boolean, sharedGroupsOnly?: boolean, notInGroup?: string, invitableToEvent?: number) =>
      call<UserSearchResult[]>({
        method: "GET",
        path: "/users",
        // With no `q` and no group, the pickers' contact suggestions (OSO-2341): all of them, up to the server's 100.
        query: { q, inGroup, messageableBy: "me", includeSelf: includeSelf ? "true" : undefined, sharedGroupsOnly: sharedGroupsOnly ? "true" : undefined, notInGroup, invitableToEvent, limit: inGroup || !q ? 100 : 30 },
      }),

    /** A profile: a preselected recipient's name and avatar; the feed's prompts (FeedPrompts.tsx). */
    user: (userId: number) => call<UserProfile>({ method: "GET", path: `/users/${userId}` }),

    messaging: (userId: number) => call<UserMessaging>({ method: "GET", path: `/users/${userId}/messaging` }),

    /** A post's "Skriv til deltagerne" (OSO-1047): who, and the conversation that already has exactly them. */
    postParticipants: (postId: number) => call<PostParticipants>({ method: "GET", path: `/posts/${postId}/participants` }),

    groupEmojis: (groupId: number) => call<CustomEmoji[]>({ method: "GET", path: `/groups/${groupId}/emojis`, query: { limit: 100 } }),

    /** `groups` scopes whose custom emoji may appear; omitted = standard only. */
    emojiFrequencies: (groupIds: number[]) =>
      call<EmojiUse[]>({ method: "GET", path: "/me/emoji-frequencies", query: { limit: 24, groups: groupIds.join(",") || undefined } }),

    reportTargets: (id: number, userId: number) =>
      call<ReportTargets>({ method: "GET", path: `/conversations/${id}/report-targets`, query: { userId } }),

    // `groupId: null` sends it to Theta's staff (`ReportTargets.toStaff`, OSO-1341), and so does a
    // `category`: illegal content, whatever groups the two share (OSO-1594).
    report: (
      id: number,
      body: { userId: number; groupId: number | null; reason: string | null; block: boolean; category?: IllegalContentCategory },
    ) =>
      call<{ blocked: boolean; declined: boolean }>({ method: "POST", path: `/conversations/${id}/reports`, body }),


    edit: (messageId: number, bodyMarkdown: string) =>
      call<Message>({ method: "PATCH", path: `/messages/${messageId}`, body: { bodyMarkdown } }),

    remove: (messageId: number) => call<null>({ method: "DELETE", path: `/messages/${messageId}` }),

    react: (messageId: number, emoji: string) =>
      call<{ messageId: number; reactions: MessageReaction[] }>({
        method: "PUT",
        path: `/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`,
      }),

    unreact: (messageId: number, emoji: string) =>
      call<{ messageId: number; reactions: MessageReaction[] }>({
        method: "DELETE",
        path: `/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`,
      }),

    reactors: (messageId: number) =>
      call<Reactor[]>({ method: "GET", path: `/messages/${messageId}/reactions`, query: { limit: 100 } }),

    markRead: (id: number, throughMessageId: number | null) =>
      call<{ unreadCount: number }>({ method: "POST", path: `/conversations/${id}/read`, body: { throughMessageId } }),

    /** The only writable field on a conversation; `null` clears it. */
    rename: (id: number, name: string | null) => call<Conversation>({ method: "PATCH", path: `/conversations/${id}`, body: { name } }),

    /** Anyone whose seat is accepted (OSO-1630): `can.addParticipants` is that rule, decided. */
    addParticipants: (id: number, userIds: number[]) =>
      call<Conversation>({ method: "POST", path: `/conversations/${id}/participants`, body: { userIds } }),

    /** Anyone in a group conversation may (OSO-1713): `can.removeParticipants`. The room is told in a system line. */
    removeParticipant: (id: number, userId: number) =>
      call<Conversation>({ method: "DELETE", path: `/conversations/${id}/participants/${userId}` }),

    /**
     * A GROUP CONVERSATION'S INVITE LINK (OSO-1713), for whoever `can.inviteLink`: one live link,
     * `null` when there is none. Neither answer holds the URL: `conversationInviteLinkUrl` mints it.
     * `replace` revokes the live one and makes the next ("Lav nyt link").
     */
    conversationInviteLink: (id: number) => call<ConversationInviteLink | null>({ method: "GET", path: `/conversations/${id}/invite-link` }),
    createConversationInviteLink: (id: number, replace = false) =>
      call<ConversationInviteLink>({ method: "POST", path: `/conversations/${id}/invite-link`, body: { replace } }),
    /** Stops the live link. Also for whoever `can.removeParticipants` where `can.inviteLink` is false (a full conversation); 404 when there is none. */
    revokeConversationInviteLink: (id: number) => call<null>({ method: "DELETE", path: `/conversations/${id}/invite-link` }),
    conversationInviteLinkUrl: (id: number) => call<{ url: string }>({ method: "POST", path: `/conversations/${id}/invite-link/link` }),
    /** What the link's page may show: no messages and no participants' names. A link that does not work is a 404, whatever the reason. */
    conversationInvitePreview: (token: string) =>
      call<ConversationInvitePreview>({ method: "GET", path: `/conversation-invite-links/token/${encodeURIComponent(token)}` }),
    /** 404 a link that does not work, 422 a full conversation, `403 joinHeld` kept until the caller is verified. */
    joinConversationByLink: (token: string) =>
      call<{ conversationId: number }>({ method: "POST", path: `/conversation-invite-links/token/${encodeURIComponent(token)}/join` }),

    /** `fromMessageId`: unread from that message on (OSO-1135); without it, the conversation. */
    markUnread: (id: number, fromMessageId?: number) =>
      call<{ unreadCount: number }>({ method: "POST", path: `/conversations/${id}/unread`, body: fromMessageId ? { fromMessageId } : undefined }),

    /** `mutedUntil` (OSO-1640): a mute that ends by itself; without it, until turned back on. */
    setMuted: (id: number, muted: boolean, mutedUntil?: string | null) =>
      call<unknown>({ method: "PATCH", path: `/conversations/${id}/participation`, body: mutedUntil ? { muted, mutedUntil } : { muted } }),

    /** The member's own switch for the push of a post's card in a group's chat (OSO-1610); `muted` is left as it is. */
    setPostCardPush: (id: number, postCardPush: boolean) =>
      call<unknown>({ method: "PATCH", path: `/conversations/${id}/participation`, body: { postCardPush } }),

    accept: (id: number) => call<unknown>({ method: "POST", path: `/conversations/${id}/accept` }),
    decline: (id: number) => call<unknown>({ method: "POST", path: `/conversations/${id}/decline` }),
    leave: (id: number) => call<unknown>({ method: "POST", path: `/conversations/${id}/leave` }),
    // The conversation with exactly these people: the one you are in, and the one you left.
    conversationsWith: (userIds: number[]) =>
      call<{ conversationId: number | null; leftConversationId: number | null }>({
        method: "GET",
        path: `/conversations/with?userIds=${userIds.join(",")}`,
      }),
    rejoin: (id: number) => call<unknown>({ method: "POST", path: `/conversations/${id}/rejoin` }),
    /** A group's own chat (group chat opt-in): a seat for an active member reading along. Silent; answers the seated conversation, caught up. */
    joinGroupChat: async (id: number): Promise<Conversation> =>
      (await call<Conversation>({ method: "POST", path: `/conversations/${id}/join` })).data,
    /** Leaving a group's chat: the seat goes, silently, and the answer is the preview the member reads along in. */
    leaveGroupChat: async (id: number): Promise<Conversation> =>
      (await call<Conversation>({ method: "POST", path: `/conversations/${id}/leave` })).data,
  };
}

export type Api = ReturnType<typeof createApi>;
