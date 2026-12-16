import { z } from "zod";
import { isHeldBack } from "../../verification/policy.ts";
import {
  connectedAppsRepo,
  contentRepo,
  groupsRepo,
  interopRepo,
  organisationVouchesRepo,
  oidcRepo,
  usersRepo,
  withData,
  type Viewer,
} from "../../../data/index.ts";
import type { DataContext } from "../../../data/context.ts";
import type { ConnectedAppRow } from "../../../data/interop.ts";
import type { GroupAccessRow } from "../../../data/groups.ts";
import { Problem } from "../../../http/problems.ts";
import { isUniqueViolation } from "../../../lib/pg-errors.ts";
import { t } from "../../../lib/i18n.ts";
import messages from "../../../messages/interop.ts";
import { publishPost } from "../../content/publish.ts";
import { composePost, pictureDescriptions, moderationVerdict } from "../../content/write.ts";
import { notifyModerationVerdict } from "../../notifications/producers.ts";
import { groupPath } from "../../groups/path.ts";
import { appUrl } from "../../mail/templates.ts";
import { userIdForSub } from "../oidc/account.ts";
import { POSTS_SCOPE } from "../oidc/provider.ts";
import { CardSchema } from "./card-schema.ts";
import { storedCard } from "./cards.ts";

/**
 * `POST /api/v1/app/posts` — A CONNECTED APP WRITES A POST (contracts §4).
 *
 * Two authors:
 *  - `{type: "app"}` — the app's own bot account (`connected_apps.bot_user_id`)
 *    writes it; the web shows the app's name and logo as the byline.
 *  - `{type: "user", sub}` — the PERSON writes it, through the app: only when
 *    their live consent to the app (`connected_app_consents`) includes the
 *    `posts` scope — the consent page's "Skrive opslag i dit navn …" line —
 *    AND they are an active member of the group, else `403 userNotEligible`,
 *    and nothing is written in their name; the app may then post as itself
 *    (its own fallback — Theta never swaps the author on its behalf). The web
 *    shows "via <app>" beside their name.
 *
 * Either way the post is written AS its author (`withData`), so it goes
 * through the same policies an ordinary post does — and a person's post
 * through the group's moderation (approval mode, word list) — and `posts.via_app_id`
 * marks it as the app's — which is what later sends the app its comments.
 *
 * IDEMPOTENT ON `externalId` (or, without one, the card's): the app's outbox
 * retries until it hears back, so the same key answers `200` with the post the
 * first attempt made. The key is locked for the transaction, so two attempts
 * arriving together make one post (`app_posts`, drizzle/0116).
 *
 * Only in a group the app is installed in; any other group is a 404, whether
 * it exists or not.
 */

export const AppAuthorSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("app") }),
  z.object({ type: z.literal("user"), sub: z.string().min(1).max(64) }),
]);

export const CreateAppPostSchema = z.object({
  group: z.string().trim().min(1).max(200),
  author: AppAuthorSchema,
  title: z.string().trim().max(200).optional(),
  body: z.string().max(20_000),
  card: CardSchema.optional(),
  externalId: z.string().trim().min(1).max(200).optional(),
});

export type CreateAppPostInput = z.infer<typeof CreateAppPostSchema>;

export interface CreatedAppPost {
  id: number;
  url: string;
  /** False when an earlier request with the same key already made it. */
  created: boolean;
}

export function postUrl(groupId: number, postId: number): string {
  return appUrl(groupPath(groupId, `/opslag/${postId}`));
}

/** Who writes: the app's bot, or the person a `sub` names (whose eligibility is checked later). */
export function appAuthor(app: ConnectedAppRow, author: z.infer<typeof AppAuthorSchema>): Viewer {
  if (author.type === "app") {
    if (app.botUserId == null) throw new Problem("forbidden", { message: t(messages).appHasNoBot });
    return { id: app.botUserId, isStaff: false };
  }
  const userId = userIdForSub(author.sub);
  if (userId == null) throw new Problem("userNotEligible");
  return { id: userId, isStaff: false };
}

