import type { components } from "@theta/api-client";

/**
 * The Notifikationer list's pure logic — no React Native, so
 * scripts/check-notifications.cjs runs it under plain node.
 *
 * THE SENTENCE IS THE SERVER'S: `n.text` and `n.href` come rendered for every
 * type, known or not (backend/src/modules/notifications/render.ts), so nothing
 * here switches on the open `notificationType` enum (OSO-728).
 */
export type Notification = components["schemas"]["Notification"];
export type NotificationId = Notification["id"];

/**
 * `state` is the server's `ifChanged` token for EXACTLY these items (OSO-1717).
 * It lives on the page, not beside it: a refetch that react-query cancels and
 * rolls back takes its token with it. Kept in a map of its own, the token of
 * a discarded answer outlived it, every poll after was "unchanged", and the
 * list went on without a row the server had sent.
 */
export type NotificationPage = { items: Notification[]; nextCursor: string | null; state?: string };
export type NotificationPages = { pages: NotificationPage[]; pageParams: unknown[] };

type ListResponse = { data: Notification[] | null; page?: { hasMore?: boolean; nextCursor?: string | null } | null; meta: { state?: string | null } };

/** One answer of `GET /notifications` as a cached page, its token with it. */
export function pageOf(res: ListResponse): NotificationPage {
  return {
    items: res.data ?? [],
    nextCursor: res.page?.hasMore === false ? null : (res.page?.nextCursor ?? null),
    ...(res.meta.state ? { state: res.meta.state } : {}),
  };
}

/** The `ifChanged` to send for one page: the token of the page as CACHED, or none. */
export function stateOf(data: NotificationPages | undefined, pageParam: unknown): string | undefined {
  const i = data?.pageParams.indexOf(pageParam) ?? -1;
  return i >= 0 ? data!.pages[i]?.state : undefined;
}

/**
 * The web's `setUnreadCount` (next-app/lib/hooks/useNotifications.ts): set ONE
 * collapsed row's unread count, `isRead` in step with it, clamped to what the
 * row holds. The optimistic write, its reconciliation against the server's
 * per-id `results` and the rollback all go through here, in both directions.
 */
export function setUnreadCount(data: NotificationPages | undefined, id: NotificationId, unread: number): NotificationPages | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.map((n) => {
        if (n.id !== id) return n;
        const unreadCount = Math.min(Math.max(unread, 0), n.notificationCount);
        // Made unread by the reader: they may make it read again, whatever the
        // server said of it while it was read (its envelope must stay a button).
        const can = unreadCount > n.unreadCount ? { ...n.can, markRead: true } : n.can;
        return { ...n, can, unreadCount, isRead: unreadCount === 0 };
      }),
    })),
  };
}

/**
 * A fresh FIRST page, put in front of what is loaded. The poll only ever
 * re-reads page one (the reader deeper down is reading, not watching), so the
 * older pages stay — minus any row the new head now holds, which new arrivals
 * pushed across the page boundary. Back to the head alone when there is
 * nothing after it, or when it no longer reaches anything loaded (more than a
 * page arrived at once): older pages behind a gap would be a lie.
 */
export function mergeHead(data: NotificationPages | undefined, head: NotificationPage): NotificationPages {
  const alone = { pages: [head], pageParams: [null] };
  if (!data || data.pages.length <= 1 || !head.nextCursor) return alone;
  const last = head.items.at(-1);
  if (!last || !data.pages.some((p) => p.items.some((n) => n.id === last.id))) return alone;
  const inHead = new Set(head.items.map((n) => n.id));
  return {
    pages: [head, ...data.pages.slice(1).map((p) => ({ ...p, items: p.items.filter((n) => !inHead.has(n.id)) }))],
    pageParams: data.pageParams,
  };
}

export function allRead(data: NotificationPages | undefined): NotificationPages | undefined {
  if (!data) return data;
  return { ...data, pages: data.pages.map((page) => ({ ...page, items: page.items.map((n) => ({ ...n, isRead: true, unreadCount: 0 })) })) };
}

/** The list without one collapsed row — "Slet notifikation" (OSO-822). */
export function withoutRow(data: NotificationPages | undefined, id: NotificationId): NotificationPages | undefined {
  if (!data) return data;
  return { ...data, pages: data.pages.map((page) => ({ ...page, items: page.items.filter((n) => n.id !== id) })) };
}

/** The ids one mark writes: the whole collapsed group, never only its primary id (as the web). */
export const idsOf = (n: Pick<Notification, "id" | "groupedIds">): NotificationId[] => (n.groupedIds.length > 1 ? n.groupedIds : [n.id]);

export type Row = { kind: "header"; title: string } | { kind: "item"; n: Notification };

/**
 * Sections by the reader's calendar day: "I dag", then
 * "Tidligere" — and no header at all when nothing is from today. The web has
 * none; by day and not by read state, so a row does not jump sections under
 * the reader's thumb when it is marked read. The server's order (newest
 * first) is kept within each.
 */
// `titles` defaults to the Danish so scripts/check-notifications.cjs runs this file on its own.
export function sectioned(list: Notification[], now: Date, titles = { today: "I dag", earlier: "Tidligere" }): Row[] {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const today = list.filter((n) => new Date(n.createdAt).getTime() >= midnight);
  const earlier = list.filter((n) => new Date(n.createdAt).getTime() < midnight);
  // No "Tidligere" over a list with nothing from today: there is nothing above it to be earlier than (OSO-967).
  return [
    ...(today.length ? [{ kind: "header" as const, title: titles.today }, ...today.map((n) => ({ kind: "item" as const, n }))] : []),
    ...(today.length && earlier.length ? [{ kind: "header" as const, title: titles.earlier }] : []),
    ...earlier.map((n) => ({ kind: "item" as const, n })),
  ];
}

/**
 * The sentence cut after its actor, so the name can be bold (OSO-968). The
 * server renders `text` from `template.params` on the same pass, and every
 * template names the actor first — "Ada, Bo og 3 andre" too. The bold runs to
 * the end of the word, as Greenlandic puts its case on the name ("Anna
 * Holm-ip"). A row whose text does not START with the name is one plain run.
 */
export function actorRuns(n: Pick<Notification, "text" | "template">): { text: string; bold: boolean }[] {
  const name = n.template.params.actorName;
  if (typeof name !== "string" || !name || !n.text.startsWith(name)) return [{ text: n.text, bold: false }];
  const end = name.length + (/^[^\s,.:;!?]*/.exec(n.text.slice(name.length))?.[0].length ?? 0);
  return [
    { text: n.text.slice(0, end), bold: true },
    { text: n.text.slice(end), bold: false },
  ].filter((r) => r.text);
}
