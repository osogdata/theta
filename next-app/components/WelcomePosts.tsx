"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import type { Group, UserProfile } from "@theta/api-client";
import { Avatar } from "@/components/ui/Avatar";
import { isLetterAvatarUrl } from "@/lib/avatar";
import { Button } from "@/components/ui/Button";
import { GroupInitial } from "@/components/GroupInitial";
import { VerifiedBadge } from "@/components/MitidBadge";
import { TimeAgo } from "@/components/TimeAgo";
import { flatGroups, useV1Groups } from "@/lib/hooks/useGroups";
import { useMyVerification, useVerificationGate } from "@/lib/hooks/useVerification";
import { useMarkWelcomedOnShow, useWelcome } from "@/lib/hooks/useWelcome";
import { useMyGroups } from "@/lib/hooks/useMyGroups";
import { memberCountLabel } from "@/lib/counts";
import { cookedToPlainText } from "@/lib/processCooked";
import { PROFILE_COVER_ASPECT_CLASS } from "@/lib/coverAspect";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/welcomePosts";
import orgMessages from "@/lib/i18n/messages/organisations";
import { TWO_STEP_SETTINGS } from "@/components/VerificationSheet";
import cGroup from "@/lib/i18n/messages/cGroup";
import profileMessages from "@/lib/i18n/messages/profile";
import gate from "@/lib/i18n/messages/verificationGate";
import welcomeScreen from "@/lib/i18n/messages/welcome";
import { ThetaMark } from "./ThetaMark";

/**
 * A NEW MEMBER'S TWO WELCOME POSTS (Figma "Post card" 235:7870 and
 * "Recommended groups" 235:7609, 2026-11-30): "Kom godt i gang" from Theta
 * Teamet, with the member's own profile card and the MitID ask, and three
 * groups from Udforsk grupper's "Anbefalet" order.
 *
 * THEY LOOK LIKE POSTS ON PURPOSE, so the first thing a newcomer reads
 * teaches them what a post is: the same card, the same author row, title and
 * text. They are not posts: nobody can react to them or comment, and nothing
 * is stored. They stand in the feed at the moment the member signed up, so the
 * feed's own posts push them down as they come (`FeedClient`).
 *
 * They take the place of "Gør din profil færdig" and the no-groups card for
 * the members they are shown to (`useWelcomePosts`), and of `/velkommen` for
 * somebody who came through a personal invitation: the inviter's groups lead
 * "Anbefalede grupper", and the posts being shown is the welcome being shown
 * (`Me.welcome`), so an older app does not open `/velkommen` after them.
 */
export function WelcomePosts({ profile, at }: { profile: UserProfile; at: string }) {
  useMarkWelcomedOnShow();
  // An organisation's account (drizzle/0202): no MitID and no groups to join, so its own post only.
  if (profile.organisation) return <OrganisationWelcomePost profile={profile} at={at} />;
  return (
    <>
      <WelcomePost profile={profile} at={at} />
      <RecommendedGroupsPost />
    </>
  );
}

/** The θ on the brand colour: Theta Teamet's face, at a post author's 32px. */
function TeamAvatar() {
  return (
    <span aria-hidden="true" className="shrink-0 w-8 h-8 rounded-full bg-primary flex items-center justify-center forced-colors:border forced-colors:border-[color:CanvasText]">
      <ThetaMark tone="white" width={20} height={20} className="w-5 h-5" />
    </span>
  );
}

/** "Kom godt i gang": who the post is from, the welcome, the profile card and MitID. */
function WelcomePost({ profile, at }: { profile: UserProfile; at: string }) {
  const t = useT(m);
  const { verification } = useVerificationGate();
  const verified = !!profile.mitIdVerifiedAt || !!verification?.isVerified;
  return (
    // The feed's posts' edge (PostCard under a group tab): feed-edge on a phone.
    <article className="bg-surface rounded-card border border-border max-sm:border-feed-edge">
      <div className="px-gutter pt-4 pb-4">
        <div className="flex items-center gap-2.5">
          <TeamAvatar />
          <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-semibold text-foreground text-sm truncate py-1">{t.team}</span>
            <TimeAgo date={at} />
          </div>
        </div>
        <h2 className="text-base font-semibold text-foreground mt-2 [font-family:var(--font-inter)]">{t.welcomeTitle}</h2>
        <div className="text-muted-foreground text-content mt-2 leading-relaxed space-y-[1lh]">
          <p>{t.welcomeHello(profile.firstName?.trim() || null)}</p>
          {/* A post's words stay as they were written: only the boxes under them follow the member. */}
          <p>{t.welcomeMitid}</p>
        </div>
        <div className="mt-4 flex flex-col gap-1">
          <ProfileCard profile={profile} />
          {!verified && <MitidAsk />}
        </div>
      </div>
    </article>
  );
}

