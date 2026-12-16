"use client";

import { useState, type ReactNode } from "react";
import type { Group } from "@theta/api-client";
import { EmojiReactionPicker } from "./EmojiReactionPicker";
import { GroupPickList } from "./GroupPickList";
import { ShareIcon } from "./HeaderIcons";
import { Notice, useNotice } from "./Notice";
import { SendPostDialog } from "./SendPostDialog";
import { ActionMenu, ActionMenuItem, ActionMenuNote } from "@/components/ui/ActionMenu";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Drawer, useDrawerChoice } from "@/components/ui/Drawer";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useHiddenGroup } from "@/lib/hooks/useGrouplessEvent";
import { useMyGroups } from "@/lib/hooks/useMyGroups";
import { sendAsMessageHref } from "@/lib/shareMessage";
import { THETA_NEWS_PATH } from "@/lib/changelogCategories";
import { usePageOrDialog } from "@/lib/hooks/usePageOrDialog";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cPost";
import common from "@/lib/i18n/messages/common";
import events from "@/lib/i18n/messages/events";
import cShare from "@/lib/i18n/messages/cShare";

/**
 * The three-button row under a post: Reagér, Kommenter, Del (OSO-927).
 *
 * SHARED BY THE CARD AND THE LIGHTBOX, which drew the same grid twice — same
 * columns, same icons, same class strings. The lightbox
 * copy is how that surface came to differ in small ways nobody chose.
 *
 * `CommentItem` is deliberately NOT a caller. A comment's actions are inline
 * text ("Synes godt om · Svar · Anmeld"), not an iconed grid — a different
 * control that happens to share two words, and folding it in here would mean a
 * component with a mode switch for every difference.
 */

/** An action's words: shown on a computer; on a phone only the icon, and the words for a screen reader. */
export const PHONE_ICON_ONLY = "max-sm:sr-only";

const BUTTON =
  "w-full flex items-center justify-center gap-2 py-2 rounded-md text-sm font-medium transition-colors";

export function SmilePlusIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M22 11v1a10 10 0 1 1-9-10" />
      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <path d="M9 9h.01" />
      <path d="M15 9h.01" />
      <path d="M16 5h6" />
      <path d="M19 2v6" />
    </svg>
  );
}

/** Lucide's `reply` — a comment's "Svar", beside its Reagér. */
export function ReplyIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="9 17 4 12 9 7" />
      <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </svg>
  );
}

function CommentIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

/**
 * What a post is shared as: its short address (OSO-883) — `/opslag/{id}`
 * redirects to the post's page in its group, so a shared link survives the
 * post moving group. An event discussion post keeps its event address, as the
 * short route only knows group pages, and a "Nyheder fra Theta" post its
 * blog's (`/om/nyheder/{id}`, OSO-2326), which never moves.
 */
export function postSharePath(post: { id: number; permalink: string | null }): string {
  return post.permalink?.startsWith("/begivenheder/") || post.permalink?.startsWith("/om/nyheder/")
    ? post.permalink
    : `/opslag/${post.id}`;
}

/**
 * WHETHER EVERYONE CAN SEE THE POST — the one place that decides it, and the
 * gate on every Del entry that hands the post to somebody new (OSO-929): you
 * can only share to someone who can already see it: a public group's post,
 * or one its author made public (OSO-931).
 */
export function postIsPublic(group: Pick<Group, "privacyLevel">, isPublic: boolean): boolean {
  return isPublic || group.privacyLevel === "public_group";
}

/**
 * An event discussion post is seen through its EVENT, which can be private
 * inside a public group — a fact the card does not have. So the entries that
 * hand a post to somebody new are not offered for one.
 */
const isEventPost = (path: string) => path.startsWith("/begivenheder/");

/**
 * A "Nyheder fra Theta" post (OSO-2326) is everyone's to read, signed out
 * too, so it is shared as a public post is. Its group is hidden and never read.
 */
const isThetaNewsPost = (path: string) => path.startsWith(`${THETA_NEWS_PATH}/`);

/**
 * "Del i en gruppe" (OSO-929): the groups the viewer can post in, but the
 * post's own, each opening that group's composer with the post's link in it.
 * Links, not buttons — picking one is a navigation, so it opens in a new tab
 * on a middle-click like any other.
 *
 * A list of choices, so on a phone it is the one drawer (OSO-1532), which
 * comes up once Del's has gone down; from `sm` up a dialog.
 */
