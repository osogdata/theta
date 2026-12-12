import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  appCards,
  appPosts,
  connectedAppConsents,
  connectedAppGroups,
  connectedApps,
  groups,
  memberships,
  oidcPayloads,
  posts,
  users,
} from "../db/schema/index.ts";
import { groupExists } from "../db/visibility.ts";
import { rootPostIdSql } from "./thread.ts";
import type { DataContext } from "./context.ts";

/**
 * ============================================================================
 * CONNECTED APPS AT WORK — the App API, cards, consents (contracts §4–§5)
 * ============================================================================
 *
 * `interop.ts` is the REGISTRY (what interop-admin writes); this is what the
 * apps then DO: post into the groups they are installed in, keep the card on
 * such a post up to date, and the person's own list of apps they let in.
 *
 * Who runs these. The App API acts as the app's bot account
 * (`connected_apps.bot_user_id`) or, for `author.type = "user"`, as the person
 * — so posts, cards and consents go through their ordinary policies
 * (posts_all, app_cards_all, connected_app_consents_*). `app_posts` has no RLS
 * (drizzle/0116) and is only ever reached by the App API.
 *
 * The registry tables are world-readable (drizzle/0113), so the app rows read
 * here carry the secrets' ciphertext and hash: nothing in this file is ever
 * serialized whole.
 */

export interface InstalledGroupRow {
  id: number;
  legacySlug: string | null;
  name: string;
  parentId: number | null;
  baseLocation: string | null;
}

/** The live groups `appId` is installed in, oldest install first. */
export async function installedGroups(
  ctx: DataContext,
  appId: number,
): Promise<InstalledGroupRow[]> {
  return ctx.tx
    .select({
      id: groups.id,
      legacySlug: groups.legacySlug,
      name: groups.name,
      parentId: groups.parentId,
      baseLocation: groups.baseLocation,
    })
    .from(connectedAppGroups)
    .innerJoin(groups, eq(groups.id, connectedAppGroups.groupId))
    .where(
      and(
        eq(connectedAppGroups.appId, appId),
        isNull(groups.deletedAt),
        groupExists(groups.id, ctx.viewer.id),
      ),
    )
    .orderBy(connectedAppGroups.installedAt, groups.id);
}

export interface InstalledMembershipRow {
  id: number;
  legacySlug: string | null;
  name: string;
  role: "member" | "moderator" | "admin";
}

/**
 * The groups `appId` is installed in where `userId` is an active member (a
 * suspended member is `active` with `suspended_until` set, so they count). Run
 * as that person: the `groups` claim.
 */
export async function installedMemberships(
  ctx: DataContext,
  appId: number,
  userId: number,
): Promise<InstalledMembershipRow[]> {
  return ctx.tx
    .select({ id: groups.id, legacySlug: groups.legacySlug, name: groups.name, role: memberships.role })
    .from(connectedAppGroups)
    .innerJoin(groups, eq(groups.id, connectedAppGroups.groupId))
    .innerJoin(memberships, eq(memberships.groupId, groups.id))
    .where(
      and(
        eq(connectedAppGroups.appId, appId),
        eq(memberships.userId, userId),
        eq(memberships.status, "active"),
        isNull(groups.deletedAt),
      ),
    )
    .orderBy(groups.id);
}

export async function isInstalled(
  ctx: DataContext,
  appId: number,
  groupId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(connectedAppGroups)
    .where(and(eq(connectedAppGroups.appId, appId), eq(connectedAppGroups.groupId, groupId)))
    .limit(1);
  return rows.length > 0;
}

/**
 * The apps installed in a group that can hear about it: a webhook and its
 * secret, and not switched off — nothing new is enqueued for a disabled app.
 */
export async function webhookAppsInstalledIn(
  ctx: DataContext,
  groupId: number,
): Promise<{ id: number }[]> {
  return ctx.tx
    .select({ id: connectedApps.id })
    .from(connectedAppGroups)
    .innerJoin(connectedApps, eq(connectedApps.id, connectedAppGroups.appId))
    .where(
      and(
        eq(connectedAppGroups.groupId, groupId),
        isNull(connectedApps.disabledAt),
        sql`${connectedApps.webhookUrl} IS NOT NULL`,
        sql`${connectedApps.webhookSecretEnc} IS NOT NULL`,
      ),
    );
}