/**
 * "Kom godt i gang" for an ORGANISATION's own account: its profile, how it
 * comes to write (a group admin invites it), and two-step in MitID's place,
 * which is what makes it able to write. Not "Anbefalede grupper": it cannot
 * be an ordinary member of one.
 */
function OrganisationWelcomePost({ profile, at }: { profile: UserProfile; at: string }) {
  const t = useT(m);
  const to = useT(orgMessages);
  const { verification } = useVerificationGate();
  return (
    <article className="bg-surface rounded-card border border-border max-sm:border-feed-edge">
      <div className="px-gutter pt-4 pb-4">
        <div className="flex items-center gap-2.5">
          <TeamAvatar />
          <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-semibold text-foreground text-sm truncate py-1">{t.team}</span>
            <TimeAgo date={at} />
          </div>
        </div>
        <h2 className="text-base font-semibold text-foreground mt-2 [font-family:var(--font-inter)]">{t.welcomeTitle}</h2>
        <div className="text-muted-foreground text-content mt-2 leading-relaxed space-y-[1lh]">
          <p>{to.welcomeHello(profile.name ?? "")}</p>
          <p>{to.welcomeHow}</p>
        </div>
        <div className="mt-4 flex flex-col gap-1">
          <ProfileCard profile={profile} />
          {!verification?.isVerified && <TwoStepAsk />}
        </div>
      </div>
    </article>
  );
}

/**
 * "Slå totrinsbekræftelse til": an organisation's account's MitID box, the
 * same look, to the two-step settings (what makes it able to write).
 */
export function TwoStepAsk() {
  const to = useT(orgMessages);
  return (
    <Link
      href={TWO_STEP_SETTINGS}
      className="block rounded-xl bg-highlight-muted p-5 text-sm text-foreground transition-[filter] hover:brightness-95 forced-colors:border forced-colors:border-[color:LinkText]"
    >
      <span className="block font-semibold">{to.setUpTwoStep}</span>
      <span className="block mt-1">{to.twoStepAskBody}</span>
    </Link>
  );
}

/**
 * The member's own profile as others will meet it (the hover card's cover and
 * face, `ProfileHoverCard`), with the way to fill it in. A written bio is
 * shown; under it, the ask for whatever is still missing — the picture, the
 * bio, or both — gone once the profile has both.
 */
export function ProfileCard({ profile }: { profile: UserProfile }) {
  const t = useT(m);
  const tp = useT(profileMessages);
  const bio = profile.bioText?.trim();
  // The ask names what is still missing, and goes once both are there.
  const photo = !isLetterAvatarUrl(profile.avatar.medium);
  const ask = !photo && !bio ? t.profileAddBoth : !photo ? t.profileAddPhoto : !bio ? t.profileAddBio : null;
  return (
    <div className="bg-surface-2 rounded-xl overflow-hidden pb-6">
      <div className={`relative ${PROFILE_COVER_ASPECT_CLASS} max-h-[100px] w-full bg-gradient-to-br from-indigo-400 via-purple-400 to-pink-400`}>
        {profile.coverUrl && <img src={profile.coverUrl} alt="" className="w-full h-full object-cover" />}
      </div>
      <div className="px-5">
        <div className="relative -mt-8 mb-2 w-16 h-16 rounded-full border-[3px] border-border overflow-hidden bg-surface">
          <Avatar url={profile.avatar.medium} name={profile.name ?? ""} alt="" size="full" />
        </div>
        <p className="text-base font-semibold text-foreground">{profile.name}</p>
        {/* The profile's own badge (ProfileClient): MitID, or "Verificeret af Theta". */}
        <VerifiedBadge person={profile} mitidLabel={tp.verifiedWithMitid} className="mt-1.5" />
        {bio && <p className="mt-2 text-sm text-foreground line-clamp-3 wrap-anywhere">{bio}</p>}
        {ask && <p className="mt-2 text-sm italic text-subtle-foreground">{ask}</p>}
        {/* The profile's ✎ button (EditButton's OUTLINE_ICON_BUTTON): the card's own fill inside the border, and its pencil in a box. */}
        <Button asChild variant="outline" className="mt-4 w-full bg-surface">
          <Link href={`/profil/${profile.id}?rediger=1`}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
              <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" />
            </svg>
            {t.editProfile}
          </Link>
        </Button>
      </div>
    </div>
  );
}

