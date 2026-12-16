import { and, eq, inArray, isNull, sql, TransactionRollbackError } from "drizzle-orm";
import { forgetSessionsOf } from "../auth/session-cache.ts";
import {
  connectedAppGroups,
  connectedApps,
  groupVerificationRules,
  groups,
  memberships,
  oidcPayloads,
  userVerifications,
  users,
  verificationProviders,
} from "../db/schema/index.ts";
import type { DataContext } from "./context.ts";

/**
 * ============================================================================
 * THE INTEROP REGISTRY — connected apps, verification providers, group rules
 * ============================================================================
 *
 * What `tools/interop-admin.ts` writes (through `modules/interop/admin.ts`, on
 * the owner connection) and what the interop flows read. The registry tables'
 * write policies admit platform admins only (drizzle/0113), so every writer
 * here is an admin path; the reads are open. RLS decisions per table:
 * src/modules/interop/README.md.
 *
 * Secrets arrive here already hashed or encrypted (modules/interop/secrets.ts):
 * this layer never sees a plaintext secret.
 */

export interface ConnectedAppRow {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  logoUrl: string | null;
  clientId: string;
  clientSecretHash: string;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  webhookUrl: string | null;
  webhookSecretEnc: string | null;
  botUserId: number | null;
  createdAt: Date;
  /** NULL is enabled (drizzle/0117). */
  disabledAt: Date | null;
}

export async function findConnectedAppBySlug(
  ctx: DataContext,
  slug: string,
): Promise<ConnectedAppRow | null> {
  const rows = await ctx.tx.select().from(connectedApps).where(eq(connectedApps.slug, slug));
  return rows[0] ?? null;
}

export async function findConnectedAppById(
  ctx: DataContext,
  id: number,
): Promise<ConnectedAppRow | null> {
  const rows = await ctx.tx.select().from(connectedApps).where(eq(connectedApps.id, id));
  return rows[0] ?? null;
}

export async function findConnectedAppByClientId(
  ctx: DataContext,
  clientId: string,
): Promise<ConnectedAppRow | null> {
  const rows = await ctx.tx.select().from(connectedApps).where(eq(connectedApps.clientId, clientId));
  return rows[0] ?? null;
}

/**
 * What a config file says about an app. Not `disabled_at`: an apply never
 * switches an app on or off — `disable`/`enable` are the only switches.
 */
export type ConnectedAppInput = Omit<ConnectedAppRow, "id" | "botUserId" | "createdAt" | "disabledAt">;

/** Insert or update by `slug`. The bot account is set separately (`setConnectedAppBot`). */
export async function upsertConnectedApp(
  ctx: DataContext,
  input: ConnectedAppInput,
): Promise<{ id: number; botUserId: number | null }> {
  const { slug: _slug, ...changes } = input;
  const rows = await ctx.tx
    .insert(connectedApps)
    .values(input)
    .onConflictDoUpdate({ target: connectedApps.slug, set: changes })
    .returning({ id: connectedApps.id, botUserId: connectedApps.botUserId });
  return rows[0]!;
}

export async function setConnectedAppBot(
  ctx: DataContext,
  appId: number,
  botUserId: number,
): Promise<void> {
  await ctx.tx.update(connectedApps).set({ botUserId }).where(eq(connectedApps.id, appId));
}

/** Idempotent: installing twice keeps the first `installed_at`. */
export async function installConnectedApp(
  ctx: DataContext,
  appId: number,
  groupId: number,
): Promise<void> {
  await ctx.tx.insert(connectedAppGroups).values({ appId, groupId }).onConflictDoNothing();
}

/**
 * An app's bot keeps the app's name: `first_name` is the whole name, as for a
 * group bot (`modules/bots/lifecycle.ts`). Only ever touches an `is_bot` row.
 */
export async function renameBotAccount(
  ctx: DataContext,
  userId: number,
  name: string,
): Promise<void> {
  await ctx.tx
    .update(users)
    .set({ firstName: name, lastName: null })
    .where(and(eq(users.id, userId), eq(users.isBot, true)));
  forgetSessionsOf(ctx.tx, userId);
}

/**
 * An active plain membership, unless the account already has a row in the
 * group — whatever that row says (a moderator may have banned the bot) stands.
 */
export async function ensureBotMembership(
  ctx: DataContext,
  userId: number,
  groupId: number,
): Promise<void> {
  await ctx.tx
    .insert(memberships)
    .values({ userId, groupId, status: "active", role: "member", joinedAt: new Date() })
    .onConflictDoNothing();
}

