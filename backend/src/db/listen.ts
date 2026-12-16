import { appSql } from "./client.ts";

/**
 * LISTEN on the primary (`DATABASE_URL`; a replica never delivers NOTIFY), for
 * code outside the data layer that needs a wake-up and no rows: the bell's
 * long-poll (src/http/notification-wakeups.ts). It hands over only the
 * channel's payloads, so nothing that imports it can query a table.
 *
 * postgres.js keeps the LISTEN on a connection of its own and re-issues it
 * after a reconnect, calling `onListen` again each time.
 */
export function listenOnPrimary(
  channel: string,
  onNotify: (payload: string) => void,
  onListen: () => void,
): Promise<{ unlisten: () => Promise<void> }> {
  return appSql.listen(channel, onNotify, onListen);
}