/**
 * "Bekræft, at du er dig, med MitID": the whole box is the way to
 * Indstillinger → Verificering, which says why and offers MitID and the
 * meeting without it, rather than straight into MitID.
 *
 * A group an invitation led to is kept until then (OSO-1577 `heldJoins`):
 * the box names it, the best reason there is to verify now.
 */
export function MitidAsk() {
  const t = useT(m);
  const tg = useT(gate);
  const locale = useLocale();
  const { readOnly } = useVerificationGate();
  // Joins are only kept while verification is enforced, so nothing to ask before.
  const { data: mine } = useMyVerification(readOnly);
  const kept = readOnly ? (mine?.heldJoins ?? []).map((held) => held.group.name) : [];
  return (
    <Link
      href="/indstillinger/verificering"
      className="flex items-center gap-3 rounded-xl bg-highlight-muted p-5 transition-[filter] hover:brightness-95 forced-colors:border forced-colors:border-[color:LinkText]"
    >
      <span className="flex-1 min-w-0 text-sm text-foreground">
        <span className="block font-semibold">{t.mitidTitle}</span>
        <span className="block mt-1">
          {kept.length > 0 ? tg.signupKept(new Intl.ListFormat(locale, { type: "conjunction" }).format(kept)) : t.mitidBody}
        </span>
      </span>
      {/* MitID's own blue on white, in dark too, as its button: the brand's, not a token. */}
      <span className="shrink-0 flex items-center justify-center h-8 px-4 rounded-lg bg-white forced-colors:bg-[Canvas]">
        <span
          role="img"
          aria-label="MitID" // i18n-ignore: a name
          className="block h-3 aspect-[606/159] bg-[#0060e6] [mask:url(/mitid-logo.png)_center/contain_no-repeat] forced-colors:forced-color-adjust-none forced-colors:bg-[color:LinkText]"
        />
      </span>
    </Link>
  );
}

/** How many groups the card recommends, and how many it asks for to have that many left once the member's own are out. */
const SHOWN = 3;
const ASKED = 12;

/** A group card's facts: a directory row has them all, an inviter's recommendation (`RecommendedGroup`) no count or description. */
type CardGroup = Pick<Group, "id" | "slug" | "name" | "privacyLevel" | "coverImageUrl"> &
  Partial<Pick<Group, "memberCount" | "descriptionHtml">>;

/**
 * "Anbefalede grupper": the top of Udforsk grupper's "Anbefalet" order, less
 * the groups the member is already in. Each card is the group's door, as in
 * Udforsk grupper; the header goes there. Nothing to recommend, no post.
 *
 * CAME THROUGH A PERSONAL INVITATION: "Anna anbefaler disse grupper", her
 * link's groups first (all of them: they are why the member is here), the
 * directory's after them up to three. What `/velkommen` showed, in the feed.
 *
 * A GROUP THE MEMBER IS ALREADY IN IS LEFT OUT, by their own list: the posts
 * never expire, and the directory's first rows rarely hold the member's groups.
 * A join kept until they are verified is theirs too (the MitID box names it).
 * Nothing is drawn until the invitation has answered, so the card does not
 * swap three directory groups for the inviter's under the reader.
 */
