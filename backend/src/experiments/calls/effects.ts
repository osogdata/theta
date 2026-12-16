import { reportError } from "../../sentry.ts";

/**
 * Each after-commit step of a call on its own (a push, a room delete, the
 * item): one failing is reported and must not skip the next. Shared by the
 * call routes and the LiveKit webhook (`modules/notifications/call-events.ts`).
 */
export async function settle(what: string, step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch (err) {
    reportError(err, { where: `calls: ${what}` });
    console.error(`[calls] ${what} failed`, err instanceof Error ? err.message : err);
  }
}