/**
 * Where a just-published post lives, who wrote it, and whether the top of its
 * thread (`rootId`, the post itself for a post) is out where every member sees
 * it: published, not held or hidden, not deleted. For `dk.theta.group.posted`.
 */
export async function postOrigin(
  ctx: DataContext,
  postId: number,
  rootId: number,
): Promise<{ containerType: string; groupId: number | null; viaAppId: number | null; rootVisible: boolean } | null> {
  const rows = await ctx.tx
    .select({
      containerType: posts.containerType,
      groupId: posts.groupId,
      viaAppId: posts.viaAppId,
      rootVisible: sql<boolean>`EXISTS (
        SELECT 1 FROM posts r
         WHERE r.id = ${rootId}
           AND r.published_at IS NOT NULL
           AND r.hidden_at IS NULL
           AND r.deleted_at IS NULL)`,
    })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);
  return rows[0] ?? null;
}

/** A group's address for an app: its legacy slug, or its id when it has none. */
export async function groupRefFor(
  ctx: DataContext,
  groupId: number,
): Promise<{ id: number; slug: string } | null> {
  const rows = await ctx.tx
    .select({ id: groups.id, legacySlug: groups.legacySlug })
    .from(groups)
    .where(and(eq(groups.id, groupId), groupExists(groups.id, ctx.viewer.id)))
    .limit(1);
  const row = rows[0];
  return row ? { id: row.id, slug: row.legacySlug ?? String(row.id) } : null;
}

/**
 * Serialise two App API requests with the same idempotency key, so the second
 * waits for the first to commit and then finds its post rather than racing it
 * into a second one. Transaction-scoped: released at COMMIT or ROLLBACK.
 */