/**
 * MAY THE APP WRITE AS THIS PERSON IN THIS GROUP — a post or a comment — is two
 * checks, run apart: a live consent with `posts` (`requireAppConsent`) BEFORE
 * anything is read as the person, and an active, unsuspended membership
 * (`requireAppMember`) after the group or thread is found. `ctx` runs as that
 * person; either refusal is `403 userNotEligible`.
 */
/** A live person whose live consent to the app includes `posts`, else `403 userNotEligible`. */
export async function requireAppConsent(ctx: DataContext, app: ConnectedAppRow, userId: number): Promise<void> {
  const person = (await connectedAppsRepo.liveUsers(ctx, [userId])).get(userId);
  const consent = person ? await oidcRepo.findActiveConsent(ctx, userId, app.id) : null;
  // Signing in with the app is not leave to write as the person: that is its own scope.
  if (!(consent?.scopes.includes(POSTS_SCOPE) ?? false)) throw new Problem("userNotEligible");
  // Suspended by Theta's staff (OSO-1596): signed out everywhere, an app's hands included.
  if (await usersRepo.isSuspendedNow(ctx, userId)) throw new Problem("userNotEligible");
  /**
   * OSO-1577: an app writes as a person only what the person could write
   * themselves, and an unverified account is read-only once verification is
   * mandatory. The App API is not a session surface, so `defineRoute`'s gate
   * never sees these writes; this is where they are refused. The app may
   * still post as itself, which is what `userNotEligible` tells it.
   */
  if (await isHeldBack(ctx, userId)) throw new Problem("userNotEligible");
  // Nor on an organisation's vouch alone (drizzle/0217), which counts only in its groups.
  if (await organisationVouchesRepo.isVouchedOnly(ctx, userId)) throw new Problem("userNotEligible");
}

/** `ctx`'s person as an active, unsuspended member of `groupId`, else `403 userNotEligible`. */
export async function requireAppMember(ctx: DataContext, groupId: number): Promise<GroupAccessRow> {
  const access = await groupsRepo.loadGroupAccess(ctx, groupId);
  const suspended = access?.suspendedUntil != null && access.suspendedUntil > new Date();
  if (!access || access.status !== "active" || suspended) throw new Problem("userNotEligible");
  return access;
}