function ShareToGroupDialog({ path, groupSlug, onClose }: { path: string; groupSlug: string; onClose: () => void }) {
  const t = useT(m);
  const tc = useT(common);
  // Mounted by the click that opens it, so asked then.
  const { drawer, popover: dialog } = useDrawerChoice(true);
  const { data, isLoadingError } = useMyGroups();
  const groups = data?.filter((g) => g.can.createPost && g.slug !== groupSlug);
  const list = groups?.length ? (
    <GroupPickList
      groups={groups}
      href={(g) => `/grupper/${encodeURIComponent(g.slug)}/skriv?del=${encodeURIComponent(path)}`}
    />
  ) : (
    <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
      {groups ? t.noGroupToShareIn : isLoadingError ? tc.somethingWentWrongTryAgain : tc.loading}
    </p>
  );
  if (drawer) {
    return (
      <Drawer open onClose={onClose} title={t.shareToGroup}>
        <div className="px-2">{list}</div>
      </Drawer>
    );
  }
  if (!dialog) return null;
  return (
    <Dialog open onClose={onClose} align="top">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{t.shareToGroup}</DialogTitle>
      </DialogHeader>
      <DialogBody className="px-2 py-2">{list}</DialogBody>
    </Dialog>
  );
}

/**
 * The rows of the Del popup — a plain list, one entry per way of sharing.
 * Rendered only while the menu is open (ActionMenu draws its children then),
 * so the group read for the caveat happens on demand, not per card.
 */
function ShareEntries({
  path,
  groupSlug,
  isPublic,
  onShareToGroup,
  onSendAsMessage,
}: {
  path: string;
  groupSlug: string;
  isPublic: boolean;
  onShareToGroup: () => void;
  /** `members`: only they can see the post, so only they are offered. */
  onSendAsMessage: (members?: { slug: string; name: string }) => void;
}) {
  const t = useT(m);
  const tShare = useT(cShare);
  const tEvents = useT(events);
  const { status, copy } = useCopyToClipboard();
  // The group page has this cached; on the feed it is one read when Del opens.
  // Not the hidden host of a groupless event's discussion (OSO-1643), nor the
  // blog's (OSO-2326): Del is the link there.
  const { data: group } = useV1Group(useHiddenGroup() ? "" : groupSlug);
  // A signed-out reader of a public post has no group to post in.
  const { data: me } = useCurrentUser();
  const url = () => `${window.location.origin}${path}`;
  const news = isThetaNewsPost(path);
  // Undefined until the group is known, unless it needs no group to know. A
  // Nyt post's `isPublic` is whether it is published: a scheduled one is
  // shared with nobody yet.
  const openToAll = news ? isPublic : group ? postIsPublic(group, isPublic) : undefined;
  return (
    <>
      {/* `keepOpen`: the row is its own receipt ("Link kopieret!"), as on the
          document page. */}
      <ActionMenuItem onSelect={() => void copy(url())} keepOpen>
        <span aria-live="polite">
          {status === "copied" ? tShare.linkCopied : status === "failed" ? tShare.copyFailed : t.copyLink}
        </span>
      </ActionMenuItem>
      {/* Only once the group is known: a post its readers cannot all see is
          shared nowhere new (`postIsPublic`). */}
      {me && openToAll && !isEventPost(path) && (
        <ActionMenuItem onSelect={onShareToGroup}>{t.shareToGroup}</ActionMenuItem>
      )}
      {me && (news ? isPublic : group) && !isEventPost(path) && (
        <ActionMenuItem onSelect={() => onSendAsMessage(openToAll || !group ? undefined : group)}>
          {t.sendAsMessage}
        </ActionMenuItem>
      )}
      {/* The OS share sheet where the browser has one (phones, mostly), LAST of
          the ways to share — the ones that stay in Theta come first. A
          dismissed sheet rejects with AbortError, which is an answer, not a
          failure; any other refusal leaves "Kopiér link" right there. */}
      {typeof navigator.share === "function" && (
        <ActionMenuItem onSelect={() => void navigator.share({ url: url() }).catch(() => {})}>
          {t.moreShareOptions}
        </ActionMenuItem>
      )}
      {/* Last, under all: it is about the link, whichever way it leaves. Only
          once the group is known not to be public — a public group's link
          opens for anyone. */}
      {group && openToAll === false && (
        <ActionMenuNote>
          <span className="text-xs">{tEvents.membersOnlyLink}</span>
        </ActionMenuNote>
      )}
    </>
  );
}

