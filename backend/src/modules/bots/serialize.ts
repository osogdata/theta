import type { GroupBotRow } from "../../data/bots.ts";
import type { GroupBot } from "../../schemas/bots.ts";
import { botToolSummaries } from "../llm-bot/tools/index.ts";
import { userSummary } from "../users/serialize.ts";

/**
 * `row: null` means unconfigured — every field says so honestly (`enabled:
 * false`, `user: null`, `persona: null`) rather than 404ing, because "no bot
 * yet" is a state of the group, not an error (same reasoning as
 * `GET /groups/{ref}/invite-link`'s `data: null`).
 *
 * `persona` IS PUBLIC to every viewer who can see the group's content —
 * OSO-677, a product decision, reversing the original admin-only gate. The
 * bot's instructions are the transparency story of the whole feature: the
 * trace routes serve the assembled system prompt (which quotes the persona
 * verbatim) to any member, and the bot itself is now told it may share its
 * instructions when asked. A persona an admin writes is written for an
 * audience.
 */
export function buildGroupBot(row: GroupBotRow | null): GroupBot {
  if (!row) {
    return {
      configured: false,
      enabled: false,
      user: null,
      persona: null,
      tools: botToolSummaries(),
    };
  }
  return {
    configured: true,
    enabled: row.enabled,
    user: userSummary({
      id: row.botUserId,
      name: row.name,
      // No avatar upload for a bot in v1 — it gets the same letter-avatar
      // fallback a person without one does.
      avatarUploadId: null,
      isBot: true,
      nameVerified: false,
    }),
    persona: row.personaText,
    tools: botToolSummaries(),
  };
}