export async function lockAppKey(ctx: DataContext, appId: number, key: string): Promise<void> {
  await ctx.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`app-post:${appId}:${key}`}::text, 0))`,
  );
}

/** The post an earlier request with this key made, or null. */
export async function findAppPost(
  ctx: DataContext,
  appId: number,
  externalId: string,
): Promise<number | null> {
  const rows = await ctx.tx
    .select({ postId: appPosts.postId })
    .from(appPosts)
    .where(and(eq(appPosts.appId, appId), eq(appPosts.externalId, externalId)))
    .limit(1);
  return rows[0]?.postId ?? null;
}

export async function insertAppPost(
  ctx: DataContext,
  input: { appId: number; externalId: string; postId: number },
): Promise<void> {
  await ctx.tx.insert(appPosts).values(input);
}

/** The group a post lives in, if the viewer can see it. */
export async function postGroupId(ctx: DataContext, postId: number): Promise<number | null> {
  const rows = await ctx.tx
    .select({ groupId: posts.groupId })
    .from(posts)
    .where(and(eq(posts.id, postId), isNull(posts.deletedAt), isNull(posts.parentId)))
    .limit(1);
  return rows[0]?.groupId ?? null;
}

/**
 * Where a comment lives: its group and the top of its thread, if the viewer
 * can see the group. For the URL a repeated `POST /app/posts/:id/comments`
 * answers with (apps/comments.ts), read as the app.
 */
export async function commentPlace(
  ctx: DataContext,
  commentId: number,
): Promise<{ groupId: number; rootId: number } | null> {
  const rows = await ctx.tx
    .select({ groupId: posts.groupId, rootId: rootPostIdSql(commentId) })
    .from(posts)
    .where(and(eq(posts.id, commentId), isNull(posts.deletedAt)))
    .limit(1);
  const row = rows[0];
  return row?.groupId == null ? null : { groupId: row.groupId, rootId: Number(row.rootId) };
}

export interface AppCardRow {
  id: number;
  appId: number;
  externalId: string;
  postId: number;
  card: Record<string, unknown>;
  version: number;
  updatedAt: Date;
}

const cardColumns = {
  id: appCards.id,
  appId: appCards.appId,
  externalId: appCards.externalId,
  postId: appCards.postId,
  card: appCards.card,
  version: appCards.version,
  updatedAt: appCards.updatedAt,
};

/** An app's card by its own key — as the app's bot, under `app_cards_all`. */
export async function findCardByExternalId(
  ctx: DataContext,
  appId: number,
  externalId: string,
): Promise<AppCardRow | null> {
  const rows = await ctx.tx
    .select(cardColumns)
    .from(appCards)
    .where(and(eq(appCards.appId, appId), eq(appCards.externalId, externalId)))
    .limit(1);
  return rows[0] ?? null;
}

/** The card on a post the viewer can see (the policy is the post's), or null. */
export async function findCardByPostId(ctx: DataContext, postId: number): Promise<AppCardRow | null> {
  const rows = await ctx.tx
    .select(cardColumns)
    .from(appCards)
    .innerJoin(posts, eq(posts.id, appCards.postId))
    .where(and(eq(appCards.postId, postId), isNull(posts.deletedAt)))
    .limit(1);
  return rows[0] ?? null;
}

export async function insertCard(
  ctx: DataContext,
  input: { appId: number; externalId: string; postId: number; card: Record<string, unknown> },
): Promise<void> {
  await ctx.tx.insert(appCards).values(input);
}

/** Replace a card wholesale; the version moves on by one. Returns the new row. */
export async function replaceCard(
  ctx: DataContext,
  cardId: number,
  card: Record<string, unknown>,
): Promise<AppCardRow | null> {
  const rows = await ctx.tx
    .update(appCards)
    .set({ card, version: sql`${appCards.version} + 1`, updatedAt: new Date() })
    .where(eq(appCards.id, cardId))
    .returning(cardColumns);
  return rows[0] ?? null;
}

export interface PostAppExtrasRow {
  postId: number;
  authorId: number | null;
  /** The app the post came in through (`posts.via_app_id`), or the card's app. */
  app: {
    id: number;
    name: string;
    logoUrl: string | null;
    botUserId: number | null;
    /** Switched off: the card loses its buttons (modules/interop/apps/cards.ts). */
    disabled: boolean;
  } | null;
  viaApp: boolean;
  card: AppCardRow | null;
}

/**
 * THE APP HALF OF A PAGE OF CARDS — one statement for the page, batched like
 * every other side table in `modules/content/assemble.ts`. Only posts that
 * came in through an app or carry a card come back; the rows were already
 * selected as visible by the hydrate, and the post's policy applies again here.
 */
export async function appExtrasFor(
  ctx: DataContext,
  postIds: number[],
): Promise<Map<number, PostAppExtrasRow>> {
  if (postIds.length === 0) return new Map();
  const rows = await ctx.tx
    .select({
      postId: posts.id,
      authorId: posts.authorId,
      viaAppId: posts.viaAppId,
      appId: connectedApps.id,
      appName: connectedApps.name,
      appLogoUrl: connectedApps.logoUrl,
      appBotUserId: connectedApps.botUserId,
      appDisabledAt: connectedApps.disabledAt,
      cardId: appCards.id,
      cardAppId: appCards.appId,
      cardExternalId: appCards.externalId,
      card: appCards.card,
      cardVersion: appCards.version,
      cardUpdatedAt: appCards.updatedAt,
    })
    .from(posts)
    .leftJoin(appCards, eq(appCards.postId, posts.id))
    .leftJoin(
      connectedApps,
      sql`${connectedApps.id} = COALESCE(${posts.viaAppId}, ${appCards.appId})`,
    )
    .where(
      and(
        inArray(posts.id, postIds),
        sql`(${posts.viaAppId} IS NOT NULL OR ${appCards.id} IS NOT NULL)`,
      ),
    );
  return new Map(
    rows.map((r) => [
      r.postId,
      {
        postId: r.postId,
        authorId: r.authorId,
        viaApp: r.viaAppId != null,
        app:
          r.appId == null || r.appName == null
            ? null
            : {
                id: r.appId,
                name: r.appName,
                logoUrl: r.appLogoUrl,
                botUserId: r.appBotUserId,
                disabled: r.appDisabledAt != null,
              },
        card:
          r.cardId == null || r.cardAppId == null || r.cardExternalId == null || r.card == null
            ? null
            : {
                id: r.cardId,
                appId: r.cardAppId,
                externalId: r.cardExternalId,
                postId: r.postId,
                card: r.card,
                version: r.cardVersion ?? 1,
                updatedAt: r.cardUpdatedAt ?? new Date(0),
              },
      },
    ]),
  );
}

export interface CommentedAppPostRow {
  rootId: number;
  groupId: number;
  appId: number;
  /** The key the app made the post with (`app_posts`), else the card's. */
  externalId: string | null;
  replyCount: number;
  comment: {
    id: number;
    authorName: string | null;
    isAnonymous: boolean;
    bodyHtml: string;
    createdAt: Date;
  };
}

/**
 * A comment on a post that came in through an app — what
 * `dk.theta.post.commented` (contracts §5) is built from. `null` when the root
 * is an ordinary post (the common case: one indexed probe and nothing else),
 * and when its app is switched off: nothing new is enqueued for that app.
 */
export async function commentedAppPost(
  ctx: DataContext,
  input: { commentId: number; rootId: number },
): Promise<CommentedAppPostRow | null> {
  const rows = await ctx.tx.execute<{
    root_id: string | number;
    group_id: string | number;
    app_id: string | number;
    external_id: string | null;
    reply_count: number;
    comment_id: string | number;
    author_name: string | null;
    is_anonymous: boolean;
    body_html: string;
    created_at: Date | string;
  }>(sql`
    SELECT r.id AS root_id, r.group_id, r.via_app_id AS app_id,
           COALESCE(
             (SELECT regexp_replace(ap.external_id, '^(post|card):', '') FROM app_posts ap
               WHERE ap.post_id = r.id AND ap.app_id = r.via_app_id
               ORDER BY ap.created_at LIMIT 1),
             (SELECT ac.external_id FROM app_cards ac WHERE ac.post_id = r.id)
           ) AS external_id,
           r.reply_count,
           c.id AS comment_id, u.name AS author_name, c.is_anonymous, c.body_html, c.created_at
      FROM posts r
      JOIN connected_apps a ON a.id = r.via_app_id AND a.disabled_at IS NULL
      JOIN posts c ON c.id = ${input.commentId}
      LEFT JOIN users u ON u.id = c.author_id
     WHERE r.id = ${input.rootId}
       AND r.via_app_id IS NOT NULL
       AND r.deleted_at IS NULL
  `);
  const row = [...rows][0];
  if (!row) return null;
  return {
    rootId: Number(row.root_id),
    groupId: Number(row.group_id),
    appId: Number(row.app_id),
    externalId: row.external_id,
    replyCount: Number(row.reply_count),
    comment: {
      id: Number(row.comment_id),
      authorName: row.author_name,
      isAnonymous: row.is_anonymous,
      bodyHtml: row.body_html,
      createdAt: new Date(row.created_at),
    },
  };
}

/**
 * The live, non-bot accounts among `ids`, with their names — whom an app may
 * notify, and who pressed a button. An identity read (src/data/README.md).
 */
export async function liveUsers(
  ctx: DataContext,
  ids: number[],
): Promise<Map<number, { name: string | null }>> {
  if (ids.length === 0) return new Map();
  const rows = await ctx.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(inArray(users.id, ids), isNull(users.deletedAt), eq(users.isBot, false)));
  return new Map(rows.map((r) => [r.id, { name: r.name }]));
}

/**
 * Of `ids`, the live non-bot accounts an app may NOTIFY: those with a live
 * consent to the app, or an active membership in a group the app is installed
 * in (contracts §4 — an app reaches its own people, not everyone on Theta).
 * Read as the app's bot: the consent arm is `connected_app_consents_app_select`,
 * the membership arm `memberships_select` for a member of those groups.
 */
export async function notifiableUsers(
  ctx: DataContext,
  appId: number,
  ids: number[],
): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const USERS_ID = sql`"users"."id"`;
  const rows = await ctx.tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        inArray(users.id, ids),
        isNull(users.deletedAt),
        eq(users.isBot, false),
        sql`(
          EXISTS (SELECT 1 FROM connected_app_consents c
                   WHERE c.user_id = ${USERS_ID} AND c.app_id = ${appId} AND c.revoked_at IS NULL)
          OR EXISTS (SELECT 1 FROM memberships m
                       JOIN connected_app_groups cg ON cg.group_id = m.group_id AND cg.app_id = ${appId}
                       JOIN groups g ON g.id = m.group_id AND g.deleted_at IS NULL
                      WHERE m.user_id = ${USERS_ID} AND m.status = 'active')
        )`,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

export interface MyConsentRow {
  appId: number;
  slug: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  disabledAt: Date | null;
  scopes: string[];
  grantedAt: Date;
}

/**
 * The apps the viewer has let in and not revoked, newest first. Own rows only
 * (RLS). A disabled app is still listed: the person can still withdraw.
 */
export async function myConsents(ctx: DataContext): Promise<MyConsentRow[]> {
  if (ctx.viewer.id == null) return [];
  return ctx.tx
    .select({
      appId: connectedApps.id,
      slug: connectedApps.slug,
      name: connectedApps.name,
      description: connectedApps.description,
      logoUrl: connectedApps.logoUrl,
      disabledAt: connectedApps.disabledAt,
      scopes: connectedAppConsents.scopes,
      grantedAt: connectedAppConsents.grantedAt,
    })
    .from(connectedAppConsents)
    .innerJoin(connectedApps, eq(connectedApps.id, connectedAppConsents.appId))
    .where(
      and(eq(connectedAppConsents.userId, ctx.viewer.id), isNull(connectedAppConsents.revokedAt)),
    )
    .orderBy(sql`${connectedAppConsents.grantedAt} DESC`);
}

/**
 * "Fjern adgang": the viewer's live consent to the app `slug` is revoked. False when there is none.
 *
 * The app's access ends now, not when its tokens expire (OSO-2333): in the
 * same transaction, everything oidc-provider holds for this person AND this
 * app goes. Its grants, access tokens, codes and refresh tokens all carry
 * `accountId` and `clientId` in `oidc_payloads.payload` (oidc-provider 9.x,
 * as `interopRepo.deleteOidcPayloadsForClient` reads them), and the person's
 * provider session drops its entry for the app. `oidc_payloads` has no RLS
 * (src/data/oidc.ts), so the viewer's own transaction may do it. The app's
 * own client-credentials tokens name no account and stay.
 */
export async function revokeMyConsent(ctx: DataContext, slug: string): Promise<boolean> {
  if (ctx.viewer.id == null) return false;
  const rows = await ctx.tx
    .update(connectedAppConsents)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(connectedAppConsents.userId, ctx.viewer.id),
        isNull(connectedAppConsents.revokedAt),
        sql`${connectedAppConsents.appId} = (SELECT id FROM connected_apps WHERE slug = ${slug})`,
      ),
    )
    .returning({ clientId: sql<string>`(SELECT client_id FROM connected_apps WHERE id = ${connectedAppConsents.appId})` });
  if (rows.length === 0) return false;

  // The person's OIDC `sub` (`subForUser`, modules/interop/oidc/account.ts).
  const sub = String(ctx.viewer.id);
  const { clientId } = rows[0]!;
  await ctx.tx
    .delete(oidcPayloads)
    .where(
      and(
        sql`${oidcPayloads.payload} ->> 'accountId' = ${sub}`,
        sql`${oidcPayloads.payload} ->> 'clientId' = ${clientId}`,
      ),
    );
  await ctx.tx
    .update(oidcPayloads)
    .set({ payload: sql`${oidcPayloads.payload} #- ARRAY['authorizations', ${clientId}::text]` })
    .where(
      and(
        eq(oidcPayloads.type, "Session"),
        sql`${oidcPayloads.payload} ->> 'accountId' = ${sub}`,
        sql`jsonb_exists(${oidcPayloads.payload} -> 'authorizations', ${clientId}::text)`,
      ),
    );
  return true;
}
