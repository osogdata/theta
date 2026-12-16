import { z } from "zod";
import { discoveryRepo } from "../../../data/index.ts";
import { RESULT_LIMIT, type BotTool } from "./types.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_DAYS = 30;

const ArgsSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
});

export const scoreboardTool: BotTool = {
  label: "Se gruppens aktivitet",
  schema: {
    name: "group_activity_scoreboard",
    description:
      "Word count and post count per member of this group over a date range — who has been most active. Defaults to the last 30 days when no range is given.",
    parameters: {
      type: "object",
      properties: {
        from: {
          type: "string",
          description: "Start date, ISO 8601 (YYYY-MM-DD). Optional — defaults to 30 days before `to`.",
        },
        to: {
          type: "string",
          description: "End date, ISO 8601 (YYYY-MM-DD). Optional — defaults to now.",
        },
      },
    },
  },
  async execute(ctx, groupId, rawArgs) {
    const parsed = ArgsSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) return "Ugyldige argumenter til group_activity_scoreboard.";

    // "Now" rounded UP to the next millisecond: `published_at` has microseconds
    // and a JS Date has not, so a post published in this very millisecond
    // (.123456 against .123) fell outside `BETWEEN from AND to`. Seen as a
    // flaky test once queries got faster (prepared statements, theta#71).
    const to = parsed.data.to ? new Date(parsed.data.to) : new Date(Date.now() + 1);
    const from = parsed.data.from
      ? new Date(parsed.data.from)
      : new Date(to.getTime() - DEFAULT_WINDOW_DAYS * DAY_MS);

    if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime())) {
      return "Ugyldige datoer — brug ISO 8601-format (YYYY-MM-DD).";
    }
    if (from > to) return "Startdatoen ligger efter slutdatoen.";

    const rows = await discoveryRepo.groupActivityScoreboard(ctx, {
      groupId,
      from,
      to,
      limit: RESULT_LIMIT,
    });
    if (rows.length === 0) return "Ingen aktivitet i den valgte periode.";

    return rows
      .map((row, i) => `${i + 1}. ${row.name ?? "Ukendt bruger"}: ${row.wordCount} ord i ${row.postCount} opslag`)
      .join("\n");
  },
};
