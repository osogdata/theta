/**
 * The group page's chat document (`GET /groups/{ref}/chat`), by the ref it
 * was asked with. Its own module so `useConversation`, whose join and leave
 * refresh it, does not import `useGroupChat`, which imports it back.
 */
export const groupChatKey = (ref: string) => ["v1", "group", ref, "chat"] as const;