export interface VerificationProviderRow {
  id: number;
  slug: string;
  name: string;
  shortName: string;
  issuer: string;
  clientId: string;
  clientSecretEnc: string;
  scopes: string;
  badgeClaim: string | null;
  verifyLabel: string;
  signupLabel: string | null;
  webhookSecretEnc: string | null;
  createdAt: Date;
  /** NULL is enabled (drizzle/0117). */
  disabledAt: Date | null;
}

export async function findVerificationProviderBySlug(
  ctx: DataContext,
  slug: string,
): Promise<VerificationProviderRow | null> {
  const rows = await ctx.tx
    .select()
    .from(verificationProviders)
    .where(eq(verificationProviders.slug, slug));
  return rows[0] ?? null;
}

/** As for apps: an apply leaves `disabled_at` alone. */
export type VerificationProviderInput = Omit<VerificationProviderRow, "id" | "createdAt" | "disabledAt">;

export async function upsertVerificationProvider(
  ctx: DataContext,
  input: VerificationProviderInput,
): Promise<{ id: number }> {
  const { slug: _slug, ...changes } = input;
  const rows = await ctx.tx
    .insert(verificationProviders)
    .values(input)
    .onConflictDoUpdate({ target: verificationProviders.slug, set: changes })
    .returning({ id: verificationProviders.id });
  return rows[0]!;
}

/** One rule per (group, provider, kind, claim path); a re-run updates `equals`. */
export async function upsertGroupVerificationRule(
  ctx: DataContext,
  input: {
    groupId: number;
    providerId: number;
    kind: "require" | "auto_join";
    claimPath: string;
    equals: unknown;
  },
): Promise<{ id: number }> {
  const rows = await ctx.tx
    .insert(groupVerificationRules)
    .values(input)
    .onConflictDoUpdate({
      target: [
        groupVerificationRules.groupId,
        groupVerificationRules.providerId,
        groupVerificationRules.kind,
        groupVerificationRules.claimPath,
      ],
      set: { equals: input.equals },
    })
    .returning({ id: groupVerificationRules.id });
  return rows[0]!;
}

/**
 * Group refs as configuration names them: an all-digit ref is the group's id,
 * anything else its `legacy_slug` (case-insensitive, as `loadGroupAccessByRef`
 * matches it). Deleted groups do not resolve. Refs that match nothing are
 * simply absent from the map.
 */
export async function findGroupIdsByRefs(
  ctx: DataContext,
  refs: string[],
): Promise<Map<string, number>> {
  const ids = refs.filter((r) => /^[0-9]+$/.test(r)).map(Number);
  const slugs = refs.filter((r) => !/^[0-9]+$/.test(r)).map((r) => r.toLowerCase());
  const found = new Map<string, number>();
  if (ids.length > 0) {
    const rows = await ctx.tx
      .select({ id: groups.id })
      .from(groups)
      .where(and(inArray(groups.id, ids), sql`${groups.deletedAt} IS NULL`));
    for (const r of rows) found.set(String(r.id), r.id);
  }
  if (slugs.length > 0) {
    const rows = await ctx.tx
      .select({ id: groups.id, slug: sql<string>`lower(${groups.legacySlug})` })
      .from(groups)
      .where(and(inArray(sql`lower(${groups.legacySlug})`, slugs), sql`${groups.deletedAt} IS NULL`));
    for (const r of rows) found.set(r.slug, r.id);
  }
  return new Map(
    refs.flatMap((r) => {
      const id = found.get(/^[0-9]+$/.test(r) ? r : r.toLowerCase());
      return id === undefined ? [] : [[r, id] as const];
    }),
  );
}

// --- Switching off and removing (interop-admin disable / enable / remove) -----
//
// What `modules/interop/admin.ts` runs for the operator, on the owner
// connection. The principles (the module's README): a DISABLED app or provider
// stops talking to the world and Theta keeps everything it knows; REMOVING
// configuration never removes a person from a group.

/**
 * Run `fn`, and when `dryRun` undo everything it wrote: it runs inside a
 * savepoint that is rolled back. The dry run is therefore the real removal —
 * the same statements, the same row counts — that is never kept, rather than
 * a second set of queries that could drift from the first.
 */
export async function withDryRun<T>(
  ctx: DataContext,
  dryRun: boolean,
  fn: (ctx: DataContext) => Promise<T>,
): Promise<T> {
  if (!dryRun) return fn(ctx);
  let result: { value: T } | null = null;
  try {
    await ctx.tx.transaction(async (tx) => {
      result = { value: await fn({ ...ctx, tx }) };
      tx.rollback();
    });
  } catch (err) {
    if (!(err instanceof TransactionRollbackError) || result === null) throw err;
  }
  return (result as { value: T } | null)!.value;
}