export async function createAppPost(app: ConnectedAppRow, input: CreateAppPostInput): Promise<CreatedAppPost> {
  const m = t(messages);
  if (input.body.trim() === "" && !input.card) throw new Problem("bodyEmpty");

  const author = appAuthor(app, input.author);
  const authorId = author.id as number;
  /**
   * The idempotency key, in TWO namespaces: a top-level `externalId` is
   * `post:<id>`, a card-only request is `card:<card's id>` — so a card whose
   * id happens to equal another post's top-level key cannot be answered with
   * that other post. (A comment's is `comment:<id>`, apps/comments.ts.)
   */
  const key =
    input.externalId != null
      ? `post:${input.externalId}`
      : input.card
        ? `card:${input.card.externalId}`
        : null;

  /** The group `input.group` names, read as `ctx`'s viewer, if the app is installed in it; else `404`. */
  const installedGroup = async (ctx: DataContext): Promise<number> => {
    const id = (await interopRepo.findGroupIdsByRefs(ctx, [input.group])).get(input.group);
    if (id == null || !(await connectedAppsRepo.isInstalled(ctx, app.id, id))) {
      throw new Problem("notFound", { message: m.appNotInstalled });
    }
    return id;
  };

  const outcome = await withData(author, async (ctx) => {
    // A repeat answers with the post the first attempt made, whatever has changed since
    // (consent revoked, group hidden): the key is the app's own, so it reveals nothing.
    if (key != null) {
      await connectedAppsRepo.lockAppKey(ctx, app.id, key);
      const existing = await connectedAppsRepo.findAppPost(ctx, app.id, key);
      // Answered after this transaction, from the id alone.
      if (existing != null) return existing;
    }

    /**
     * CONSENT BEFORE ANYTHING IS READ AS THE PERSON (OSO-1208, as apps/comments.ts
     * since OSO-1192). The group lookup runs as them, so a members-only subgroup
     * is a 404 to a non-member and a 403 to a member: without their consent that
     * difference would tell the app who belongs where.
     */
    const asPerson = input.author.type === "user";
    if (asPerson) await requireAppConsent(ctx, app, authorId);
    const groupId = await installedGroup(ctx);
    const memberAccess = asPerson ? await requireAppMember(ctx, groupId) : null;

    if (input.card) {
      const taken = await connectedAppsRepo.findCardByExternalId(ctx, app.id, input.card.externalId);
      if (taken) throw new Problem("conflict", { message: m.cardOnAnotherPost });
    }

    const composed = await composePost(ctx, {
      raw: input.body,
      title: input.title ?? null,
      allowAnonymous: false,
      groupId,
      pollSource: "rows",
    });
    // A `[poll]` block is not a way to make a poll here either (§1.12).
    if (composed.bodyPollCount > 0) {
      throw new Problem("badRequest", {
        message: m.bodyPollRefused,
        fields: [{ path: "body", code: "badRequest", message: m.bodyPollRefused }],
      });
    }

    /**
     * A PERSON'S POST GOES THROUGH THE GROUP'S MODERATION, whichever door it
     * came in by: approval mode holds it, the word list flags it — exactly as
     * `POST /groups/{ref}/posts` does (routes/v1/groups.ts), with the member's
     * own role (moderators and admins are trusted). The app's OWN posts are
     * not moderated: an installed app is the group's configuration, trusted
     * like its bot.
     */
    let verdict: Awaited<ReturnType<typeof moderationVerdict>> = null;
    if (memberAccess) {
      const group = await contentRepo.findGroupForWrite(ctx, groupId);
      if (!group) throw new Problem("notFound", { message: m.appNotInstalled });
      verdict = await moderationVerdict(ctx, {
        groupId,
        moderationMode: group.moderationMode,
        role: memberAccess.role,
        text: composed.bodyRaw,
        descriptions: pictureDescriptions(composed),
      });
    }
    const held = verdict?.hold ?? false;

    const post = await contentRepo.insertPost(
      ctx,
      {
        groupId,
        parentId: null,
        authorId,
        bodyRaw: composed.bodyRaw,
        bodyHtml: composed.bodyHtml,
        bodyBlocks: composed.bodyBlocks,
        title: composed.title,
        isAnonymous: false,
        // No composer, so no link preview the author could have closed.
        dismissedLinkPreviewUrl: null,
        hidden: held,
        viaAppId: app.id,
      },
      // An app sends text and a card; it has no uploads to attach.
      [],
      composed.mentionUserIds,
    );
    if (input.card) {
      try {
        await connectedAppsRepo.insertCard(ctx, {
          appId: app.id,
          externalId: input.card.externalId,
          postId: post.id,
          card: storedCard(input.card),
        });
      } catch (err) {
        // The same card on a post this author cannot see: still the app's card elsewhere.
        if (isUniqueViolation(err, "app_cards_app_id_external_id_key")) {
          throw new Problem("conflict", { message: m.cardOnAnotherPost });
        }
        throw err;
      }
    }
    if (key != null) await connectedAppsRepo.insertAppPost(ctx, { appId: app.id, externalId: key, postId: post.id });
    if (verdict) {
      await contentRepo.flagPostForReview(ctx, { postId: post.id, groupId, reason: verdict.reason });
      await notifyModerationVerdict(ctx, { postId: post.id, groupId, verdict });
    }
    // A held post is published and hidden; it notifies nobody until approved.
    await publishPost(ctx, { postId: post.id, actorId: authorId, held });
    return { id: post.id, url: postUrl(groupId, post.id), created: true };
  });
  if (typeof outcome !== "number") return outcome;

  // The earlier post's group, read AS THE APP (its bot), as apps/comments.ts does: the same
  // answer whichever person the retry names, so a replay cannot tell who belongs where (OSO-1208).
  const existingGroup = await withData({ id: app.botUserId, isStaff: false }, async (ctx) =>
    (await connectedAppsRepo.postGroupId(ctx, outcome)) ?? (await installedGroup(ctx)),
  );
  return { id: outcome, url: postUrl(existingGroup, outcome), created: false };
}
