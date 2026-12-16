"use client";

import { OrganisationFactsBlock, VouchedByBadges } from "@/components/OrganisationBadge";
import { VerificationBadge } from "@/components/interop/VerificationBadge";
import { MessagesIcon } from "@/components/HeaderIcons";
import { useState, useEffect, useCallback, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useLogout } from "@/lib/hooks/useLogout";
import { meKey, useMe } from "@/lib/hooks/useCurrentUser";
import { isThetaError, type UserProfile } from "@theta/api-client";
import { thetaApi } from "@/lib/api/theta";
import { useUpdateMe } from "@/lib/hooks/useProfile";
import { useTitle } from "@/lib/hooks/useTitle";
import { useSendMessageById } from "@/lib/hooks/useSendMessageById";
import { useUserMessaging } from "@/lib/hooks/useUserMessaging";
import { useUpload } from "@/lib/hooks/useUpload";
import { Avatar } from "@/components/ui/Avatar";
import { ImageCropper, croppedFile } from "@/components/ImageCropper";
import { CoverFlow } from "@/components/krea/CoverFlow";
import { VerificationBadges } from "@/components/MitidBadge";
import vn from "@/lib/i18n/messages/verifiedName";
import { MitidAsk, TwoStepAsk } from "@/components/WelcomePosts";
import { LocationPicker } from "@/components/LocationPicker";
import { Input } from "@/components/ui/Input";
import { SignInToSee } from "@/components/SignInToSee";
import { lookupLocation, locationLabel } from "@/lib/locations";
import Link from "next/link";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { PROFILE_COVER_ASPECT, PROFILE_COVER_ASPECT_CLASS } from "@/lib/coverAspect";
import { ProfileLoading, useKnownPerson } from "@/components/ProfileLoading";
import { useLoadGate } from "@/components/ui/Loading";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/profile";
import orgMessages from "@/lib/i18n/messages/organisations";
import common from "@/lib/i18n/messages/common";
import strangerMessages from "@/lib/i18n/messages/strangerDms";
import inviterMessages from "@/lib/i18n/messages/inviter";
import contactsMessages from "@/lib/i18n/messages/contacts";
import bookmarkMessages from "@/lib/i18n/messages/bookmarks";
import headerMessages from "@/lib/i18n/messages/cSiteHeader";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EditButton } from "@/components/EditButton";
import { AdminIcon, BookmarkIcon, ContactsIcon, InviteIcon } from "@/components/HeaderIcons";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { ProfileLinkList, ProfileLinksEditor } from "@/components/ProfileLinks";
import { GroupInitial } from "@/components/GroupInitial";
import roleMessages from "@/lib/i18n/messages/cProfile";
import { linkDrafts, linkProblem, linksBody, linksDiffer, type ProfileLinkDraft } from "@/lib/profileLinks";
import { NOTICE_MS } from "@/lib/notice";
import { CoverButton } from "@/components/CoverButton";
import { ContactButton } from "@/components/ContactButton";

/**
 * THE PROFILE PAGE, ON /api/v1 AND ADDRESSED BY ID
 *
 * The READ is `GET /api/v1/users/{id}` through the generated client. It used
 * to be `GET /theta/users/{username}/profile`, and the move is not a URL
 * cosmetic: with `username` off the v1 wire (O-21) there is no handle to route
 * on, and a route that resolved either form would serve the wrong person for
 * the ten accounts whose numeric username equals another user's id (O-21a, and
 * see the note in `page.tsx`).
 *
 * THE WRITES ARE `PATCH /me`, AND THAT DELETED THE MOST DANGEROUS CODE ON
 * THIS PAGE.
 *
 * There used to be three legacy writes here — `PUT
 * /theta/users/:username/profile`, Discourse's `avatar/pick.json` and its
 * password endpoint — all keyed by a HANDLE taken from the SESSION while the
 * form was seeded from the SUBJECT. Keeping that safe took a thirty-line
 * `legacyWriteUsername` guard whose comment spelled out the failure it was
 * holding off: the day `can.edit` grew a moderator arm, a moderator pressing
 * "Gem" on somebody else's profile would overwrite their OWN name and bio with
 * that person's, and be told "Profilen er gemt."
 *
 * `PATCH /me` has no subject to get wrong. It edits the caller, §2.14 merges
 * the AVATAR into it so a picture and a name are one partial update, and there
 * is no route that edits anybody else — the legacy platform-admin path is
 * deliberately not replaced. The guard, the "din session er ikke klar endnu"
 * branch and `canWriteLegacy` all go with it.
 */
/** A full-width button under the profile card (a phone's Indstillinger and Log ud). */
const PAGE_BUTTON = "flex items-center justify-center gap-2 w-full min-h-11 px-4 rounded-xl border border-border bg-surface text-sm font-semibold transition-colors";