/**
 * Switch an app off (`disabled_at` set — kept as it was when it already was)
 * or on (cleared). Null when there is no app with that slug.
 */
export async function setConnectedAppDisabled(
  ctx: DataContext,
  slug: string,
  disabled: boolean,
): Promise<{ slug: string; disabledAt: Date | null } | null> {
  const rows = await ctx.tx
    .update(connectedApps)
    .set({ disabledAt: disabled ? sql`COALESCE(${connectedApps.disabledAt}, now())` : null })
    .where(eq(connectedApps.slug, slug))
    .returning({ slug: connectedApps.slug, disabledAt: connectedApps.disabledAt });
  return rows[0] ?? null;
}

/** As `setConnectedAppDisabled`, for a verification provider. */
export async function setVerificationProviderDisabled(
  ctx: DataContext,
  slug: string,
  disabled: boolean,
): Promise<{ slug: string; disabledAt: Date | null } | null> {
  const rows = await ctx.tx
    .update(verificationProviders)
    .set({ disabledAt: disabled ? sql`COALESCE(${verificationProviders.disabledAt}, now())` : null })
    .where(eq(verificationProviders.slug, slug))
    .returning({ slug: verificationProviders.slug, disabledAt: verificationProviders.disabledAt });
  return rows[0] ?? null;
}

/**
 * What deleting the app's row takes with it through the foreign keys
 * (drizzle/0113, 0116): installations, consents, cards and `app_posts` are
 * deleted, and the posts it made lose their `via_app_id`. Counted before the
 * delete, in the same transaction, because a cascade reports nothing.
 */
export async function countConnectedAppDependents(
  ctx: DataContext,
  appId: number,
): Promise<{ installations: number; consents: number; cards: number; appPosts: number; viaPosts: number }> {
  const rows = await ctx.tx.execute<Record<string, string | number>>(sql`
    SELECT (SELECT count(*) FROM connected_app_groups WHERE app_id = ${appId}) AS installations,
           (SELECT count(*) FROM connected_app_consents WHERE app_id = ${appId}) AS consents,
           (SELECT count(*) FROM app_cards WHERE app_id = ${appId}) AS cards,
           (SELECT count(*) FROM app_posts WHERE app_id = ${appId}) AS app_posts,
           (SELECT count(*) FROM posts WHERE via_app_id = ${appId}) AS via_posts`);
  const r = [...rows][0]!;
  return {
    installations: Number(r.installations),
    consents: Number(r.consents),
    cards: Number(r.cards),
    appPosts: Number(r.app_posts),
    viaPosts: Number(r.via_posts),
  };
}

/** Delete the app's row; its dependents follow by foreign key (see above). */
export async function deleteConnectedApp(ctx: DataContext, appId: number): Promise<boolean> {
  const rows = await ctx.tx
    .delete(connectedApps)
    .where(eq(connectedApps.id, appId))
    .returning({ id: connectedApps.id });
  return rows.length > 0;
}

/**
 * Forget everything oidc-provider holds for one client (`oidc_payloads`,
 * whose `payload` is the library's own object — oidc-provider 9.x):
 *
 *  - every token model and the grant carry `clientId` (lib/models/base_token.js,
 *    grant.js): access and client-credentials tokens, codes, refresh tokens,
 *    grants — deleted;
 *  - an `Interaction` names its client in `params.client_id` — deleted;
 *  - a `Session` is the person's, shared by every app they signed in to, and
 *    keeps one entry per client in `authorizations` — only that entry goes.
 *
 * `PushedAuthorizationRequest` rows are left on purpose: their client sits
 * inside the request JWT rather than in a column or key we could match, they
 * live about 60 s, and without the client they are dead — the authorization
 * they would start cannot find it.
 */
