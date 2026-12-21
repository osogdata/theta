"use client";

import { RunByLine } from "./RunByLine";
import { Fragment, useState, useCallback, type ReactNode } from "react";
import { memberCountLabel } from "@/lib/counts";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { Group } from "@theta/api-client";
import { useJoinGroup, useV1Members, flatMembers } from "@/lib/hooks/useMembers";
import { usePublicInviteLink } from "@/lib/hooks/useInvites";
import { useUpdateGroup } from "@/lib/hooks/useGroups";
import { useUpload } from "@/lib/hooks/useUpload";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { loginHref } from "@/lib/loginHref";
import { Facepile } from "./Facepile";
import { GROUP_ICON_BUTTON, GroupNotificationBell, GroupNotificationsDialog } from "./GroupNotificationBell";
import { GroupParentLink, GroupTopRow } from "./GroupTopRow";
import { CARD_ACTIONS_ROW } from "./groupCardLayout";
import { ShareIcon } from "./HeaderIcons";
import { Notice, useNotice } from "./Notice";
import { GroupInviteDialog } from "./GroupInvite";
import { ActionMenu, ActionMenuItem, ActionMenuNote, ActionMenuSeparator } from "./ui/ActionMenu";
import { SendPostDialog } from "./SendPostDialog";
import { usePageOrDialog } from "@/lib/hooks/usePageOrDialog";
import { useNotificationPreferences } from "@/lib/hooks/useNotificationPreferences";
import { sendAsMessageHref } from "@/lib/shareMessage";
import { cn } from "./ui/cn";
import { useLeaveGroupFlow } from "./LeaveGroupFlow";
import { useTabRow } from "./PendingTab";
import { SteadyLabel, TabRow, tabClass } from "./ui/TabRow";
import { croppedFile } from "./ImageCropper";
import { CoverFlow } from "./krea/CoverFlow";
import { ApplicationModal } from "./ApplicationModal";
import { COVER_ASPECT, COVER_ASPECT_CLASS } from "@/lib/coverAspect";
import { useLocale, useT } from "@/lib/i18n/client";
import { useChannelMode } from "@/experiments/channels/mode";
import m from "@/lib/i18n/messages/cGroupHeader";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { GroupInitial } from "@/components/GroupInitial";
import { useCopyToClipboard } from "@/lib/hooks/useCopyToClipboard";
import shareMessages from "@/lib/i18n/messages/cShare";
import postMessages from "@/lib/i18n/messages/cPost";
import groupMessages from "@/lib/i18n/messages/cGroup";
import groupsAdmin2Messages from "@/lib/i18n/messages/groupsAdmin2";
import commonMessages from "@/lib/i18n/messages/common";
import { useGroupChatLink } from "@/lib/hooks/useGroupChat";
import { useGroupReport } from "./GroupReport";
import groupReportMessages from "@/lib/i18n/messages/groupReport";
import groupFollowMessages from "@/lib/i18n/messages/groupFollow";
import { useFollowGroup } from "@/lib/hooks/useFollowGroup";
import { isFollowable } from "@/lib/groupFollow";
import { CountBadge, Dot } from "./UnreadMarker";
import { VerificationRequirementBanner } from "./interop/VerificationRequirementBanner";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { CoverChip } from "./CoverButton";
import { isJoinHeld, useIsJoinKept } from "@/lib/hooks/useVerification";
import { HeldJoinStatus, MitidPrompt } from "./VerificationSheet";
import verificationGate from "@/lib/i18n/messages/verificationGate";

/** A tab's label is a key into `cGroupHeader`. */
export type Tab = { label: keyof (typeof m)["da"] & `tab${string}`; path: string };

/** Also the ONLY tab a reader who may not see the content gets — see `tabs`. */
const ABOUT_TAB = { label: "tabAbout", path: "/om" } as const;

const STATIC_TABS = [
  { label: "tabDiscussion", path: "" },
  ABOUT_TAB,
  { label: "tabEvents", path: "/begivenheder" },
  { label: "tabMembers", path: "/medlemmer" },
  { label: "tabGallery", path: "/medier" },
] as const;

const DOCUMENTS_TAB = { label: "tabDocuments", path: "/dokumenter" } as const;
const SUBGROUPS_TAB = { label: "tabSubgroups", path: "/undergrupper" } as const;
const EMOJIS_TAB = { label: "tabEmojis", path: "/emojis" } as const;

/**
 * The group's tab row, as this viewer may see it — shared with channel mode's
 * header (OSO-855), which shows the same tabs under the channel name.
 */