export default function ProfileClient({
  userId,
  initialProfile,
}: {
  userId: number;
  /**
   * The profile as `page.tsx` read it on the server (OSO-686), or `null` when
   * that read did not resolve — a transport failure or a signed-out 401,
   * either of which leaves this component fetching exactly as it always did. A `notFound` never reaches
   * here: the page has already answered 404.
   *
   * "Exactly as it always did" includes drawing its own error state: since
   * OSO-691 the arms below answer `notFound`, signed-out AND every other
   * failure, so a 500 or a timeout on both reads leaves a message and a retry
   * rather than the skeleton.
   *
   * WHEN THIS PROP IS A PROFILE, that error arm is deliberately unreachable:
   * it is keyed on there being nothing to show, and a seeded profile survives
   * a failed refetch. The seeding therefore only ever hides an error the
   * reader had no use for.
   */
  initialProfile?: UserProfile | null;
}) {
  const locale = useLocale();
  const tc = useT(common);
  const ti = useT(inviterMessages);
  const tb = useT(bookmarkMessages);
  const tk = useT(contactsMessages);
  const th = useT(headerMessages);
  const { data: me } = useMe();
  const tr = useT(roleMessages);
  const t = useT(m);
  const to = useT(orgMessages);
  const ts = useT(strangerMessages);
  const queryClient = useQueryClient();
  const logout = useLogout();
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const searchParams = useSearchParams();
  const mitidParam = searchParams.get("mitid");
  const welcomeParam = searchParams.get("welcome");
  /**
   * `?rediger=1` OPENS THE EDITOR ON ARRIVAL (OSO-430). The profile-completion
   * nudge on the feed links here, as does the welcome card's "Redigér din
   * profil" step (OSO-776), and a nudge that lands you on a read-only
   * page with one more button to find is a nudge that got dropped. Only ever
   * honoured on your OWN profile — `isOwn` is the server's `can.edit`, so the
   * param can no more open somebody else's form than the button could.
   */
  const editParam = searchParams.get("rediger");

  // Memoised because `handleCroppedImage` closes over it: a fresh array every
  // render would make that callback a fresh function every render too.
  const profileKey = useMemo(() => ["v1", "user", userId] as const, [userId]);
  const { data: profile, isLoading, error, refetch } = useQuery({
    queryKey: profileKey,
    queryFn: () => thetaApi.user(userId),
    // A 404 is a real answer, not a transport failure: missing, staged or
    // deleted are deliberately one answer (D7), and a 401 is signed out.
    // Retrying either would be retrying a correct response.
    retry: retryUnlessRefused,
    // The server's copy, when there is one. No `staleTime` here means the 60 s
    // global applies, so this is a request saved rather than merely unblocked.
    ...(initialProfile ? { initialData: initialProfile } : {}),
  });
  const gate = useLoadGate(!!profile, { once: true });
  // Its card's top drawn already while it loaded, from a person this browser
  // knew (`ProfileLoading`): that is not faded in a second time.
  const framed = !!useKnownPerson(userId);

  /**
   * "This is me" — taken from the SERVER'S capability, not from a client-side
   * identity comparison (D11: `can` is the affordance source of truth). It is
   * exactly the rule `PATCH /me` enforces, so the edit affordances cannot
   * offer something the write would refuse.
   */
  const isOwn = profile?.can.edit ?? false;

  /**
   * Direct-message affordance. `can.message` is already on the profile — the
   * same verdict `POST /conversations` enforces, no staff exemption — so the
   * second call is only about WHERE the button goes: into an existing thread,
   * or into the composer. `useSendMessageById` owns that decision and is
   * shared with the profile hover card so the two cannot drift.
   */
  const canSendMessage = profile?.can.message ?? false;
  const {
    isRequest: dmIsRequest,
    dmError,
    dmBusy,
    handleSendMessage,
  } = useSendMessageById(userId, canSendMessage, profile?.name ?? "");
  /**
   * OSO-1341: somebody who takes messages from shared groups only is not a
   * missing button but a disabled one, with the reason in words. `can.message`
   * is a boolean, so the reason is asked of `GET /users/{id}/messaging` — and
   * only on another person's profile that said no.
   */
  const { data: messagingRefusal } = useUserMessaging(
    userId,
    !!profile && !isOwn && !canSendMessage,
  );
  const refusedBySetting = !canSendMessage && messagingRefusal?.reason === "recipient_setting";
  /**
   * KONTAKTER (OSO-2340): on somebody else's profile (`GET /users/{id}` is
   * signed-in only, so not waiting on `me`, which the server render lacks).
   * Not on a group's bot, which cannot be a contact (the server's `404`), nor
   * on somebody the viewer has blocked (`can.unblock`): a block ends contact.
   * Where the server says no (`can.contact`: an organisation's account, or a
   * vouch that keeps the two apart, on either side) there is nothing to add or
   * accept, but a contact or a request from before stays, to remove or answer.
   */
  const mayContact = profile?.can.contact !== false;
  const contactState =
    profile && !isOwn && !profile.isBot && !profile.can.unblock && (mayContact || profile.contactState !== "none")
      ? (profile.contactState ?? null)
      : null;

  // Editing state
  const [editing, setEditing] = useState(false);
  // The two STORED halves (OSO-430): `users.first_name`/`last_name` are the
  // fact and `name` is generated from them, so the editor binds the halves
  // directly — nothing splits a display string any more.
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [bio, setBio] = useState("");
  const [baseLocation, setBaseLocation] = useState<string | null>(null);
  const [links, setLinks] = useState<ProfileLinkDraft[]>([]);
  const [showLinkErrors, setShowLinkErrors] = useState(false);
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [cropperImage, setCropperImage] = useState<File | null>(null);
  /** "Skift cover" is pressed: the pick step of `CoverFlow` is showing. */
  const [pickingCover, setPickingCover] = useState(false);

  const upload = useUpload();

  useTitle(profile?.name ?? null);

  // Seed the editable fields from the server, but never while the user is
  // editing: the old effect depended on `profile`, which react-query hands
  // back as a fresh object on every refetch, so a background refetch landing
  // mid-edit overwrote whatever had been typed. Keyed on the values rather
  // than the object so an identical refetch doesn't re-render either.
  const profileFields = profile
    ? [
        profile.firstName ?? "",
        profile.lastName ?? "",
        profile.bioText ?? "",
        profile.baseLocation ?? "",
        JSON.stringify(profile.links ?? []),
      ].join("\u0000")
    : null;
  const [seededFields, setSeededFields] = useState<string | null>(null);
  if (profile && !editing && seededFields !== profileFields) {
    setSeededFields(profileFields);
    setFirstName(profile.firstName ?? "");
    setLastName(profile.lastName ?? "");
    setBio(profile.bioText ?? "");
    setBaseLocation(profile.baseLocation ?? null);
    setLinks(linkDrafts(profile.links));
  }

  // Open the editor once, when the profile that decides `isOwn` has landed —
  // set in render (the pattern the seeding above already uses) rather than in
  // an effect, and latched so leaving edit mode does not re-enter it while the
  // param is still in the URL.
  const [editParamHonoured, setEditParamHonoured] = useState(false);
  if (!editParamHonoured && profile && isOwn && editParam === "1") {
    setEditParamHonoured(true);
    setEditing(true);
  }
  // Once honoured, the param leaves the address: Back to this page after
  // leaving it (which dropped the editor unsaved, as Annullér) shows the
  // profile, not an editor opened again.
  useEffect(() => {
    if (!editParamHonoured) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("rediger")) return;
    url.searchParams.delete("rediger");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [editParamHonoured]);

  // The avatar preview is a local override for the optimistic blob URL shown
  // during an upload (the render falls back to profile.avatar_url). Clearing
  // it back to the server value once that value actually changes is what ends
  // the optimistic state after the upload's invalidation lands.
  const [syncedAvatarUrl, setSyncedAvatarUrl] = useState<string | null>(null);
  if (profile && profile.avatar.large !== syncedAvatarUrl) {
    setSyncedAvatarUrl(profile.avatar.large);
    setAvatarPreviewUrl(profile.avatar.large);
  }

  // Auto-dismiss toast
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), NOTICE_MS);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  // Show toast and invalidate cache after MitID callback
  useEffect(() => {
    if (!mitidParam) return;
    if (mitidParam === "verified") {
      localStorage.removeItem("mitid_banner_dismissed");
      queryClient.invalidateQueries({ queryKey: profileKey });
      // Reacting to having arrived back from the MitID redirect, alongside a
      // localStorage write and a cache invalidation — a side effect of the
      // navigation, which is what an effect is for.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setToast({ type: "success", message: t.mitidVerified });
    } else if (mitidParam === "error") {
      const reason = searchParams.get("reason");
      const msg =
        reason === "already_verified"
          ? t.cprTaken
          : reason === "no_cpr"
          ? t.noCpr
          : t.mitidFailed;
      setToast({ type: "error", message: msg });
    }
  }, [mitidParam]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateMe = useUpdateMe();
  /**
   * A name already given changes once per account, for free
   * (`Me.nameChangesLeft`, drizzle/0201); with none left the fields are
   * read-only. Naming an unnamed account is free and always open.
   */
  const hasName = me?.firstName != null || me?.lastName != null;
  /**
   * A confirmed name ("Navn bekræftet") is words of the legal name: it is
   * changed under Indstillinger › Verificering, never typed here, and the
   * server refuses a typed one while it is on.
   */
  const nameConfirmed = me?.verifiedName != null;
  const nameUsedUp = hasName && (me?.nameChangesLeft ?? 1) <= 0;
  const nameLocked = nameConfirmed || nameUsedUp;
  const tv = useT(vn);

  // Save profile mutation. §1.7: an absent key is untouched, `null` clears.
  const saveProfile = useMutation({
    mutationFn: () => {
      const linkList = linksBody(links);
      return updateMe.mutateAsync({
        // §1.7: null clears — an emptied field really removes that half.
        // Locked: not sent at all, so the rest still saves.
        ...(nameLocked
          ? {}
          : {
              firstName: firstName.trim() === "" ? null : firstName.trim(),
              lastName: profile?.organisation || lastName.trim() === "" ? null : lastName.trim(),
            }),
        bioText: bio,
        baseLocation,
        // Only when edited (`linksDiffer` says why).
        ...(linksDiffer(profile?.links ?? [], linkList) ? { links: linkList } : {}),
      });
    },
    onSuccess: () => {
      setToast({ type: "success", message: t.saved });
      setEditing(false);
      setShowLinkErrors(false);
    },
    onError: (err) => {
      const waiting = isThetaError(err, "conflict");
      setToast({
        type: "error",
        // The name's 30-day wait says when it ends.
        message: waiting ? err.message : t.saveFailed,
      });
      // The wait began elsewhere (another tab, the app): fetch it, so the fields lock.
      if (waiting) void queryClient.invalidateQueries({ queryKey: meKey });
    },
  });

  // Avatar file selection — opens cropper
  const handleAvatarFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setCropperImage(file);
  };

  // The cover, from `CoverFlow`. Rejects when it is not saved, so a karton it
  // was made from is kept.
  const handleCroppedCover = useCallback(
    async (blob: Blob) => {
      try {
        const file = croppedFile(blob, "cover");
        const result = await upload.mutateAsync({ file, scope: { type: "profile_cover" } });
        // ONE PARTIAL UPDATE. `avatar/pick.json` and the profile PUT merged
        // (§2.14), so a picture and a name are the same verb.
        await updateMe.mutateAsync({ coverUploadId: result.id });
        setToast({ type: "success", message: t.coverUpdated });
      } catch (e) {
        setToast({ type: "error", message: t.coverFailed });
        throw e;
      }
    },
    [upload, updateMe, t]
  );

  // After cropping avatar, upload and pick
  const handleCroppedImage = useCallback(
    async (blob: Blob) => {
      setCropperImage(null);
      const localUrl = URL.createObjectURL(blob);
      setAvatarPreviewUrl(localUrl);

      try {
        const file = croppedFile(blob, "avatar");
        const result = await upload.mutateAsync({ file, scope: { type: "avatar" } });
        await updateMe.mutateAsync({ avatarUploadId: result.id });
        setToast({
          type: "success",
          message: t.avatarUpdated,
        });
      } catch {
        setToast({
          type: "error",
          message: t.avatarFailed,
        });
        setAvatarPreviewUrl(profile?.avatar.large ?? null);
      }
    },
    [profile, upload, updateMe, t]
  );

  /**
   * A `notFound` here is the SAME answer for three different cases — no such
   * id, a staged invite placeholder, and a deleted row — deliberately
   * indistinguishable (D7). The page must therefore say one thing, and must
   * not hint at which it got.
   *
   * `&& !profile`, like every arm below it. This one predates OSO-691 and was
   * the last exception in the ladder: a BACKGROUND read that 404s — the
   * account was deleted while somebody had the page open — used to replace a
   * rendered profile with this card. Keeping the stale view is the better of
   * the two: it goes away on the next navigation, and the actions on it fail
   * with their own errors, whereas swapping the page out destroys whatever is
   * in an open edit form.
   */
  if (isThetaError(error, "notFound") && !profile) {
    return (
      <div className="max-w-3xl mx-auto p-4">
        <div className="bg-surface rounded-2xl border border-border p-8 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-foreground">
            {t.notFound}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t.notFoundHint}
          </p>
        </div>
      </div>
    );
  }

  /**
   * SIGNED OUT, A PROFILE IS A 401 — OSO-695. The middleware sends a
   * signed-out browser to /login before it reaches this page, so the reader
   * who gets here is the one whose session lapsed; without this arm the 401
   * fell through to the skeleton below and never resolved.
   *
   * `&& !profile` for the same reason as the arm above, and this is the one
   * where the payload was worst: a session lapsing under a reader is EXACTLY
   * the case where the read succeeded first and a later one did not, so the
   * sign-in card landed on top of a profile that had been on screen for
   * minutes — with an open edit form and unsaved text inside it. The reader
   * still meets the sign-in card the moment they reload or act; they do not
   * lose what they had typed to find out.
   */
  if (isThetaError(error, "unauthenticated") && !profile) {
    return (
      <div className="max-w-3xl mx-auto p-4">
        <div className="bg-surface rounded-2xl border border-border p-8 shadow-sm">
          <SignInToSee what={t.signInToSeeWhat} className="py-0" />
        </div>
      </div>
    );
  }

  /**
   * TOO MANY REQUESTS IS NOT A CONNECTION PROBLEM, AND MUST NOT OFFER A RETRY.
   *
   * `installRateLimit` is a blanket ceiling across `/api/v1/*` keyed on the
   * viewer, so a heavy session can 429 an ordinary profile read. Left to the
   * arm below, that reader was told to check their internet connection —
   * which is the wrong cause — and handed a button whose only effect is to
   * spend more of a budget that is already gone. Waiting is the only thing
   * that helps, so waiting is what it says.
   */
  if (isThetaError(error, "rateLimited") && !profile) {
    return (
      <div className="max-w-3xl mx-auto p-4">
        <div className="bg-surface rounded-2xl border border-border p-8 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-foreground">
            {t.rateLimited}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t.rateLimitedHint}
          </p>
        </div>
      </div>
    );
  }

  /**
   * EVERYTHING ELSE GETS A RETRY (OSO-691).
   *
   * Mostly a 500, a timeout or an offline browser — but NOT only those, and
   * the first version of this comment claimed otherwise. `retryUnlessRefused`
   * declines to retry EVERY 4xx, so any refusal the arms above do not name
   * lands here too: a 403 on a blocked viewer, a 422 from a malformed id that
   * got past `parseUserId`. None of them is an answer about this profile, all
   * of them used to fall through to the skeleton below and pulse forever, and
   * "try again" is a reasonable thing to offer for a refusal nobody
   * anticipated. `rateLimited` is the one where it is actively wrong, which is
   * why it has its own arm above.
   *
   * IT MUST COME AFTER THE TWO ARMS ABOVE, not replace them. A `notFound` is a
   * real answer (D7) and offering to retry it would say "there is something
   * here that failed to load" about a profile that is missing, staged or
   * deleted — the distinction those three cases exist to hide. This is the
   * same two-armed shape as `app/grupper/[slug]/GroupLayoutClient.tsx`, and
   * for the same reason: a 404 and a transport error must not look the same.
   *
   * `!profile` AND NOT `!isLoading`, which is the version this shipped as and
   * which review caught. An error does NOT mean there is nothing to show:
   * `page.tsx` seeds `initialData`, and react-query KEEPS the last good data
   * when a later read fails. So the flip that matters is a background refetch
   * — the 60 s `staleTime` expires, the reader returns to the tab,
   * `refetchOnWindowFocus` fires into a blip — and `status` goes to `error`
   * while `data` is still the profile on screen. Keyed on `isLoading` that
   * replaced a fully rendered profile (and, on your own, an open edit form)
   * with this card. Keyed on `!profile` a failed background read is silent,
   * which is what it should be: nothing the reader can see is missing.
   *
   * `isLoading` could not have guarded it either way, and the comment that
   * said it guarded the RETRY was wrong twice over. In react-query v5
   * `isLoading` is `isPending && isFetching`, and `error` is non-null only
   * once `status` is `"error"`, by which point `isPending` is false — so
   * `error && !isLoading` was just `error`. And there was nothing to guard:
   * see the button below.
   */
  if (error && !profile) {
    return (
      <div className="max-w-3xl mx-auto p-4">
        <div className="bg-surface rounded-2xl border border-border p-8 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-foreground">
            {t.loadFailed}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t.loadFailedHint}
          </p>
          {/* NO BUSY STATE, and none is reachable: a query with no data goes
              back to `pending` when it is refetched, so pressing this clears
              `error` and the component falls through to its own skeleton until
              the read settles. That IS the feedback — the button is not on
              screen to be disabled. */}
          <button
            type="button"
            onClick={() => refetch()}
            className="text-primary underline text-sm mt-3"
          >
            {t.tryAgain}
          </button>
        </div>
      </div>
    );
  }

  if (isLoading || !profile || !gate.show) return <ProfileLoading userId={userId} />;

  return (
    <div className={`max-w-3xl mx-auto p-4 space-y-4${gate.fade && !framed ? " animate-arrive" : ""}`}>
      {toast && (
        <div
          className={`px-4 py-3 rounded-xl text-sm font-medium ${
            toast.type === "success"
              ? "bg-success-muted border border-havgroen-200 dark:border-havgroen-700 text-success-muted-foreground"
              : "bg-destructive-muted border border-red-200 dark:border-red-800 text-destructive-muted-foreground"
          }`}
        >
          {toast.message}
        </div>
      )}

      {/* Welcome callout for new users arriving from invite signup */}
      {isOwn && welcomeParam === "1" && !isLoading && (
        <div className="bg-surface rounded-2xl border border-violet-200 dark:border-violet-800 p-5 shadow-sm">
          <h2 className="font-semibold text-foreground mb-1">
            {t.welcome}
          </h2>
          <p className="text-sm text-muted-foreground mb-4">
            {t.welcomeIntro}
          </p>
          <button
            onClick={() => setEditing(true)}
            className={`flex items-center whitespace-nowrap gap-1.5 px-4 py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-xl hover:bg-primary-solid-hover transition-colors`}
          >
            {t.editProfile}
          </button>
        </div>
      )}

      <div className="bg-surface rounded-2xl border border-border overflow-hidden shadow-sm">
        <div className={`relative ${PROFILE_COVER_ASPECT_CLASS} bg-violet-400`}>
          {profile.coverUrl && (
            <img
              src={profile.coverUrl}
              alt=""
              className="w-full h-full object-cover"
            />
          )}
          {/* `isOwn` IS `can.edit` — the server's own verdict (D11), and
              `PATCH /me` needs nothing else: no session handle, no second
              condition, no silent no-op when the session has not landed. */}
          {isOwn && (
            <CoverButton label={t.changeCover} onClick={() => setPickingCover(true)} />
          )}
        </div>

        <div className="px-6 pb-6">
          {/* The picture, and — on your own — Redigér at the right end just under
              the cover, where an event's card has its edit button (the
              picture overlaps the cover by 3.5rem; then the card's 1.5rem). */}
          <div className="relative -mt-14 mb-3 pointer-events-none flex items-start justify-between gap-3">
            <div className="relative inline-block pointer-events-auto">
              <div className="w-28 h-28 rounded-full border-4 border-surface overflow-hidden bg-surface shadow-md">
                <Avatar
                  url={avatarPreviewUrl ?? profile.avatar.large}
                  // Nullable only because the DM/reaction serializers have not
                  // adopted `displayName()` yet; this route always writes
                  // `Bruger {id}` rather than a label-less row (O-21).
                  name={profile.name ?? ""}
                  size="full"
                />
              </div>
              {isOwn && (
                <>
                  {/* eslint-disable-next-line jsx-a11y/label-has-associated-control -- icon-only click target; the input below carries the name (aria-label) */}
                  <label
                    htmlFor="avatar-upload"
                    className="absolute bottom-1 right-1 w-8 h-8 flex items-center justify-center bg-muted hover:bg-gray-200 dark:hover:bg-gray-700 border-2 border-surface rounded-full shadow transition-colors cursor-pointer"
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="text-muted-foreground"
                    >
                      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                      <circle cx="12" cy="13" r="4" />
                    </svg>
                  </label>
                  {/* NAMED ON THE INPUT, not on the <label> above it. The
                      label is what a mouse clicks, but it holds only an SVG —
                      no text — so the name it lends the input is empty, and
                      the input is the thing a screen reader lands on. */}
                  <input
                    id="avatar-upload"
                    aria-label={t.changeAvatar}
                    type="file"
                    accept="image/*"
                    onChange={handleAvatarFileSelect}
                    className="sr-only"
                  />
                </>
              )}
            </div>
            {isOwn && !editing && (
              <div className="mt-20 pointer-events-auto">
                <EditButton label={t.editProfile} onClick={() => setEditing(true)} />
              </div>
            )}
          </div>

          {/* Name — the only human label on the wire now (O-21) */}
          {editing ? (
            <div className="space-y-3 mb-4">
              <div>
                {profile.organisation ? (
                  <>
                {/* An organisation's account: one name, kept as the first name, no last name. */}
                <div className="max-w-sm">
                  <label htmlFor="profil-navn" className="block text-xs font-medium text-muted-foreground mb-1">
                    {to.profileName}
                  </label>
                  <Input
                    id="profil-navn"
                    type="text"
                    readOnly={nameLocked}
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-border rounded-xl bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:border-transparent"
                  />
                </div>
                <p className="mt-1 text-xs text-subtle-foreground">{to.profileNameHint}</p>
                  </>
                ) : (
                  <>
                <div className="flex gap-2 max-w-sm">
                  <div className="flex-1 min-w-0">
                    <label
                      htmlFor="profil-fornavn"
                      className="block text-xs font-medium text-muted-foreground mb-1"
                    >
                      {t.firstNames}
                    </label>
                    <Input
                      id="profil-fornavn"
                      type="text"
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      readOnly={nameLocked}
                      aria-describedby="profil-navn-hint"
                      className="w-full px-3 py-2 text-sm border border-border rounded-xl bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <label
                      htmlFor="profil-efternavn"
                      className="block text-xs font-medium text-muted-foreground mb-1"
                    >
                      {t.lastNames}
                    </label>
                    <Input
                      id="profil-efternavn"
                      type="text"
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                      readOnly={nameLocked}
                      aria-describedby="profil-navn-hint"
                      className="w-full px-3 py-2 text-sm border border-border rounded-xl bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
                    />
                  </div>
                </div>
                <p id="profil-navn-hint" className="mt-1 text-xs text-subtle-foreground">
                  {nameConfirmed ? (
                    <>
                      {tv.nameLockedVerified}{" "}
                      <Link href="/indstillinger/verificering" className="text-primary underline">
                        {tv.nameLockedVerifiedLink}
                      </Link>
                      .
                    </>
                  ) : nameUsedUp ? (
                    tv.nameChangeUsed
                  ) : hasName ? (
                    `${t.realNameHint}. ${tv.nameChangeOnce}`
                  ) : (
                    `${t.realNameHint}.`
                  )}
                </p>
                  </>
                )}
              </div>
              <div>
                <label htmlFor="profil-om-dig" className="block text-xs font-medium text-muted-foreground mb-1">
                  {t.bio}
                </label>
                <textarea
                  id="profil-om-dig"
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder={t.bioPlaceholder}
                  rows={3}
                  className="w-full px-3 py-2 text-sm border border-border rounded-xl bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent resize-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {t.location}
                </label>
                <LocationPicker value={baseLocation} onChange={setBaseLocation} />
              </div>
              <ProfileLinksEditor items={links} onChange={setLinks} showErrors={showLinkErrors} />
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    // A bad address is shown at its row (and announced) rather
                    // than sent for the server to refuse the whole save.
                    if (links.some(linkProblem)) setShowLinkErrors(true);
                    else saveProfile.mutate();
                  }}
                  disabled={saveProfile.isPending}
                  className={`px-4 py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-xl hover:bg-primary-solid-hover transition-colors disabled:opacity-50`}
                >
                  {saveProfile.isPending ? t.saving : t.save}
                </button>
                <button
                  onClick={() => {
                    setEditing(false);
                    setFirstName(profile.firstName ?? "");
                    setLastName(profile.lastName ?? "");
                    setBio(profile.bioText ?? "");
                    setBaseLocation(profile.baseLocation ?? null);
                    setLinks(linkDrafts(profile.links));
                    setShowLinkErrors(false);
                  }}
                  className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-muted rounded-xl hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                >
                  {t.cancel}
                </button>
              </div>
            </div>
          ) : (
            // The person. Redigér is by the picture; on a phone, Indstillinger
            // and Log ud are under the card (on a computer, in the header's menu).
            <div className="flex flex-col">
              <div className="min-w-0">
              <h1 className="text-xl font-bold text-foreground">
                {profile.name}
              </h1>
              <VerificationBadges person={profile} className="mt-1.5" />
              {/* An organisation: what was checked, under the name it chose itself. */}
              {profile.organisation && <OrganisationFactsBlock facts={profile.organisation} className="mt-1.5" />}
              {/* Vouched for by an organisation (drizzle/0217): "Verificeret af". */}
              <VouchedByBadges vouchedBy={profile.vouchedBy} className="mt-1.5" />
              {/* Contracts §6: memberships confirmed by an organisation. */}
              {profile.verificationBadges && profile.verificationBadges.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {profile.verificationBadges.map((badge) => (
                    <VerificationBadge
                      key={badge.provider.slug}
                      badge={badge}
                      className="max-w-none px-2.5 py-1 text-xs"
                    />
                  ))}
                </div>
              )}
              {profile.bioText && (
                <p className="text-sm text-muted-foreground mt-1">
                  {profile.bioText}
                </p>
              )}
              {(() => {
                const loc = lookupLocation(profile.baseLocation);
                if (!loc) return null;
                return (
                  <p className="flex items-center gap-1.5 text-sm text-muted-foreground mt-1.5">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-subtle-foreground shrink-0">
                      <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                      <circle cx="12" cy="10" r="3" />
                    </svg>
                    {locationLabel(loc, locale)}
                  </p>
                );
              })()}
              <ProfileLinkList links={profile.links ?? []} />
              </div>
            </div>
          )}

          {/* Send a direct message (other people's profiles only) — see
              useSendMessageById for where the button goes; `can.message` is
              why it is drawn at all. */}
          {(canSendMessage || contactState) && (
            <div className="flex flex-wrap gap-2 mt-4">
              {canSendMessage && (
                <button
                  onClick={handleSendMessage}
                  disabled={dmBusy}
                  className={`flex min-h-11 items-center gap-1.5 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-muted ${BUTTON_EDGE} rounded-xl hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors disabled:opacity-50`}
                >
                  <MessagesIcon size={14} />
                  {dmIsRequest ? t.replyToRequest : t.sendMessage}
                </button>
              )}
              {/* Kontakter (OSO-2340, D12): the viewer's own relation to this person. */}
              {contactState && (
                <ContactButton
                  userId={profile.id}
                  name={profile.name ?? ""}
                  state={contactState}
                  requestId={profile.contactRequestId ?? null}
                  canAccept={mayContact}
                />
              )}
              {dmError && (
                <p className="w-full text-xs text-destructive">
                  {dmError}
                </p>
              )}
            </div>
          )}
          {/* KONTAKTER ON A COMPUTER (R5): your own profile's way to your
              contacts, where somebody else's has Tilføj som kontakt. On a
              phone it is in the list under the card instead. */}
          {isOwn && !editing && (
            <div className="hidden lg:flex mt-4">
              <Link
                href="/kontakter"
                className="flex items-center gap-2 min-h-11 px-4 rounded-xl border border-border bg-surface text-sm font-semibold text-foreground hover:bg-muted transition-colors"
              >
                <ContactsIcon size={18} />
                {tk.title}
              </Link>
            </div>
          )}
          {refusedBySetting && (
            <div className="flex flex-wrap gap-2 mt-4">
              {/* `aria-disabled`, not `disabled`: a disabled button is out of
                  the tab order, so a keyboard user would never reach it or
                  hear the reason it points at. It does nothing when pressed. */}
              <button
                type="button"
                aria-disabled="true"
                onClick={(e) => e.preventDefault()}
                aria-describedby="profile-dm-refused"
                className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-foreground bg-muted rounded-xl opacity-50 cursor-not-allowed"
              >
                <MessagesIcon size={14} />
                {t.sendMessage}
              </button>
              <p id="profile-dm-refused" className="w-full text-xs text-muted-foreground">
                {ts.onlySharedGroups(profile.name ?? "")}
              </p>
            </div>
          )}

          {/* The MitID ask (own, unverified profile only): the feed card's box (WelcomePosts' MitidAsk), one look for one question. */}
          {/* An organisation's account never uses MitID: two-step is its ask, until it is verified. */}
          {isOwn && !editing && (profile.organisation ? !profile.organisation.verified : !profile.mitIdVerifiedAt && !profile.thetaVerifiedAt) && (
            <div className="mt-5">{profile.organisation ? <TwoStepAsk /> : <MitidAsk />}</div>
          )}
        </div>
      </div>

      {/* OSO-1302: the groups you are both in (the server sends only those),
          on somebody else's profile, and only when there are any. Capped at
          PROFILE_GROUP_LIMIT; the rest is a count. */}
      {!isOwn && profile.groups.length > 0 && (
        <section aria-labelledby="faelles-grupper" className="bg-surface rounded-2xl border border-border p-5 shadow-sm">
          <h2 id="faelles-grupper" className="font-semibold text-foreground text-sm mb-3">
            {t.sharedGroups}{" "}
            <span className="text-xs font-normal text-muted-foreground">({profile.groupCount})</span>
          </h2>
          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 -mx-2">
            {profile.groups.map((g) => {
              const role = g.role === "admin" ? tr.roleAdmin : g.role === "moderator" ? tr.roleModerator : null;
              return (
                <li key={g.id}>
                  <Link
                    href={`/grupper/${g.slug}`}
                    className="flex items-center gap-3 p-2 rounded-xl hover:bg-surface-2 transition-colors"
                  >
                    {g.coverImageUrl ? (
                      <img src={g.coverImageUrl} alt="" loading="lazy" className="w-10 h-10 rounded-lg object-cover shrink-0" />
                    ) : (
                      <GroupInitial id={g.id} name={g.name} className="w-10 h-10 rounded-lg text-sm font-semibold" />
                    )}
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-foreground line-clamp-2 break-words">{g.name}</span>
                      {role && <span className="block text-xs text-subtle-foreground">{role}</span>}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {profile.groupCount > profile.groups.length && (
            <p className="mt-2 text-sm text-subtle-foreground">
              {t.moreGroups(profile.groupCount - profile.groups.length)}
            </p>
          )}
        </section>
      )}

      {/* Under the card on a phone, full width, one above the other; on a
          computer they are in the header's menu. Log ud is red and asks first. */}
      {isOwn && !editing && (
        <div className="lg:hidden flex flex-col gap-2">
          <Link href="/gemte" className={`${PAGE_BUTTON} text-foreground hover:bg-muted`}>
            <BookmarkIcon size={18} />
            {tb.title}
          </Link>
          <Link href="/kontakter" className={`${PAGE_BUTTON} text-foreground hover:bg-muted`}>
            <ContactsIcon size={18} />
            {tk.title}
          </Link>
          {me?.can.invite && (
            <Link href="/inviter" className={`${PAGE_BUTTON} text-foreground hover:bg-muted`}>
              <InviteIcon size={18} />
              {ti.title}
            </Link>
          )}
          <Link href="/indstillinger/konto" className={`${PAGE_BUTTON} text-foreground hover:bg-muted`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            {t.settings}
          </Link>
          {/* The header's menu on a computer; here on a phone (OSO-1014). */}
          {me?.can.administerSite && (
            // Inside the app the drawer's Konto section has it already.
            <Link href="/admin" className={`native:hidden ${PAGE_BUTTON} text-foreground hover:bg-muted`}>
              <AdminIcon size={18} />
              {th.admin}
            </Link>
          )}
          <button type="button" onClick={() => setConfirmSignOut(true)} className={`${PAGE_BUTTON} text-destructive hover:bg-destructive-muted`}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
            {tc.signOut}
          </button>
        </div>
      )}

      <ConfirmDialog
        open={confirmSignOut}
        title={t.signOutConfirm}
        confirmLabel={tc.signOut}
        onConfirm={() => {
          setConfirmSignOut(false);
          logout();
        }}
        onCancel={() => setConfirmSignOut(false)}
      />

      {cropperImage && (
        <ImageCropper
          src={cropperImage}
          aspect={1}
          onCrop={handleCroppedImage}
          onCancel={() => setCropperImage(null)}
        />
      )}
      {isOwn && profile && (
        <CoverFlow
          open={pickingCover}
          onClose={() => setPickingCover(false)}
          aspect={PROFILE_COVER_ASPECT}
          draftKey={`u${profile.id}-profile`}
          cover={profile.coverUrl}
          onCrop={handleCroppedCover}
        />
      )}
    </div>
  );
}