export async function deleteOidcPayloadsForClient(
  ctx: DataContext,
  clientId: string,
): Promise<{ tokens: number; interactions: number; sessions: number }> {
  const tokens = await ctx.tx
    .delete(oidcPayloads)
    .where(sql`${oidcPayloads.payload} ->> 'clientId' = ${clientId}`)
    .returning({ id: oidcPayloads.id });
  const interactions = await ctx.tx
    .delete(oidcPayloads)
    .where(
      and(
        eq(oidcPayloads.type, "Interaction"),
        sql`${oidcPayloads.payload} -> 'params' ->> 'client_id' = ${clientId}`,
      ),
    )
    .returning({ id: oidcPayloads.id });
  const sessions = await ctx.tx
    .update(oidcPayloads)
    .set({ payload: sql`${oidcPayloads.payload} #- ARRAY['authorizations', ${clientId}::text]` })
    .where(
      and(
        eq(oidcPayloads.type, "Session"),
        sql`jsonb_exists(${oidcPayloads.payload} -> 'authorizations', ${clientId}::text)`,
      ),
    )
    .returning({ id: oidcPayloads.id });
  return { tokens: tokens.length, interactions: interactions.length, sessions: sessions.length };
}

/**
 * Take an app's bot account out of its groups — all of them, or one — so a
 * removed app's bot leaves the member lists. The account itself stays: it
 * authored posts. A BANNED row stays too, as `ensureBotMembership` leaves it:
 * it is a moderator's decision, and deleting it would be a way back in if the
 * app were ever configured again. Only ever touches an `is_bot` account.
 */
export async function deleteBotMemberships(
  ctx: DataContext,
  botUserId: number,
  groupId?: number,
): Promise<number> {
  const rows = await ctx.tx
    .delete(memberships)
    .where(
      and(
        eq(memberships.userId, botUserId),
        sql`${memberships.status} <> 'banned'`,
        groupId === undefined ? undefined : eq(memberships.groupId, groupId),
        sql`EXISTS (SELECT 1 FROM users u WHERE u.id = ${botUserId} AND u.is_bot)`,
      ),
    )
    .returning({ id: memberships.id });
  return rows.length;
}

/**
 * Queued `theta.app-webhook` deliveries for an app, in pg-boss's own table —
 * the ones that will now end unsent: `created` and `retry`, not yet started.
 * An `active` one may be sending this moment and is not counted. Null when they cannot be counted (no
 * queue schema in this database, or no right to read it): the count is
 * information for the operator, never a reason to fail the removal, so it runs
 * in its own savepoint.
 */
export async function countQueuedAppWebhookJobs(
  ctx: DataContext,
  input: { appId: number; queue: string; schema: string },
): Promise<number | null> {
  try {
    return await ctx.tx.transaction(async (tx) => {
      const present = [
        ...(await tx.execute<{ present: boolean }>(
          sql`SELECT to_regclass(${`${input.schema}.job`}) IS NOT NULL AS present`,
        )),
      ][0];
      if (!present?.present) return null;
      const rows = await tx.execute<{ n: string | number }>(sql`
        SELECT count(*) AS n FROM ${sql.identifier(input.schema)}.job
         WHERE name = ${input.queue}
           AND state::text IN ('created', 'retry')
           AND data ->> 'appId' = ${String(input.appId)}`);
      return Number([...rows][0]?.n ?? 0);
    });
  } catch {
    return null;
  }
}

/** Uninstall an app from one group. False when it was not installed there. */
export async function uninstallConnectedApp(
  ctx: DataContext,
  appId: number,
  groupId: number,
): Promise<boolean> {
  const rows = await ctx.tx
    .delete(connectedAppGroups)
    .where(and(eq(connectedAppGroups.appId, appId), eq(connectedAppGroups.groupId, groupId)))
    .returning({ appId: connectedAppGroups.appId });
  return rows.length > 0;
}

/** One rule by its natural key — what `interop-admin` upserts on. */
export async function findGroupVerificationRule(
  ctx: DataContext,
  key: { groupId: number; providerId: number; kind: "require" | "auto_join"; claimPath: string },
): Promise<{ id: number } | null> {
  const rows = await ctx.tx
    .select({ id: groupVerificationRules.id })
    .from(groupVerificationRules)
    .where(
      and(
        eq(groupVerificationRules.groupId, key.groupId),
        eq(groupVerificationRules.providerId, key.providerId),
        eq(groupVerificationRules.kind, key.kind),
        eq(groupVerificationRules.claimPath, key.claimPath),
      ),
    );
  return rows[0] ?? null;
}

export async function deleteGroupVerificationRule(ctx: DataContext, ruleId: number): Promise<boolean> {
  const rows = await ctx.tx
    .delete(groupVerificationRules)
    .where(eq(groupVerificationRules.id, ruleId))
    .returning({ id: groupVerificationRules.id });
  return rows.length > 0;
}

/**
 * What deleting a provider takes with it by foreign key: its verifications
 * (every row, revoked ones too; `live` says how many counted) and its rules,
 * with the groups those rules were in.
 */
