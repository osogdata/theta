import { z } from "zod";
import { entityId } from "./common.ts";

/** `GET`/`PUT`/`DELETE /groups/{ref}/chat` — the group's own chat (OSO-1016). */
export const GroupChatSchema = z
  .object({
    /**
     * The chat, when it exists and the viewer is an active member of the group
     * (seated or not: a member without a seat previews it). `null` for anybody
     * else, a public group's outsiders included — the same answer as "no chat".
     */
    conversationId: entityId("conversation").nullable(),
    /**
     * Its messages, deleted ones left out, with `?count=true` and for an admin
     * who may delete it (OSO-1693): how loud the delete's warning is. `null`
     * otherwise, and when there is no chat.
     */
    messageCount: z.number().int().nullable(),
    /** The viewer has a seat in the chat (`POST /conversations/{id}/join`). */
    joined: z.boolean(),
    can: z.object({
      /** A group admin who is a member, and no chat yet: the Faner page's switch. */
      create: z.boolean(),
    }),
  })
  .meta({ id: "GroupChat" });