export function PostActionRow({
  groupId,
  mine,
  onReact,
  onComment,
  share,
  canReact = true,
  canComment = true,
  onBlocked,
}: {
  groupId: number;
  /** Every emoji the viewer reacted with, for the picker to mark (OSO-1242). */
  mine: { emoji: string; url: string | null }[];
  onReact: (emoji: string, url?: string | null) => void;
  onComment: () => void;
  /** Del's link and the group it lives in; `null` for a post not yet published. */
  share: { path: string; groupSlug: string; isPublic: boolean } | null;
  /**
   * A non-member sees the buttons but cannot act (D11 — the server's answer,
   * never guessed). Both then route to `onBlocked` instead, which is what draws
   * the join prompt. The lightbox is only reachable from a post the viewer can
   * already see and leaves these true. Del needs no membership.
   */
  canReact?: boolean;
  canComment?: boolean;
  onBlocked?: () => void;
}) {
  const t = useT(m);
  const tc = useT(common);
  /**
   * A click OPENS the quick-reaction bar — there is no click-to-👍 (OSO-927).
   * `EmojiReactionPicker` without `hoverMode` does exactly that, and picking
   * an emoji you already have takes it off (`usePostReaction`). Always the
   * plain "Reagér" since OSO-1242: a reader may hold several emojis, and the
   * pills above already show which.
   */
  const reactButton = (
    <button type="button" className={`${BUTTON} text-muted-foreground hover:bg-surface-2`}>
      <SmilePlusIcon /> <span className={PHONE_ICON_ONLY}>{t.react}</span>
    </button>
  );

  return (
    <>
      <div
        className={`mx-gutter border-t border-border py-1 grid ${
          share ? "grid-cols-3" : "grid-cols-2"
        }`}
      >
        {canReact ? (
          <EmojiReactionPicker groupId={groupId} onSelect={onReact} selected={mine}>
            {reactButton}
          </EmojiReactionPicker>
        ) : (
          <button type="button" onClick={onBlocked} className={`${BUTTON} text-muted-foreground hover:bg-surface-2`}>
            <SmilePlusIcon /> <span className={PHONE_ICON_ONLY}>{t.react}</span>
          </button>
        )}
        <button
          type="button"
          onClick={canComment ? onComment : onBlocked}
          className={`${BUTTON} text-muted-foreground hover:bg-surface-2`}
        >
          <CommentIcon /> <span className={PHONE_ICON_ONLY}>{t.comment}</span>
        </button>
        {share && (
          <PostShareMenu
            share={share}
            triggerClassName={`${BUTTON} text-muted-foreground hover:bg-surface-2`}
            triggerContent={
              <>
                <ShareIcon strokeWidth={1.5} />
                <span className={PHONE_ICON_ONLY}>{tc.share}</span>
              </>
            }
          />
        )}
      </div>
    </>
  );
}

/**
 * DEL: the menu of ways to share a post, and the dialogs its rows open. The
 * action row's third button, and an article's own Del (`/om/nyheder/<id>`,
 * OSO-2326). The dialogs portal and the notice is absolute, so the menu takes
 * one place in whatever row it sits in.
 */
export function PostShareMenu({
  share,
  triggerClassName,
  triggerContent,
}: {
  share: { path: string; groupSlug: string; isPublic: boolean };
  triggerClassName: string;
  triggerContent: ReactNode;
}) {
  const t = useT(m);
  // Outside the menu, which unmounts its rows as it closes.
  const [sharingToGroup, setSharingToGroup] = useState(false);
  // On a phone, writing is Ny besked's own page (OSO-1532); a dialog from `sm` up.
  const sending = usePageOrDialog((members: { slug: string; name: string } | undefined) =>
    sendAsMessageHref(share.path, members),
  );
  const [notice, setNotice] = useNotice();
  return (
    <>
      <ActionMenu
        label={t.sharePost}
        panelClassName="top-full mt-1 w-56"
        triggerClassName={triggerClassName}
        triggerContent={triggerContent}
      >
        <ShareEntries
          path={share.path}
          groupSlug={share.groupSlug}
          isPublic={share.isPublic}
          onShareToGroup={() => setSharingToGroup(true)}
          onSendAsMessage={sending.start}
        />
      </ActionMenu>
      {sharingToGroup && (
        <ShareToGroupDialog path={share.path} groupSlug={share.groupSlug} onClose={() => setSharingToGroup(false)} />
      )}
      {sending.open && (
        <SendPostDialog
          link={`${window.location.origin}${share.path}`}
          members={sending.open.value}
          onClose={sending.close}
          onSent={(said) => {
            sending.close();
            setNotice(said);
          }}
        />
      )}
      <Notice notice={notice} />
    </>
  );
}