export async function countVerificationProviderDependents(
  ctx: DataContext,
  providerId: number,
): Promise<{ verifications: number; liveVerifications: number; rules: number; ruleGroupIds: number[] }> {
  const rows = await ctx.tx.execute<Record<string, string | number | null>>(sql`
    SELECT (SELECT count(*) FROM user_verifications WHERE provider_id = ${providerId}) AS verifications,
           (SELECT count(*) FROM user_verifications
             WHERE provider_id = ${providerId} AND revoked_at IS NULL) AS live,
           (SELECT count(*) FROM group_verification_rules WHERE provider_id = ${providerId}) AS rules`);
  const r = [...rows][0]!;
  const groupRows = await ctx.tx
    .selectDistinct({ groupId: groupVerificationRules.groupId })
    .from(groupVerificationRules)
    .where(eq(groupVerificationRules.providerId, providerId))
    .orderBy(groupVerificationRules.groupId);
  return {
    verifications: Number(r.verifications),
    liveVerifications: Number(r.live),
    rules: Number(r.rules),
    ruleGroupIds: groupRows.map((g) => g.groupId),
  };
}

/** Delete a provider; its verifications and rules follow by foreign key. */
export async function deleteVerificationProvider(ctx: DataContext, providerId: number): Promise<boolean> {
  const rows = await ctx.tx
    .delete(verificationProviders)
    .where(eq(verificationProviders.id, providerId))
    .returning({ id: verificationProviders.id });
  return rows.length > 0;
}

/** Whether a group still has an `auto_join` rule over any provider. */
export async function hasAutoJoinRule(ctx: DataContext, groupId: number): Promise<boolean> {
  const rows = await ctx.tx
    .select({ one: sql<number>`1` })
    .from(groupVerificationRules)
    .where(and(eq(groupVerificationRules.groupId, groupId), eq(groupVerificationRules.kind, "auto_join")))
    .limit(1);
  return rows.length > 0;
}

/**
 * The ACTIVE memberships the rules made in a group (`source = 'verification'`)
 * become manual ones (`source = NULL`) — all of them, or those of `userIds`:
 * nobody is removed, and no later rules run may remove them, because the
 * rules only ever touch their own rows. Active only, as the rules run: it
 * removes only active rows, so a banned or pending rule-made row is at no
 * risk and is left as it is. Returns how many.
 */
export async function makeVerificationMembershipsManual(
  ctx: DataContext,
  groupId: number,
  userIds?: number[],
): Promise<number> {
  if (userIds?.length === 0) return 0;
  const rows = await ctx.tx
    .update(memberships)
    .set({ source: null })
    .where(
      and(
        eq(memberships.groupId, groupId),
        eq(memberships.source, "verification"),
        eq(memberships.status, "active"),
        userIds === undefined ? undefined : inArray(memberships.userId, userIds),
      ),
    )
    .returning({ id: memberships.id });
  return rows.length;
}

/** Who is an active member of a group by the rules (`source = 'verification'`). */
export async function verificationMemberIds(ctx: DataContext, groupId: number): Promise<number[]> {
  const rows = await ctx.tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.groupId, groupId),
        eq(memberships.source, "verification"),
        eq(memberships.status, "active"),
      ),
    );
  return rows.map((r) => r.userId);
}

/**
 * Live verification claims per person, by provider — what the rules judge a
 * person by. Owner connection only: it reads several people's own-rows-only
 * verifications at once (interop-admin's `remove`).
 */
export async function liveClaimsForUsers(
  ctx: DataContext,
  userIds: number[],
): Promise<Map<number, Map<number, Record<string, unknown>>>> {
  const out = new Map<number, Map<number, Record<string, unknown>>>();
  if (userIds.length === 0) return out;
  const rows = await ctx.tx
    .select({
      userId: userVerifications.userId,
      providerId: userVerifications.providerId,
      claims: userVerifications.claims,
    })
    .from(userVerifications)
    .where(and(inArray(userVerifications.userId, userIds), isNull(userVerifications.revokedAt)));
  for (const r of rows) {
    const mine = out.get(r.userId) ?? new Map<number, Record<string, unknown>>();
    mine.set(r.providerId, r.claims);
    out.set(r.userId, mine);
  }
  return out;
}

/** Group names by id, for the operator's summary. */
export async function groupNamesByIds(ctx: DataContext, ids: number[]): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map();
  const rows = await ctx.tx
    .select({ id: groups.id, name: groups.name })
    .from(groups)
    .where(inArray(groups.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}