function RecommendedGroupsPost() {
  const t = useT(m);
  const tw = useT(welcomeScreen);
  const { data } = useV1Groups({ sort: "recommended", limit: ASKED });
  const { data: welcome, isPending: welcomePending } = useWelcome();
  const inviter = welcome?.groups.length ? welcome.inviter : null;
  const { data: mine, isPending: minePending } = useMyGroups({ enabled: !!inviter });
  const { readOnly } = useVerificationGate();
  const { data: verification, isPending: verificationPending } = useMyVerification(readOnly);
  const directory = flatGroups(data);
  const joined = new Set<number>([
    ...directory.filter((g) => g.viewerMembership?.status === "active" && !g.viewerMembership.isInherited).map((g) => g.id),
    ...(mine ?? []).map((g) => g.id),
    ...(readOnly ? (verification?.heldJoins ?? []).map((held) => held.group.id) : []),
  ]);
  // A held join is the invitation's own group, so it is waited for too, or it shows and then goes.
  if (welcomePending || (inviter && (minePending || (readOnly && verificationPending)))) return null;
  const invited: CardGroup[] = inviter ? (welcome?.groups ?? []).filter((g) => !joined.has(g.id)) : [];
  const rest = directory.filter((g) => !joined.has(g.id) && !invited.some((i) => i.id === g.id));
  const groups: CardGroup[] = [...invited, ...rest.slice(0, Math.max(0, SHOWN - invited.length))];
  if (groups.length === 0) return null;
  const heading = invited.length > 0 && inviter ? tw.recommends(inviter.name) : t.recommendedGroups;
  return (
    // A post's card under a group tab (PostCard): the tab's edge colour round it on a phone too.
    <article className="bg-surface rounded-card border border-border max-sm:border-feed-edge">
      {/* The posts' group tab (GroupTab), with the card's words in it. */}
      <Link
        href="/grupper"
        // The heading first, as it is seen (WCAG 2.5.3), then where the link goes.
        aria-label={heading === t.recommendedGroups ? t.allRecommended : `${heading}. ${t.allRecommended}`}
        className="flex min-h-11 sm:min-h-9 items-center gap-2.5 px-gutter py-1.5 rounded-t-[calc(var(--radius-card)-1px)] border-b border-border max-sm:border-feed-edge text-foreground transition-colors hover:bg-muted forced-colors:hover:underline active:opacity-70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {inviter && invited.length > 0 && <Avatar url={inviter.avatar.small} name={inviter.name} alt="" size="xs" />}
        <h2 className="flex-1 min-w-0 text-[0.9375rem] leading-tight font-normal [font-family:var(--font-inter)]">{heading}</h2>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-muted-foreground">
          <path d="m9 6 6 6-6 6" />
        </svg>
      </Link>
      {/* Sideways, as the frame has it: on a phone the third card peeks in from the edge. */}
      <ul className="flex gap-2 overflow-x-auto no-scrollbar snap-x snap-mandatory scroll-px-gutter px-gutter pt-4 pb-4">
        {groups.map((g) => (
          <li key={g.id} className="snap-start shrink-0 w-[200px] min-w-[170px]">
            <RecommendedGroupCard group={g} />
          </li>
        ))}
      </ul>
    </article>
  );
}

function RecommendedGroupCard({ group }: { group: CardGroup }) {
  const tg = useT(cGroup);
  const locale = useLocale();
  // The full cover, as Udforsk grupper's GroupCard: the thumbnails (96 and 240 px wide) blur at this size.
  const cover = group.coverImageUrl;
  // The text of the rendered markdown (GroupCard's): a card shows no "## ".
  const description = group.descriptionHtml ? cookedToPlainText(group.descriptionHtml).trim() : "";
  /**
   * THE DESCRIPTION HAS THE LINES THE NAME LEAVES: three under a name on one
   * line, two under one on two, so the card's text always fits its 140px and
   * nothing is cut through the middle of a line.
   */
  const nameRef = useRef<HTMLSpanElement>(null);
  const [nameLines, setNameLines] = useState(1);
  useLayoutEffect(() => {
    const el = nameRef.current;
    if (!el) return;
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
    setNameLines(Math.max(1, Math.round(el.getBoundingClientRect().height / lh)));
  }, [group.name]);
  return (
    <Link
      href={`/grupper/${group.slug}`}
      // The profile card's surface-2, no border: the two boxes in the welcome posts are one kind.
      className="flex h-[229px] flex-col overflow-hidden rounded-xl bg-surface-2 transition-colors hover:bg-muted forced-colors:border forced-colors:border-[color:CanvasText]"
    >
      {cover ? (
        <img src={cover} alt="" className="w-full flex-1 min-h-0 object-cover" />
      ) : (
        <GroupInitial id={group.id} name={group.name} cover className="w-full flex-1 min-h-0 text-3xl font-bold" />
      )}
      <span className="block h-[140px] shrink-0 px-3 py-4">
        <span ref={nameRef} className="text-sm font-semibold text-foreground line-clamp-2">{group.name}</span>
        <span className="block mt-1 text-xs text-muted-foreground">
          {tg.privacy(group.privacyLevel)}
          {group.memberCount != null && (
            <>
              {" · "/* i18n-ignore: a separator */}
              {memberCountLabel(group.memberCount, locale)}
            </>
          )}
        </span>
        {description && (
          <span className={`mt-2 text-xs text-foreground wrap-anywhere ${nameLines > 1 ? "line-clamp-2" : "line-clamp-3"}`}>
            {description}
          </span>
        )}
      </span>
    </Link>
  );
}