export function groupTabs(group: Group): Tab[] {
  const isAdmin = group.can.moderate;
  const isMember = group.viewerMembership?.status === "active";
  const canSeeTabs = group.can.readContent;
  const hiddenTabs = group.hiddenTabs ?? [];
  /**
   * OM IS THE ONE TAB THAT SURVIVES `can.readContent` BEING FALSE.
   *
   * A non-member of a private group otherwise reaches the description and
   * the rules on a phone by no route at all: this row is hidden, and the
   * only other place they live is `GroupInfoSidebar`, which `GroupFeedClient`
   * mounts in the right-hand column (`ASIDE_COLUMN`) beside the "Privat gruppe"
   * card. So a desktop reader can read what the group is about before asking
   * to join and a phone reader cannot, which is the decision nobody made.
   *
   * NOT A WIDER DISCLOSURE. The page behind this tab renders the same group
   * document that already reaches this reader — the one that already draws
   * that sidebar for them — and the members route answers them 404, which
   * the Om page renders as absence. Everything else stays gated.
   */
  if (!canSeeTabs) return [ABOUT_TAB as Tab];

  const list: Tab[] = [...STATIC_TABS];
  // Dokumenter tab auto-appears when there are documents, for admins, and
  // for anyone who may upload one. `can.createPost` is `status === "active"`
  // — the same predicate `POST /groups/{ref}/documents` guards with, and the
  // one the documents page itself already uses to decide whether to show the
  // upload button. Gating on `isAdmin` alone was a chicken-and-egg (OSO-602):
  // a plain member allowed to upload the FIRST document had no route to the
  // page to do it from. This does not resurrect the dead tab OSO-307 shut,
  // because the empty page a member lands on is not dead — it offers Upload
  // dokument and says "Upload det første dokument for at komme i gang".
  if (group.documentCount > 0 || isAdmin || group.can.createPost) {
    list.push(DOCUMENTS_TAB);
  }
  // Undergrupper tab auto-appears when sub-groups exist, at any level that
  // has them (OSO-1375: a depth-2 group may have its own), and for an admin
  // who may create the first one there (OSO-1506: the page has the create
  // button, so it is not the dead tab OSO-307 is about). The app's tab has the
  // same button and shows the same way (OSO-1512, mobile/src/group/subgroups.ts).
  if (group.subGroupCount > 0 || group.can.createSubGroup) {
    list.push(SUBGROUPS_TAB);
  }
  // Emojis tab: only while the group's emoji are on (the Emojis switch on
  // the admin's Faner page, as every other tab's), and then for admins, for
  // members who may add them, and for everyone once there are some to browse.
  const canAddEmojis = isAdmin || (group.customEmojisWhoCanAdd === "members" && isMember);
  if (group.customEmojisEnabled && (canAddEmojis || group.customEmojiCount > 0)) {
    list.push(EMOJIS_TAB);
  }
  // Hidden tabs are omitted for everyone, admins included (path without
  // leading slash = tab key). An admin re-adds one via the dedicated Faner
  // admin page, not by leaving a greyed-out, still-clickable ghost tab in
  // the main nav — that read as broken rather than intentionally hidden
  // (OSO-307).
  if (hiddenTabs.length > 0) {
    return list.filter((tab) => {
      const key = tab.path.replace(/^\//, "");
      return !key || !hiddenTabs.includes(key);
    });
  }
  return list;
}

/** The group's tab row, which the Chat tab brings to the top of the screen. */
export const GROUP_TABS_ID = "gruppens-faner";

/**
 * THE HEADER READS `can`, NOT A ROLE (D11).
 *
 * `current_user_role` is gone from the wire precisely because recomputing "may
 * I do this" from "what am I called" was its only use, and the two disagreed:
 * a parent group's admin administers a sub-group without holding a row in it,
 * so `role === "admin"` was false for somebody the server would have let
 * through. `can.moderate` / `can.administer` come from the predicates the
 * routes enforce. The ROLE survives only as a LABEL — "Administrator" is what
 * the badge says, not what it decides.
 */
export function GroupHeader({ group }: { group: Group }) {
  const locale = useLocale();
  const t = useT(m);
  const pathname = usePathname();
  const basePath = `/grupper/${group.slug}`;
  const isPostDetail = pathname.includes("/opslag/");
  const channelMode = useChannelMode();
  const [showApplicationModal, setShowApplicationModal] = useState(false);
  /** "Skift cover" is pressed: the pick step of `CoverFlow` is showing. */
  const [pickingCover, setPickingCover] = useState(false);
  const upload = useUpload();
  const { data: currentUser, isPending: userPending } = useCurrentUser();
  const updateGroup = useUpdateGroup(group.slug);

  /**
   * The facepile, from the MEMBER COLLECTION. D9 took the embedded
   * `member_avatars` array off the group document — an unpaginated collection
   * inside another document is the shape the port set out to remove — so the
   * eight faces are one page of `GET /groups/{ref}/members` and are asked for
   * only when this viewer may read the group's content at all — and is signed
   * in, because the member list is login-only even on a public group (OSO-695).
   */
  const facepileQuery = useV1Members(
    group.slug,
    // Faces before letter tiles (OSO-765); the Members tab keeps join order.
    { status: "active", limit: 8, sort: "avatarFirst" },
    { enabled: group.can.readContent && currentUser != null },
  );
  const facepile = flatMembers(facepileQuery.data).slice(0, 8);

  // The group's own chat (OSO-1016), once an admin has turned it on: a tab
  // after Opslag, for every member, joined or not (group chat opt-in).
  // Without it the header has no message button at all.
  const groupChat = useGroupChatLink(group);

  // Rejects when the upload or the save fails: the cover stays unchanged,
  // and `CoverFlow` keeps the karton it was made from.
  const handleCroppedCover = useCallback(async (blob: Blob, squareAt?: number) => {
    const file = croppedFile(blob, "cover");
    const result = await upload.mutateAsync({ file, scope: { type: "cover", id: group.id }, squareAt });
    // One PATCH, and the mutation owns the invalidation — the three
    // hand-written `invalidateQueries` calls that stood here named a key
    // (`group-by-slug`) that no longer exists.
    await updateGroup.mutateAsync({ coverImageUploadId: result.id });
  }, [upload, group.id, updateGroup]);

  // OSO-1508: an admin of a group above administers this one without being
  // in it. They get the way in, not a member's buttons.
  const isInherited = !!group.viewerMembership?.isInherited;
  const isMember = group.viewerMembership?.status === "active" && !isInherited;
  const isPending = group.viewerMembership?.status === "pending";
  /**
   * Contracts §6: the group requires a membership of an organisation the
   * viewer has not confirmed. Its own buttons replace "Bliv medlem", which
   * the server would refuse with `verificationRequired`.
   */
  const requirement = group.joinRequirement;
  // OSO-1353: an invitation lets them straight in, the same PUT on the same
  // singleton (D10b) with no verification, approval or questions.
  const isInvited = group.viewerMembership?.status === "invited";
  // Who joins without asking: the invited, and an inherited admin (OSO-1508).
  const joinsDirectly = isInvited || isInherited;
  const needsVerification =
    !isMember && !isPending && !isInvited && !!requirement && !requirement.satisfied;
  // SIGNED OUT, FROM THE GROUP ITSELF: with no membership row `can.join` is
  // exactly "signed in" (access.ts), and the layout reads the group under the
  // viewer's cookie. So the first paint already knows, where `/me` is still
  // pending; nobody sees the sign-in arm and its hint swapped out (OSO-1101).
  const signedOut = !group.viewerMembership && !group.can.join;
  /**
   * "BESØG GRUPPEN FØRST" (2026-12-12): an open link's page sends a stranger
   * here with `?invitation=<token>`. Their way in is still the invitation,
   * which lets them straight in and counts for whoever shared it, so it takes
   * Bliv medlem's place: "Tilbage til invitationen".
   */
  const invitation = useSearchParams()?.get("invitation") ?? null;
  // Only an invitation to THIS group: the page it came from has it cached.
  const invitationLink = usePublicInviteLink(invitation);
  const fromInvitation =
    !!invitation && invitationLink.data?.groupId === group.id && !group.viewerMembership && (group.can.join || signedOut);

  const isPrivate = group.privacyLevel === "private_group" || group.privacyLevel === "secret_group";
  /**
   * `can.readContent` is the SAME predicate `GET /groups/{ref}/posts` guards
   * with. The arithmetic that stood here — "a member, or the group is not
   * private" — was the access rule restated in a language that cannot enforce
   * it, and it was already wrong for an inherited parent admin.
   */
  const canSeeTabs = group.can.readContent;

  const tabs = groupTabs(group);

  /**
   * THE TAB ROW SCROLLS, SO THE ACTIVE TAB HAS TO BE BROUGHT INTO IT.
   *
   * Eight tabs are ~750px wide and a phone gives the row ~370, so the last
   * ones start off-screen — and the margin only ever shrinks, because Om
   * (OSO-762) made the eighth and nothing has been taken out since OSO-537
   * counted seven at ~690. That was survivable while the row was only ever
   * entered on `Diskussion`, but landing directly on `Galleri` — a link, a
   * reload, the back button — drew a tab row with NO active tab visible in
   * it, which reads as "this page is not one of the tabs" (OSO-537).
   *
   * `nearest` on both axes is what keeps it from being a nuisance: a tab
   * already in view moves nothing, and the page's own vertical position is
   * never touched.
   */
  const tabRow = useTabRow();
  // By either address: the opt-in notice links `/grupper/{id}/chat`. On the
  // wire `slug` IS the id today, but the tab should not depend on it.
  const chatActive =
    !!groupChat &&
    [groupChat.href, `/grupper/${group.id}/chat`].some((href) => tabRow.current.startsWith(href));

  const privacyLabel =
    t.privacy(group.privacyLevel) || group.privacyLevel;
  const tf = useT(groupFollowMessages);
  const tg = useT(verificationGate);

  const joinMutation = useJoinGroup(group.slug);
  // OSO-1577: the join is kept until the person is verified: by this press
  // (`joinHeld`), or from an earlier visit or an invitation (`joinKept`).
  const joinHeld = isJoinHeld(joinMutation.error);
  const joinKept = useIsJoinKept(group.id);

  const handleJoinClick = () => {
    const hasQuestions =
      !joinsDirectly && group.requiresApproval && group.applicationQuestions.length > 0;

    if (hasQuestions) {
      setShowApplicationModal(true);
    } else {
      joinMutation.mutate(undefined);
    }
  };

  const closeApplication = () => setShowApplicationModal(false);

  /**
   * WITHDRAWING AN APPLICATION is the "Anmodning sendt" pill itself: pressing
   * the status opens "Træk anmodning tilbage". Leaving the group is no longer
   * here — it is on your own row in the member list (`MemberGrid`). Both are
   * `useLeaveGroupFlow`: one request, one dialog.
   */
  const withdrawFlow = useLeaveGroupFlow(group);
  const withdrawing = group.can.withdraw;

  /**
   * NO HEADER CARD ON A POST PAGE, AT ANY WIDTH. The post is the page; the
   * group is named by the post's own eyebrow, by the title above the
   * sidebar on a desktop (`SinglePostClient`), and the way back is the
   * "Tilbage til diskussionen" chip. It used to stay on a desktop and only
   * hide below `lg`.
   */
  if (isPostDetail) return null;

  return (
    <>
    {/* The row above the card: the way back to Udforsk grupper, and on a
        phone "Administration ›" (`GroupTopRow`). */}
    <GroupTopRow group={group} />
    {/**
     * THE CARD FRAME LIVES HERE, NOT IN THE LAYOUT (OSO-588).
     *
     * `grupper/[slug]/layout.tsx` used to own `bg-surface rounded-xl border
     * border-border` and wrap this component in it. That put the frame and the
     * thing it frames on two different elements, and only one of them knew
     * about `isPostDetail`: below `lg` on a post page the contents went
     * `display:none` and collapsed to nothing while the layout's frame went on
     * rendering its 1 px top and bottom border — a bare 377x2 strip above the
     * post. It had always been there; the old mobile back bar carried its own
     * `border-b` directly beneath it, which is what made the strip read as
     * that bar's edge rather than as a defect. OSO-584 removed the bar and
     * left it standing on its own.
     *
     * One element owning both is what makes that unrepresentable: a frame
     * cannot outlive its contents when it IS its contents' element.
     */}
    <Card>
    {/* No bottom border of its own: the card's frame above is the edge. A
        leftover `border-b` from before the card had one drew a second,
        square-ended line along the bottom, past the rounded corners. */}
    <div>
      {/* ONE RATIO, THE CROPPER'S (OSO-590). The band used to be a fixed
          `h-48 lg:h-72`, so at 1060px it was 3.68:1 against the cropper's
          `aspect={3}` and `object-cover` shaved ~19% off the top and bottom;
          on a phone it was 1.95:1 and the sides went instead. Nobody could
          tell from the cropper what would survive. `aspect-[3/1]` makes the
          frame the shape the crop was cut to at every width — the cover is
          ~65px taller on desktop and ~67px shorter on a phone, and that is
          the trade. Per-breakpoint ratios would only bring the problem back. */}
      {/* Channel mode (OSO-855) has no cover: the channel header is the group's face there. */}
      <div className={`${COVER_ASPECT_CLASS} overflow-hidden relative rounded-t-card${channelMode ? " hidden" : ""}`}>
        {group.coverImageUrl ? (
          <img
            src={group.coverImageUrl}
            alt=""
            className="w-full h-full object-cover"
          />
        ) : (
          <GroupInitial id={group.id} name={group.name} letters={0} cover className="w-full h-full" />
        )}
        {/* The cover is a group SETTING — `PATCH /groups/{ref}` is admin-only,
            so a moderator is not offered a button the server would refuse.
            The whole picture is the button (OSO-1573: an admin clicks the
            cover to change it); "Skift cover" in its corner names it. */}
        {group.can.administer && (
          <button
            type="button"
            onClick={() => setPickingCover(true)}
            // High contrast drops the focus ring (a shadow): an outline in the
            // selection colour there, inside, as the cover clips its edges.
            // The label is on the page's Canvas there, opaque, so its text
            // does not depend on the photo behind it.
            className="group/cover absolute inset-0 cursor-pointer active:bg-black/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring forced-colors:focus-visible:outline-2 forced-colors:focus-visible:-outline-offset-2 forced-colors:focus-visible:outline-[color:Highlight]"
          >
            <CoverChip
              label={upload.isPending ? t.uploadingDots : t.changeCover}
              className="group-hover/cover:bg-black/75 high-contrast:group-hover/cover:bg-black forced-colors:group-hover/cover:bg-[color:Canvas]"
            />
          </button>
        )}
      </div>

      {/* THE CARD'S BUTTONS — Medlem, the bell and Del gruppen (or, not yet a
          member, the way in) — in ONE row at the right: on a phone under the
          faces, on a computer level with the group's name. One row in the
          markup, placed by `CARD_ACTIONS_ROW`, so there is one of each button. */}
      <div className="px-4 sm:px-6 py-4 flex flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:gap-x-6">
        <div className="min-w-0">
          <h1 className="font-bold text-foreground text-2xl">{group.name}</h1>
          <GroupParentLink group={group} />
          <RunByLine runBy={group.runBy} groupId={group.id} className="mt-1" />
          <p className="text-sm text-muted-foreground mt-1">
            {privacyLabel} &middot; {memberCountLabel(group.memberCount, locale)}{/* i18n-ignore: a separator */}
            {/* OSO-1524: only the follower is told; nobody sees a count of followers. */}
            {group.isFollowing && <> &middot; {tf.youFollow}</>}{/* i18n-ignore: a separator */}
          </p>
        </div>

        {isMember && (
          // Wraps: at the largest text size on a narrow phone, Del goes under the others rather than off the card.
          // No Inviter (2026-12-12): its open link is Del gruppen's "Inviter til gruppen" now.
          <div className={cn(CARD_ACTIONS_ROW, "flex-wrap gap-1")}>
            <MembershipButton group={group} />
            {/* The bell, back on its own: the group's notifications, and whether it is in the home feed. */}
            <GroupNotificationBell
              groupId={group.id}
              groupSlug={group.slug}
              hiddenFromFeed={group.viewerMembership?.hiddenFromFeed ?? false}
              className="h-11"
            />
            <ShareGroupButton group={group} />
          </div>
        )}

        {/* THE LINK IS BACK, AND THE WIRE IS WHY.
            `member_avatars` was the only user stanza the legacy API sent with
            NO id — `{avatar_url, username, display_name, role}` — and after
            ruling O-21a a username is not a profile address: ten real accounts
            carry a numeric username equal to a DIFFERENT user's id, so
            `/profil/{username}` opened the wrong person for them and the
            avatars had to be rendered dead. D9 removed the embedded array from
            the v1 group document entirely; this is the paged member collection
            instead, and every row is a `UserSummary` with an id — which is
            what lets `Facepile` take it unchanged. */}
        {canSeeTabs && (
          <Facepile
            people={facepile.map((m) => m.user)}
            total={group.memberCount}
            // Placeholders while the member page loads, so the buttons and
            // tabs below do not jump down when the faces arrive.
            //
            // THE SERVER AND THE BROWSER'S FIRST RENDER MUST AGREE, or React
            // throws the header away and redraws it (hydration mismatch).
            // Neither `fetchStatus` ("idle" on the server, optimistically
            // "fetching" in the browser) nor `currentUser` (unknown to the
            // server, cached in the browser) does. So: drawn whenever the
            // group's content is readable and the faces are not here — and
            // dropped only once the browser has taken over and knows nobody
            // is signed in, the one case where they never come
            // (`useCurrentUser` stays pending until hydrated).
            loading={
              group.can.readContent &&
              facepileQuery.isPending &&
              !(!userPending && currentUser == null)
            }
            maxShown={8}
            // The faces are the way into the whole list: one link to the
            // Medlemmer tab, not eight links to eight profiles.
            href={`${basePath}/medlemmer`}
            label={t.tabMembers}
            groupId={group.id}
            more={{ href: `${basePath}/medlemmer`, label: t.seeAllMembers }}
            className="mt-3"
          />
        )}

        {/* The way in, for those who are not members (yet) — in the same
            place as a member's buttons. THEY WRAP: no label here can shrink
            (OSO-537). */}
        {!isMember && !needsVerification && (
          /* Signed out, the hint makes this column taller than the name: it
             spans the Facepile's row too, so that row is not pushed down. */
          <div className={cn(CARD_ACTIONS_ROW, "flex-wrap", (signedOut || fromInvitation) && "lg:row-span-2")}>
            {isPending ? (
              /* The status IS the way out when there is one: pressing
                 "Anmodning sendt" asks whether to withdraw it. Without
                 `can.withdraw` it is only a statement. */
              <button
                type="button"
                onClick={withdrawing ? withdrawFlow.ask : undefined}
                disabled={!withdrawing}
                className={cn(
                  "px-4 py-2 text-sm font-medium bg-warning-muted text-warning-muted-foreground rounded-lg border border-warning/30 flex items-center gap-1.5",
                  withdrawing ? "hover:bg-warning-muted/70 transition-colors" : "cursor-default",
                )}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
                {t.requestSent}
              </button>
            ) : group.can.join && (joinHeld || joinKept) ? (
              <HeldJoinStatus fresh={joinHeld} className="max-w-[16rem] self-center text-right text-sm font-medium text-muted-foreground" />
            ) : fromInvitation ? (
              <div className="flex flex-col items-end gap-1">
                <Link
                  href={`/invitationer/link/${encodeURIComponent(invitation)}`}
                  className={`px-4 py-2 text-sm font-medium bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground rounded-lg hover:bg-primary-solid-hover transition-colors`}
                >
                  {t.backToInvitation}
                </Link>
                <p className="max-w-[16rem] text-right text-xs text-subtle-foreground">{t.youAreInvited}</p>
              </div>
            ) : group.can.join ? (
              /* `can.join` IS THE SERVER'S VERDICT (D11): not for a signed-out
                 visitor, nor a banned one. */
              <>
                {isInvited && <Badge tone="primary" className="self-center">{t.invited}</Badge>}
                <button
                  onClick={handleJoinClick}
                  disabled={joinMutation.isPending}
                  className={`px-4 py-2 text-sm font-medium bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground rounded-lg hover:bg-primary-solid-hover disabled:opacity-50 transition-colors`}
                >
                  {joinMutation.isPending
                    ? isPrivate && !joinsDirectly ? t.sendingRequest : t.joining
                    : isPrivate && !joinsDirectly
                      ? t.requestToJoin
                      : t.join}
                </button>
              </>
            ) : !signedOut ? null : (
              /* SIGNED OUT: a public group's page must still say what to do.
                 /login only signs in an existing account, so a newcomer is
                 told which link gets them in (OSO-1101). One column, right-
                 aligned, so the button does not move; the hint wraps at 16rem,
                 which widens the action column to that at most. The column
                 spans two rows (above). */
              <div className="flex flex-col items-end gap-1">
                <Link
                  href={loginHref(basePath)}
                  className={`px-4 py-2 text-sm font-medium bg-primary-solid ${BUTTON_EDGE} text-primary-solid-foreground rounded-lg hover:bg-primary-solid-hover transition-colors`}
                >
                  {t.signInToJoin}
                </Link>
                <p className="max-w-[16rem] text-right text-xs text-subtle-foreground">{t.newToTheta}</p>
              </div>
            )}
            {/* OSO-1527: Del gruppe and Anmeld gruppe, for anybody signed in. */}
            {!signedOut && <GroupMoreMenu group={group} />}
          </div>
        )}
        {/* A verification stands where Bliv medlem would (below); the ⋯ stays (OSO-1527). */}
        {!isMember && needsVerification && !signedOut && (
          <div className={CARD_ACTIONS_ROW}>
            <GroupMoreMenu group={group} />
          </div>
        )}
        {withdrawFlow.error}
        {/* A join kept until MitID (OSO-1821): what happens then, and the way there. */}
        {group.can.join && (joinHeld || joinKept) && !isPending && (
          <div className="mt-4 lg:col-span-2">
            <MitidPrompt title={tg.confirmWithMitid} body={tg.heldNext} view="held" beside />
          </div>
        )}
        {needsVerification && (
          <div className="lg:col-span-2">
            <VerificationRequirementBanner requirement={requirement} returnTo={basePath} />
          </div>
        )}
      </div>


      {showApplicationModal && (
        <ApplicationModal
          questions={group.applicationQuestions}
          onSubmit={(answers) =>
            joinMutation.mutate(answers, {
              onSuccess: closeApplication,
              onError: (error) => isJoinHeld(error) && closeApplication(),
            })
          }
          onClose={closeApplication}
          isPending={joinMutation.isPending}
        />
      )}

      {withdrawFlow.dialog}

      <CoverFlow
        open={pickingCover}
        onClose={() => setPickingCover(false)}
        aspect={COVER_ASPECT}
        square={{ name: group.name }}
        // One karton per member per group, so nobody opens another's on a shared device.
        draftKey={currentUser ? `u${currentUser.id}-g${group.id}` : null}
        cover={group.coverImageUrl}
        onCrop={handleCroppedCover}
      />
    </div>
    </Card>
      {/* UNDER THE CARD, ON THE PAGE'S OWN GROUND: the tabs are the group's
          pages, not part of its card, and are the site's one tab row
          (`ui/TabRow`), which fades where there is more to scroll (OSO-545).
          Deliberately NOT fewer tabs on a phone behind an overflow menu: that
          hides navigation to fix a hint about navigation. */}
      {tabs.length > 0 && (
        // Under the sticky site header (`h-14` and its border) when a page
        // scrolls it to the top: the Chat tab does, on arrival.
        <TabRow id={GROUP_TABS_ID} className="scroll-mt-[calc(3.5rem+1px)]" label={t.groupPages} activeKey={tabRow.current}>
          {tabs.map((tab) => {
            const href = `${basePath}${tab.path}`;
            // Looking around from an invitation keeps it (2026-12-12).
            const to = fromInvitation ? `${href}?invitation=${encodeURIComponent(invitation)}` : href;
            // The tapped tab is the current one at once (`useTabRow`).
            const isActive =
              tab.path === ""
                ? tabRow.current === basePath
                : tabRow.current.startsWith(href);
            return (
              <Fragment key={tab.path}>
                <Link
                  href={to}
                  scroll={false}
                  onClick={(e) => tabRow.onTabClick(e, href)}
                  data-active={isActive}
                  aria-current={isActive ? "page" : undefined}
                  className={tabClass(isActive)}
                >
                  <SteadyLabel>{t[tab.label]}</SteadyLabel>
                </Link>
                {/* The group's chat, a page of the group right after Opslag
                    (group chat opt-in): read along, join, leave — all there.
                    Not one of `groupTabs`: channel mode's header shares that
                    list and has no chat tab (yet), so it is left as it was. */}
                {tab.path === "" && groupChat && (
                  <Link
                    href={groupChat.href}
                    scroll={false}
                    onClick={(e) => tabRow.onTabClick(e, groupChat.href)}
                    data-active={chatActive}
                    aria-current={chatActive ? "page" : undefined}
                    aria-label={
                      groupChat.unread > 0
                        ? `${t.tabGroupChat}, ${t.groupChatUnread(groupChat.unread)}`
                        : groupChat.fresh
                          ? `${t.tabGroupChat}, ${t.groupChatNew}`
                          : undefined
                    }
                    className={tabClass(chatActive)}
                  >
                    <SteadyLabel>{t.tabGroupChat}</SteadyLabel>
                    <CountBadge count={groupChat.unread} />
                    {/* Something new for a reader without a count: quieter than the pill, and named by the link's label. */}
                    {groupChat.fresh && <Dot className="size-2 bg-primary" />}
                  </Link>
                )}
              </Fragment>
            );
          })}
          {/* An admin's way into the admin pages, last (OSO-1100). Computers
              only: on a phone "Administration ›" above the card is that way in
              (GroupTopRow). A plain link, not onTabClick: the admin pages have
              no card, so keeping the scroll would open them part-way down. */}
          {group.can.moderate && (
            <Link href={`${basePath}/admin`} className={cn(tabClass(false), "max-lg:hidden")}>
              <SteadyLabel>{t.tabAdmin}</SteadyLabel>
            </Link>
          )}
        </TabRow>
      )}
    </>
  );
}

/**
 * A MEMBER'S BUTTONS, 44px tall as Figma's Button/Medium (OSO-1818): the
 * framed white button with its picture and its word.
 */
const MEMBER_ROW_BUTTON = `${GROUP_ICON_BUTTON} h-11 gap-1 bg-surface text-foreground border-border hover:bg-muted`;

/** A menu row's picture and words, as Figma's "Member options" (OSO-1818). */
function MenuRowLabel({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex items-center gap-3">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
        {icon}
      </svg>
      {children}
    </span>
  );
}

/**
 * MEDLEM — THE WAY OUT OF THE GROUP, AND WHAT YOU HEAR FROM IT (OSO-1818).
 *
 * Five people in one day could not find how to leave a group, or how to stop
 * its notifications: the button was a picture of a person with a tick, and
 * the notifications a bell beside it. Now it says "Medlem" with a chevron,
 * as other group platforms do (Jakob's law), and its menu holds all of it:
 * Administrer notifikationer (the bell's switches, in a dialog), Anmeld
 * gruppen, and — under a line — Forlad gruppen, which asks first
 * (`LeaveGroupFlow`).
 */
function MembershipButton({ group }: { group: Group }) {
  const t = useT(m);
  const tr = useT(groupReportMessages);
  const flow = useLeaveGroupFlow(group);
  // OSO-1527: a member reports the group from here, so members get no extra button.
  const report = useGroupReport(group.id);
  const [notifications, setNotifications] = useState(false);
  // The switches are read with the button, as the bell read them: read on
  // the click, the dialog opened with a loading circle and grew when they came.
  useNotificationPreferences();
  return (
    <div className="relative">
      <ActionMenu
        label={t.memberButton}
        className="w-full"
        panelClassName="top-full mt-1 w-64"
        triggerClassName={cn(MEMBER_ROW_BUTTON, "w-full justify-center pl-3 pr-2")}
        triggerContent={
          <>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {/* Lucide's user-round-check */}
              <path d="M2 21a8 8 0 0 1 13.292-6" />
              <circle cx="10" cy="8" r="5" />
              <path d="m16 19 2 2 4-4" />
            </svg>
            <span>{t.memberButton}</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="ml-1">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </>
        }
      >
        {/* OSO-395: what you hear from THIS group. Members only — the
            endpoint refuses anybody who is not active, and this button is a member's. */}
        <ActionMenuItem onSelect={() => setNotifications(true)}>
          <MenuRowLabel
            icon={
              <>
                <path d="M10.268 21a2 2 0 0 0 3.464 0" />
                <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />
              </>
            }
          >
            {t.manageNotifications}
          </MenuRowLabel>
        </ActionMenuItem>
        <ActionMenuItem onSelect={report.start}>
          <MenuRowLabel
            icon={<path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528" />}
          >
            {tr.reportGroup}
          </MenuRowLabel>
        </ActionMenuItem>
        {group.can.leave && (
          <>
            <ActionMenuSeparator />
            <ActionMenuItem onSelect={flow.ask}>
              <MenuRowLabel
                icon={
                  <>
                    {/* Lucide's square-arrow-left-exit */}
                    <path d="M13 21h6a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-6" />
                    <path d="m9 16-4-4 4-4" />
                    <path d="M5 12h12" />
                  </>
                }
              >
                {t.leaveGroup}
              </MenuRowLabel>
            </ActionMenuItem>
          </>
        )}
      </ActionMenu>
      {flow.error}
      {flow.dialog}
      {report.dialog}
      {notifications && (
        <GroupNotificationsDialog
          groupId={group.id}
          groupSlug={group.slug}
          hiddenFromFeed={group.viewerMembership?.hiddenFromFeed ?? false}
          onClose={() => setNotifications(false)}
        />
      )}
    </div>
  );
}

/**
 * THE "⋯" BESIDE BLIV MEDLEM (OSO-1527): for somebody signed in who is not a
 * member, what a member finds under the card's own buttons. Del gruppe hands
 * the address to the device's share sheet, or copies it where there is none;
 * Anmeld gruppe goes to Theta's own team, never to the group's admins.
 *
 * Følg gruppen (OSO-1524) first, on a group public to everyone: its posts in
 * the home feed and nothing else. "Bliv medlem" stays beside it.
 */
function GroupMoreMenu({ group }: { group: Group }) {
  const tr = useT(groupReportMessages);
  const tf = useT(groupFollowMessages);
  const follow = useFollowGroup(group.slug);
  const followable = isFollowable(group);
  const ts = useT(shareMessages);
  const { status, copy } = useCopyToClipboard();
  const report = useGroupReport(group.id);
  // Read in the handler, so the header renders on the server.
  const url = () => `${window.location.origin}/grupper/${group.slug}`;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  return (
    <div>
      <ActionMenu
        label={tr.moreFor(group.name)}
        triggerTitle={tr.moreFor(group.name)}
        panelClassName="top-full mt-1 w-56"
        triggerClassName={`${GROUP_ICON_BUTTON} bg-surface text-foreground border-border hover:bg-muted`}
        triggerContent={
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="12" r="1.75" />
            <circle cx="12" cy="12" r="1.75" />
            <circle cx="19" cy="12" r="1.75" />
          </svg>
        }
      >
        {(followable || group.isFollowing) && (
          <ActionMenuItem disabled={follow.isPending} onSelect={() => follow.mutate(!group.isFollowing)}>
            {group.isFollowing ? tf.unfollow : tf.follow}
          </ActionMenuItem>
        )}
        {/* Copying, the row is its own receipt ("Link kopieret!"), as in Del gruppen. */}
        <ActionMenuItem
          keepOpen={!canShare}
          onSelect={() =>
            canShare
              ? void navigator.share({ title: group.name, url: url() }).catch(() => {})
              : void copy(url())
          }
        >
          <span aria-live="polite">
            {status === "copied" ? ts.linkCopied : status === "failed" ? ts.copyFailed : tr.shareGroup}
          </span>
        </ActionMenuItem>
        <ActionMenuItem onSelect={report.start}>{tr.reportGroup}</ActionMenuItem>
      </ActionMenu>
      {report.dialog}
      {follow.isError && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {tf.followFailed}
        </p>
      )}
    </div>
  );
}

/**
 * DEL GRUPPEN — the group page's own address, in a menu like the
 * post's Del (OSO-958: a person-plus that shared an admin's invitation link
 * read as "add a person"): copy it, send it as a message, or the device's
 * share sheet. Every member. It is also how a member invites somebody: the
 * Inviter button beside it went (2026-12-12), and whoever the group lets
 * invite (`can.invite`) finds the open link and its QR code here, under a
 * line, as "Inviter til gruppen". Built as the sidebar's "Del link til
 * gruppe" builds it.
 */
function ShareGroupButton({ group }: { group: Group }) {
  const tg = useT(groupMessages);
  const ti = useT(groupsAdmin2Messages);
  const [inviting, setInviting] = useState(false);
  const tp = useT(postMessages);
  const ts = useT(shareMessages);
  const tc = useT(commonMessages);
  const { status, copy } = useCopyToClipboard();
  // On a phone, writing is Ny besked's own page (OSO-1532); a dialog from `sm` up.
  const sending = usePageOrDialog(() => sendAsMessageHref(`/grupper/${group.slug}`));
  const [notice, setNotice] = useNotice();
  // Read in the handlers, so the header renders on the server.
  const url = () => `${window.location.origin}/grupper/${group.slug}`;

  // ONE element in the card's row: `Notice` is an empty live region until it
  // speaks, and as a sibling it took a `gap-2` of its own in the row.
  return (
    <div>
      <ActionMenu
        label={tg.shareGroup}
        triggerTitle={tg.shareGroup}
        header={tg.shareGroup}
        panelClassName="top-full mt-1 w-56"
        triggerClassName={cn(MEMBER_ROW_BUTTON, "lg:pr-4")}
        // "Del" beside the picture where there is room for it, a computer (OSO-1818).
        triggerContent={
          <>
            <ShareIcon />
            <span className="max-lg:hidden">{tc.share}</span>
          </>
        }
      >
        {/* `keepOpen`: the row is its own receipt ("Link kopieret!"), as on a post. */}
        <ActionMenuItem keepOpen onSelect={() => void copy(url())}>
          <span aria-live="polite">
            {status === "copied" ? ts.linkCopied : status === "failed" ? ts.copyFailed : tp.copyLink}
          </span>
        </ActionMenuItem>
        <ActionMenuItem onSelect={() => sending.start()}>{tp.sendAsMessage}</ActionMenuItem>
        {typeof navigator.share === "function" && (
          <ActionMenuItem onSelect={() => void navigator.share({ title: group.name, url: url() }).catch(() => {})}>
            {tp.moreShareOptions}
          </ActionMenuItem>
        )}
        {/* As under the sidebar's button: a Skjult group is found only by its link (OSO-932). */}
        {group.privacyLevel === "secret_group" && (
          <ActionMenuNote>
            <span className="text-xs">{tg.hiddenLinkNote}</span>
          </ActionMenuNote>
        )}
        {group.can.invite && (
          <>
            <ActionMenuSeparator />
            <ActionMenuItem onSelect={() => setInviting(true)}>{ti.inviteToGroup}</ActionMenuItem>
          </>
        )}
      </ActionMenu>
      {/* To anyone you may write to: a group's page opens for anybody, behind its join wall. */}
      {sending.open && (
        <SendPostDialog
          link={url()}
          kind="group"
          onClose={sending.close}
          onSent={(said) => {
            sending.close();
            setNotice(said);
          }}
        />
      )}
      {inviting && <GroupInviteDialog group={group} onClose={() => setInviting(false)} />}
      <Notice notice={notice} />
    </div>
  );
}
