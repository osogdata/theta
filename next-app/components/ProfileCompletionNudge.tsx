"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { type UserProfile } from "@theta/api-client";
import { isLetterAvatarUrl } from "@/lib/avatar";
import { thetaApi } from "@/lib/api/theta";
import { useCurrentUser } from "@/lib/hooks/useCurrentUser";
import { Button, Card, CardContent } from "@/components/ui";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cProfile";
import { MitidAsk, ProfileCard } from "@/components/WelcomePosts";
import { useVerificationGate } from "@/lib/hooks/useVerification";

/**
 * "FINISH YOUR PROFILE" — ONE DISMISSIBLE CARD, ON ONE SURFACE (OSO-430)
 *
 * The ask was to NUDGE people into a real name, a picture and (softly) a line
 * about themselves. Deliberately NOT what this is:
 *
 *  - not a blocking onboarding wizard and not a modal — it is a card at the
 *    top of the feed, the one surface everybody lands on, and scrolling past
 *    it costs nothing;
 *  - not a second nudge anywhere else. Nudging in three places is how a
 *    prompt becomes noise;
 *  - not a completeness meter, a settings toggle, a badge or a mail. None of
 *    that was asked for.
 *
 * IT ENDS BY ITSELF. Two ways out, and both are permanent: fill the profile
 * in (`gaps` empties and the card stops rendering for good), or dismiss it
 * (persisted, so it does not come back on the next page load). There is no
 * third state where it reappears to ask again.
 *
 * NO ENDPOINT WAS ADDED. `name` and `avatar` ride on `GET /me`; `bioText`
 * comes from `GET /users/{id}` on the SAME query key the profile page and the
 * MitID banner already use (`["v1", "user", id]`), so the card is a third
 * reader of a cache entry rather than a third request.
 */

/** One thing the profile is still missing. Order is the order we ask in. */
export type ProfileGap = "name" | "avatar" | "bio";

/**
 * What is still missing, in the order the card lists it.
 *
 * THE HALVES ARE ON THE WIRE NOW (OSO-430): `firstName`/`lastName` are the
 * stored fact `name` is generated from, so "has a full name" is simply "both
 * halves present" — no word counting, no `Bruger {id}` sentinel to recognise
 * (the halves are raw; the server never substitutes a label here).
 */
export function profileGaps(profile: {
  id: number;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
  bioText: string | null;
  /** An organisation's account has one name, kept as `firstName`, and no last name. */
  isOrganisation?: boolean;
}): ProfileGap[] {
  const gaps: ProfileGap[] = [];
  if (
    (profile.firstName?.trim() ?? "") === "" ||
    (!profile.isOrganisation && (profile.lastName?.trim() ?? "") === "")
  ) {
    gaps.push("name");
  }
  if (isLetterAvatarUrl(profile.avatarUrl)) gaps.push("avatar");
  if ((profile.bioText?.trim() ?? "") === "") gaps.push("bio");
  return gaps;
}

/**
 * THE BIO ALONE IS NOT WORTH INTERRUPTING FOR. The report itself hedged it
 * ("måske også en beskrivelse"), so a profile with a full name and a picture
 * is DONE as far as this card is concerned — the bio only ever rides along as
 * an extra line on a card that a missing name or picture had already earned.
 */
export function shouldNudge(gaps: ProfileGap[]): boolean {
  return gaps.includes("name") || gaps.includes("avatar");
}

/**
 * A NEW KEY FOR THE MERGED CARD (2026-11-30): it asks for MitID now too, in
 * the banner's place, and closing the old profile-only card was no answer to
 * that. Everybody sees it once more, and its ✕ is for good again.
 */
const DISMISSED_KEY = "profile_card_dismissed";

/**
 * `localStorage` THROWS, AND IT THROWS ON THE READ TOO.
 *
 * A browser set to block site data (Chrome's "block all cookies", Firefox's
 * strict mode, an iframe with no storage access) raises `SecurityError` from
 * the `localStorage` ACCESSOR itself, before `getItem` is reached — and the
 * read below happens in an effect, i.e. during commit, so an uncaught throw
 * does not just lose the dismissal: it propagates to the route's error
 * boundary and takes the whole feed down with it. A failed WRITE (quota,
 * Safari private mode) must not stop the card disappearing either.
 *
 * Both are wrapped for that reason, in the shape every other reader of
 * `localStorage` in this app already uses — `lib/hooks/useDraft.ts`,
 * `lib/hooks/useSubmitShortcut.ts`, `InstallPrompt`, `PushPrompt`.
 */
function readDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === "true";
  } catch {
    // No storage — the card is shown, and dismissing it lasts this page load.
    return false;
  }
}

function rememberDismissed(): void {
  try {
    localStorage.setItem(DISMISSED_KEY, "true");
  } catch {
    // Ignore write failures (quota, privacy mode); the card still goes away.
  }
}

export function ProfileCompletionNudge() {
  const t = useT(m);
  const { data: currentUser } = useCurrentUser();
  const { verification } = useVerificationGate();
  // Starts hidden: `localStorage` does not exist during SSR, and reading it in
  // render would be a hydration mismatch. The effect below corrects it on
  // mount, so the card can only ever appear — never flash and disappear.
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDismissed(readDismissed());
  }, []);

  /**
   * The same key `/profil/{id}` and `/indstillinger/verificering` read, so the
   * three share one cache entry and one request. `bioText` is the only field
   * here that `GET /me` does not carry.
   */
  const { data: profile } = useQuery<UserProfile>({
    queryKey: ["v1", "user", currentUser?.id],
    queryFn: () => thetaApi.user(currentUser!.id),
    enabled: !!currentUser && !dismissed,
    staleTime: 5 * 60 * 1000,
    retry: retryUnlessRefused,
  });

  if (!currentUser || dismissed || !profile) return null;

  const gaps = profileGaps({
    id: profile.id,
    firstName: profile.firstName,
    lastName: profile.lastName,
    avatarUrl: profile.avatar?.large ?? null,
    bioText: profile.bioText,
    isOrganisation: !!profile.organisation,
  });
  // MitID is asked here now, not in a banner across the site (2026-11-30).
  // An organisation's account never verifies with MitID (drizzle/0202): its two-step is asked for elsewhere.
  const verified =
    !!profile.organisation || !!profile.mitIdVerifiedAt || !!profile.thetaVerifiedAt || !!verification?.isVerified;
  if (!shouldNudge(gaps) && verified) return null;

  function dismiss() {
    rememberDismissed();
    setDismissed(true);
  }

  return (
    // The feed's posts' edge (PostCard under a group tab): feed-edge on a phone.
    <Card className="max-sm:border-feed-edge">
      <CardContent className="p-5">
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <h2 className="font-semibold text-foreground">
              {t.nudgeTitle}
            </h2>
            <p className="text-sm text-muted-foreground mt-0.5">
              {t.nudgeIntro}
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={dismiss}
            aria-label={t.hideNudge}
            className="shrink-0 px-2 text-muted-foreground"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </Button>
        </div>

        {/* The welcome post's two boxes (WelcomePosts): the profile as others
            meet it, with its own "Rediger profil" straight into the profile
            page's editor, and MitID until the member is verified. */}
        <div className="mt-4 flex flex-col gap-1">
          <ProfileCard profile={profile} />
          {!verified && <MitidAsk />}
        </div>
      </CardContent>
    </Card>
  );
}
