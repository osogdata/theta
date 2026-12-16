import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import Constants from "expo-constants";
import { Image } from "expo-image";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import * as Updates from "expo-updates";
import { useFocusEffect, useLocalSearchParams, useNavigation, useScrollToTop } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { AccessibilityInfo, ActivityIndicator, Alert, findNodeHandle, Linking, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { PROFILE_COVER_ASPECT } from "../../../next-app/lib/coverAspect";
import { locationLabel, lookupLocation } from "../../../next-app/lib/locations";
import linkMessages from "../../../next-app/lib/i18n/messages/profileLinks";
import strangerMessages from "../../../next-app/lib/i18n/messages/strangerDms";
import webProfile from "../../../next-app/lib/i18n/messages/profile";
import roleMessages from "../../../next-app/lib/i18n/messages/cProfile";
import faqMessages from "../../../next-app/lib/i18n/messages/feedbackFaq";
import {
  MAX_PROFILE_LINKS,
  PROFILE_LINK_LABEL_MAX,
  PROFILE_LINK_URL_MAX,
  emptyLinkDraft,
  linkDrafts,
  linkHref,
  linkProblem,
  linksBody,
  linksDiffer,
  profileLinkBrand,
  profileLinkText,
  type ProfileLink,
  type ProfileLinkDraft,
} from "../../../next-app/lib/profileLinks";
import { openLink } from "../post/blocks";
import { useAuthMaybe, useOffline } from "../auth/AuthProvider";
import { THETA_URL } from "../config";
import { mediaUrl } from "../ui/Avatar";
import { conversationsKey, useApi } from "../dm/hooks";
import { useTheme, type Theme } from "../ui/theme";
import { fieldStyle, TextField } from "../ui/TextField";
import { Button } from "../ui/Button";
import { ApiError, type LocalFile } from "../dm/transport";
import { useShell } from "../shell/Shell";
import { useActionSheet } from "../ui/ActionSheet";
import { HidingHeader, type Scroll } from "../ui/HidingHeader";
import { PAGE_HEADER_H, PageHeader } from "../ui/PageHeader";
import { useLocale, useT } from "../i18n";
import { useLocationPicker } from "./LocationScreen";
import adminMessages from "../i18n/messages/admin";
import authMessages from "../i18n/messages/auth";
import bookmarkMessages from "../i18n/messages/bookmarks";
import common from "../i18n/messages/common";
import m from "../i18n/messages/profile";
import settings from "../i18n/messages/settings";
import { useConfirm } from "../ui/confirm";
import { CoverButton } from "../ui/CoverButton";
import { useFeedbackMenu } from "../ui/FeedbackBulb";
import { FeedbackIcon, Feather, Ionicons, MessagesIcon } from "../ui/icons";
import { CropModal, pickForCrop, type CropSource } from "../ui/CropModal";
import { BRAND_COVER } from "../ui/GradientButton";
import { KeepColours } from "../ui/KeepColours";
import { IconButton } from "../ui/IconButton";
import { SheetRow, SheetRows } from "../ui/SheetRow";
import { Sheet } from "../ui/Sheet";
import { Empty } from "../ui/Empty";
import { FieldName, Text } from "../ui/Text";
import { Arrive, LoadingScreen, useLoadGate } from "../ui/Loading";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import type { UserProfile } from "./api";
import { profileKey, useProfile, useUpdateMe } from "./hooks";
import { GroupTile } from "../groups/GroupTile";
import { useMessagePerson } from "./useMessagePerson";
import { ContactButton } from "../contacts/ContactButton";
import { ContactsSection } from "../contacts/ContactsSection";
import { ShareProfileButton } from "../contacts/ShareProfileButton";
import { useContactsChanged } from "../contacts/hooks";
import { serverMessage } from "../comments/hooks";
import { VerifiedBadge, VouchedByBadges } from "./MitidBadge";
import verifiedNameMessages from "../i18n/messages/verifiedName";
import { MitidAsk } from "../screens/ProfileCards";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { HEADER_END_ICON, HeaderEnd } from "../ui/HeaderButtons";
import { LoadFailed, NOT_FOUND } from "../ui/LoadFailed";
import { useCoverHeight } from "../shell/sides";

type Tm = (typeof m)["da"];
type Tc = (typeof common)["da"];
const AVATAR = 112;

/** The MitID flow's ending (next-app/app/verificer): its reason codes, in the web's words. */
const MITID_ERRORS: Record<string, "mitidCprTaken" | "mitidNoCpr"> = {
  already_verified: "mitidCprTaken",
  no_cpr: "mitidNoCpr",
};

/**
 * A profile — the web's /profil/{id} (next-app/app/profil/[id]/ProfileClient.tsx),
 * native (spec 2026-09-25 §2.3), laid out as: cover, the avatar
 * over its edge, name, MitID badge, bio, place, and the shared groups as rows.
 * Your own (the Profil tab's root, or `can.edit`) adds the picture changes,
 * Redigér profil and the MitID card; someone else's, Send besked and a "…"
 * with Kopiér link and Bloker.
 *
 * Your own also has Kontakter under the card (ContactsSection, spec R7).
 *
 * Arriving by link: `?rediger=1` opens the form, `?welcome=1` shows the
 * welcome, `?mitid=verified|error&reason=` (where the web's MitID flow ends;
 * the app's own runs in src/settings/mitid.ts)
 * says how it went, `?kontakter=1` (`/kontakter`, src/shell/routes.ts
 * `rootHref`) scrolls to Kontakter — each read once, then cleared from the route.
 */
export function ProfileScreen({ id }: { id: number }) {
  const t = useTheme();
  const tm = useT(m);
  const tq = useT(faqMessages);
  const tb = useT(bookmarkMessages);
  const feedbackMenu = useFeedbackMenu();
  const ta = useT(authMessages);
  const tc = useT(common);
  const tad = useT(adminMessages);
  const locale = useLocale();
  const { confirm } = useConfirm();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const contactsChanged = useContactsChanged();
  const navigation = useNavigation();
  const { me, openPath, dockSpace } = useShell();
  const query = useProfile(id);
  const offline = useOffline();
  const profile = query.data;
  const own = profile?.can.edit ?? false;
  const params = useLocalSearchParams<{ rediger?: string; welcome?: string; mitid?: string; reason?: string; kontakter?: string }>();
  const scroll = useRef<ScrollView>(null);
  useScrollToTop(scroll);

  // Editing happens in the card, as on the web's phone — no page of its own.
  const [editing, setEditing] = useState(false);
  const openEdit = () => setEditing(true);

  /**
   * TO KONTAKTER (`?kontakter=1`): once the section has said where it starts
   * with its lists drawn (`onReady`, which may come before or after the param;
   * before them the page is too short to bring its heading to the top),
   * scrolled to it, once, and the screen reader's focus on its heading. Its
   * place in the column, so the page's top padding (12) stays above its heading.
   * While editing the section is gone and its last y stale: the arrival waits
   * for it to be back and say so again.
   */
  const contactsY = useRef<number | null>(null);
  const contactsHeading = useRef<ComponentRef<typeof Text>>(null);
  const toContacts = useRef(false);
  const scrollToContacts = () => {
    if (!toContacts.current || contactsY.current === null || editing) return;
    toContacts.current = false;
    scroll.current?.scrollTo({ y: contactsY.current, animated: true });
    const node = findNodeHandle(contactsHeading.current);
    if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
  };
  useEffect(() => {
    if (params.kontakter !== "1") return;
    toContacts.current = true;
    scrollToContacts();
    navigation.setParams({ kontakter: undefined } as never);
  }, [params.kontakter]);

  /**
   * LEAVING THE PROFILE IS "ANNULLÉR". The Profil tab stays mounted under the
   * others, so an editor left open (the feed card's "Rediger profil" opens it)
   * was still open, with its unsaved words, on the way back. A blur closes it
   * unsaved, as Annullér does, unless the blur is a screen pushed on top of
   * this one: the editor's own place search (`profil/placering`), a contact's
   * profile.
   */
  useFocusEffect(
    useCallback(() => {
      const topKey = () => {
        const s = navigation.getState();
        return s?.routes[s.index ?? s.routes.length - 1]?.key;
      };
      const mine = topKey();
      return () => {
        if (topKey() !== mine) return;
        setEditing(false);
      };
    }, [navigation]),
  );

  const auth = useAuthMaybe();
  const ts = useT(settings);
  const [signingOut, setSigningOut] = useState(false);
  // Someone else's "…": the app's own bottom drawer, as everywhere else — not
  // the system's alert box Android drew (Thea, 2026-10-08).
  const [more, setMore] = useState(false);
  // Support asks "which version?": the build's, and the update it runs, if any.
  const version = [`Theta ${Constants.expoConfig?.version ?? ""}`, Updates.updateId ? ts.update(Updates.updateId.slice(0, 8)) : null]
    .filter(Boolean)
    .join(" · ");

  useLayoutEffect(() => {
    navigation.setOptions({
      // A bar without a name over a profile: its card names the person (Thea,
      // 2026-10-07). Someone else's carries its "‹", "…" and Giv feedback.
      // Your own, once it is here, has no bar at all: the card starts at the
      // top, as a group's, with Giv feedback in a square on it (Thea, 2026-10-13).
      headerShown: !(profile && own),
      title: "",
      // Your own gear only while there is no document to show (offline, or a
      // failed read): then it is the way to Indstillinger and Log ud. Once the
      // profile is here, those are its own buttons, as on the web.
      headerRight: () =>
        id === me?.id || own ? (
          !profile && (
            <HeaderEnd>
              <Pressable onPress={() => openPath("/indstillinger")} hitSlop={8} accessibilityRole="button" accessibilityLabel={tm.settings} style={styles.headerButton}>
                <Feather name="settings" size={21} color={t.text} />
              </Pressable>
            </HeaderEnd>
          )
        ) : (
          profile && (
            <HeaderEnd>
              <Pressable onPress={() => setMore(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel={profile.name ? tad.moreActionsFor(profile.name) : tc.moreActions} style={styles.headerButton}>
                <Ionicons name="ellipsis-horizontal" size={23} color={t.text} />
              </Pressable>
            </HeaderEnd>
          )
        ),
    });
  }, [navigation, profile, own, t, tm, tc, openPath, id, me?.id]);

  // The link's own business, once per arrival, when the profile has said
  // whose it is (`can.edit`).
  useEffect(() => {
    if (!profile) return;
    if (params.mitid === "verified") {
      void qc.invalidateQueries({ queryKey: profileKey(id) });
      toast(tm.mitidVerified);
    } else if (params.mitid === "error") {
      const reason = MITID_ERRORS[params.reason ?? ""];
      toast(reason ? tm[reason] : tm.mitidFailed);
    }
    if (params.rediger === "1" && own) openEdit();
    if (params.mitid || params.rediger) navigation.setParams({ mitid: undefined, reason: undefined, rediger: undefined } as never);
  }, [!!profile, params.mitid, params.rediger]);

  /** "…" on someone else's profile: copy the link, block or unblock. */
  const moreRows = (p: UserProfile) => {
    const name = p.name ?? null;
    const run = (action: () => void) => () => {
      setMore(false);
      action();
    };
    return (
      <SheetRows>
        <SheetRow
          icon="link-outline"
          label={tm.copyLink}
          onPress={run(() => {
            void Clipboard.setStringAsync(`${THETA_URL}/profil/${p.id}`);
            if (!SYSTEM_SAYS_COPIED) toast(tm.copied);
          })}
        />
        {p.can.block && (
          <SheetRow
            destructive
            icon="ban-outline"
            label={tm.block}
            onPress={run(() =>
              confirm(tm.blockTitle(name), p.contactState === "contact" ? `${tm.blockBody(name)} ${tm.blockEndsContact}` : tm.blockBody(name), tm.block, () =>
                void blockWrite(() => api.block(p.id), tm.blockFailed, tm.blocked(name)),
              ),
            )}
          />
        )}
        {p.can.unblock && (
          <SheetRow
            icon="checkmark-circle-outline"
            label={tm.unblock}
            onPress={run(() =>
              confirm(tm.unblockTitle(name), tm.unblockBody(name), tm.unblock, () =>
                void blockWrite(() => api.unblock(p.id), tm.unblockFailed, tm.unblocked),
              ),
            )}
          />
        )}
      </SheetRows>
    );
  };

  // A block hides conversations and changes what this profile may do.
  const blockWrite = async (write: () => Promise<unknown>, failed: string, done: string) => {
    try {
      await write();
      toast(done);
      // A block ends a contact and its requests (D7): Kontakter and the pickers read again too.
      await Promise.all([query.refetch(), qc.invalidateQueries({ queryKey: conversationsKey }), contactsChanged()]);
    } catch {
      toast(failed);
    }
  };

  // Nothing for a second, then the loader; the profile fades in (`ui/Loading`).
  const gate = useLoadGate(!!profile || !!query.error || !validId(id));
  if (!profile || !gate.show) {
    const error = profile ? null : validId(id) ? query.error : NOT_FOUND;
    // Offline with nothing kept: said at once (LoadFailed), not a loader that never ends.
    if (!error && (profile || !offline)) return <LoadingScreen label={tm.loading} />;
    return (
      <LoadFailed
        error={error}
        onRetry={() => query.refetch()}
        failed={{ title: tm.loadFailed, text: tm.loadFailedHint }}
        // A 404 is an answer (D7) and a 429 only gets worse with retries: neither offers one.
        answers={{ 404: { title: tm.notFound, text: tm.notFoundHint }, 429: { title: tm.rateLimited, text: tm.rateLimitedHint, icon: "time-outline" } }}
        background={t.bg}
      />
    );
  }

  const loc = lookupLocation(profile.baseLocation);
  // Your own with no bar: on the way back up a header with your name pops
  // in (Thea, 2026-10-14).
  // Someone else's under the system's bar.
  const page = (hiding?: Scroll) => (
    <ScrollView
      keyboardShouldPersistTaps="handled"
        ref={scroll}
        onScroll={hiding?.onScroll}
        scrollEventThrottle={hiding?.scrollEventThrottle}
        style={{ backgroundColor: t.ground }}
        contentContainerStyle={[styles.page, { paddingBottom: dockSpace + 16 }]}
      >
        <Arrive fade={gate.fade} style={styles.pageColumn}>
        {/* Offline (OSO-1068): said where the dock's cloud leads — what this is, and a way to ask again. */}
        {own && offline && (
          <View style={[styles.card, { borderColor: t.cardBorder, backgroundColor: t.card }]}>
            <Empty
              style={{ paddingVertical: 0, paddingHorizontal: 0 }}
              icon="cloud-offline-outline"
              title={ta.offlineTitle}
              text={ta.offlineText}
              action={{ label: tc.tryAgain, onPress: () => auth?.refreshMe() }}
            />
          </View>
        )}
        {own && params.welcome === "1" && (
          <View style={[styles.card, { borderColor: t.primaryMuted, backgroundColor: t.card }]}>
            <Text accessibilityRole="header" style={{ color: t.text, fontSize: 17, fontWeight: "600" }}>
              {tm.welcome}
            </Text>
            <Text style={{ color: t.muted, fontSize: 15 }}>{tm.welcomeIntro}</Text>
            <Button
              icon="create-outline"
              label={tm.editProfile}
              onPress={() => {
                navigation.setParams({ welcome: undefined } as never);
                openEdit();
              }}
              style={styles.button}
            />
          </View>
        )}
        {/* THE WEB'S PHONE PROFILE: one card for the person — cover, picture
            (your own: Del and Redigér beside it), name and (your own, unverified) the
            MitID card — then, your own, Indstillinger, Om Theta
            and Log ud under it, full width. */}
        <View style={[styles.box, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
        <Header profile={profile} own={own} t={t} onEdit={own && !editing ? openEdit : undefined} />
        <View style={styles.body}>
          {editing ? (
            <InlineEditor profile={profile} t={t} onDone={() => setEditing(false)} />
          ) : (
            <>
              <Text accessibilityRole="header" style={[styles.name, { color: t.text }]}>
                {profile.name}
              </Text>
              <VerifiedBadge mitIdVerifiedAt={profile.mitIdVerifiedAt} thetaVerifiedAt={profile.thetaVerifiedAt} verifiedName={profile.verifiedName} />
              <VouchedByBadges vouchedBy={profile.vouchedBy} />
              {profile.bioText ? <Text style={{ color: t.muted, fontSize: 15, lineHeight: 21 }}>{profile.bioText}</Text> : null}
              {loc && (
                <View style={styles.place}>
                  <Ionicons name="location-outline" size={15} color={t.subtle} />
                  <Text style={{ color: t.muted, fontSize: 15 }}>{locationLabel(loc, locale)}</Text>
                </View>
              )}
              <LinkList links={profile.links ?? []} t={t} openPath={openPath} />
              {/* Your own: Redigér is by the picture; Indstillinger, Log ud and the rest under the card. */}
              {own ? null : profile.can.message ? (
                <MessageButton t={t} userId={profile.id} name={profile.name ?? ""} />
              ) : (
                <RefusedMessageButton t={t} userId={profile.id} name={profile.name ?? ""} />
              )}
              {/* Kontakter (D12): someone else's, a person's (a bot is nobody's contact). */}
              {!own && !profile.isBot && <ContactButton profile={profile} style={styles.button} />}
            </>
          )}
        </View>
  
        {/* The MitID ask, own and unverified: the feed card's box (ProfileCards' MitidAsk), one look for one question. */}
        {/* Not while editing, as on the web: the box would leave the editor open under Verificering. */}
        {own && !editing && !profile.mitIdVerifiedAt && !profile.thetaVerifiedAt && (
          <View style={styles.mitidAsk}>
            <MitidAsk t={t} />
          </View>
        )}
  
        </View>

        {!own && <SharedGroups profile={profile} t={t} openPath={openPath} />}

        {/* Kontakter (spec R7): only yours to see, so on your own profile only, under the card. */}
        {/* Not while editing, as the MitID box. */}
        {own && !editing && (
          <ContactsSection
            headingRef={contactsHeading}
            onReady={(y) => {
              contactsY.current = y;
              scrollToContacts();
            }}
          />
        )}

        {/* Under the card, full width, one above the other — as the web's phone profile. */}
        {own && (
          <View style={styles.pageButtons}>
            <Button variant="secondary" icon="settings-outline" label={tm.settings} onPress={() => openPath("/indstillinger")} style={styles.button} />
            {/* The posts you saved from a card's ⋮: private, so on your own profile only. */}
            <Button variant="secondary" icon="bookmark-outline" label={tb.title} onPress={() => openPath("/gemte")} style={styles.button} />
            {/* The site administration (the web header's shield), here rather than in the dock (OSO-961). */}
            {/* A site moderator has the report queues and no dashboard. */}
            {(me?.can.administerSite || me?.can.handleReports) && <Button variant="secondary" icon="shield-outline" label={tm.admin} onPress={() => openPath(me.can.administerSite ? "/admin" : "/admin/reports")} style={styles.button} />}
            {/* Besides the feed's bulb, the one other way in (OSO-1085): the bulb's own drawer. */}
            <Button variant="secondary" icon={<FeedbackIcon size={17} color={t.text} />} label={tq.menu} onPress={feedbackMenu} style={styles.button} />
            <Button variant="secondary" icon="information-circle-outline" label={tm.aboutTheta} onPress={() => openPath("/om")} style={styles.button} />
            {/* Last; it asks in a drawer, as Forlad gruppen does. */}
            {auth && <Button variant="secondary" icon="log-out-outline" label={ts.signOut} onPress={() => setSigningOut(true)} style={styles.button} />}
          </View>
        )}
  
        <Sheet open={signingOut} onClose={() => setSigningOut(false)}>
          <SheetRows>
            <SheetRow
              destructive
              icon="log-out-outline"
              label={ts.signOut}
              onPress={() => {
                setSigningOut(false);
                void auth?.logout();
              }}
            />
          </SheetRows>
        </Sheet>
  
        {!own && (
          <Sheet open={more} onClose={() => setMore(false)}>
            {moreRows(profile)}
          </Sheet>
        )}

        {own && <Text style={[styles.version, { color: t.subtle }]}>{version}</Text>}
        </Arrive>
      </ScrollView>
  );
  return (
    own ? (
      <HidingHeader popIn scrollRef={scroll} height={PAGE_HEADER_H} header={<PageHeader title={profile.name ?? undefined} />}>
        {page}
      </HidingHeader>
    ) : (
      <View style={{ flex: 1, backgroundColor: t.ground }}>{page()}</View>
    )
  );
}

/**
 * Cover and avatar, and — on your own — the ways to change them: "Skift
 * cover" → the library → the 16:5 crop screen; the avatar → library or camera
 * through the picker's own square editor (1:1 is what it does). Each uploads
 * and saves at once, as the web does; the new picture shows while it goes.
 */
function Header({ profile, own, t, onEdit }: { profile: UserProfile; own: boolean; t: Theme; /** Your own, not while editing: the edit button by the picture. */ onEdit?: () => void }) {
  const coverHeight = useCoverHeight(PROFILE_COVER_ASPECT, CARD_INSET + StyleSheet.hairlineWidth);
  const sheet = useActionSheet();
  const api = useApi();
  const toast = useToast();
  const tm = useT(m);
  const tc = useT(common);
  const updateMe = useUpdateMe(profile.id);
  const [crop, setCrop] = useState<CropSource | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<"cover" | "avatar" | null>(null);

  const save = async (kind: "cover" | "avatar", file: LocalFile) => {
    setBusy(kind);
    (kind === "cover" ? setCoverPreview : setAvatarPreview)(file.uri);
    try {
      const up = await api.uploadFile(file, { type: kind === "cover" ? "profile_cover" : "avatar" });
      await updateMe(kind === "cover" ? { coverUploadId: up.id } : { avatarUploadId: up.id });
      toast(kind === "cover" ? tm.coverUpdated : tm.avatarUpdated);
    } catch {
      toast(kind === "cover" ? tm.coverFailed : tm.avatarFailed);
      (kind === "cover" ? setCoverPreview : setAvatarPreview)(null);
    } finally {
      setBusy(null);
    }
  };

  // A photo the phone could not hand over or re-encode: said, not swallowed.
  const unreadable = () => toast(tm.imageUnreadable);
  const changeAvatar = () => {
    const pick = (camera: boolean) => () => void pickAvatar(camera, tm, tc).then((f) => f && save("avatar", f), unreadable);
    sheet(undefined, [
      { text: tm.chooseFromLibrary, icon: "images-outline", onPress: pick(false) },
      { text: tm.takePhoto, icon: "camera-outline", onPress: pick(true) },
    ]);
  };

  const cover = coverPreview ?? mediaUrl(profile.coverUrl);
  // The server's picture, a letter avatar included (OSO-949).
  const avatar = avatarPreview ?? mediaUrl(profile.avatar.large);
  return (
    <View>
      <View style={[styles.cover, { aspectRatio: undefined, height: coverHeight }]}>
        {/* The cover and "Skift cover" on it keep their colours together under Smart Invert. */}
        <KeepColours>
          {cover ? (
            <Image source={{ uri: cover }} style={StyleSheet.absoluteFill} contentFit="cover" />
          ) : (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: BRAND_COVER }]} />
          )}
          {own && (
            <CoverButton label={tm.changeCover} onPress={() => void pickForCrop().then(setCrop, unreadable)} busy={busy === "cover"} />
          )}
        </KeepColours>
      </View>
      {/* The picture, and Redigér at the right end just under the cover —
          where an event's edit button sits (the web's profile does the same) —
          with Del din profil beside it (spec R8). */}
      <View>
      {onEdit && (
        <View style={styles.editCorner}>
          <ShareProfileButton userId={profile.id} name={profile.name} style={styles.cornerButton} />
          <IconButton label={tm.editProfile} onPress={onEdit} style={styles.cornerButton}>
            <Feather name="edit" size={18} color={t.text} />
          </IconButton>
        </View>
      )}
      <Pressable
        onPress={own ? changeAvatar : undefined}
        disabled={!own || busy === "avatar"}
        accessibilityRole={own ? "button" : "image"}
        accessibilityLabel={own ? tm.changeAvatar : tm.avatarOf(profile.name ?? "")}
        style={[styles.avatarWrap, { borderColor: t.bg, backgroundColor: t.surface2 }]}
      >
        {avatar && <Image source={{ uri: avatar }} style={styles.avatar} contentFit="cover" accessibilityIgnoresInvertColors />}
        {own && (
          // Høj kontrast: an edge in the text's colour, as every tappable thing has there; otherwise the page's own colour rings it off the picture.
          <View style={[styles.camera, { backgroundColor: t.surface, borderColor: t.contrast ? t.text : t.bg }]}>
            {busy === "avatar" ? <ActivityIndicator size="small" color={t.muted} /> : <Ionicons name="camera-outline" size={16} color={t.muted} />}
          </View>
        )}
      </Pressable>
      </View>
      <CropModal
        source={crop}
        aspect={PROFILE_COVER_ASPECT}
        onCancel={() => setCrop(null)}
        onCrop={(file) => {
          setCrop(null);
          void save("cover", file);
        }}
      />
    </View>
  );
}

/**
 * A square avatar through the picker's own editor, at most 1024 px (the web's
 * avatar ceiling: the largest rendition is 512). Null when cancelled or the
 * camera is refused (which says where to allow it); throws when unreadable.
 */
async function pickAvatar(camera: boolean, tm: Tm, tc: Tc): Promise<LocalFile | null> {
  if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
    Alert.alert(tm.noCamera, tm.noCameraBody, [
      { text: tc.cancel, style: "cancel" },
      { text: tm.openSettings, onPress: () => void Linking.openSettings() },
    ]);
    return null;
  }
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], allowsEditing: true, aspect: [1, 1], quality: 1 };
  const res = camera ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  const a = res.canceled ? null : res.assets[0];
  if (!a) return null;
  const ctx = ImageManipulator.manipulate(a.uri);
  if (a.width > 1024) ctx.resize({ width: 1024, height: null });
  const saved = await (await ctx.renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
  return { uri: saved.uri, name: `avatar-${Date.now()}.jpg`, type: "image/jpeg" };
}

/**
 * Fælles grupper (OSO-1302): the groups you and the person are both in (the
 * server sends only those), the web's card, in the web's words. Nothing when
 * there are none. Capped at the server's limit; the rest is a count.
 */
function SharedGroups({ profile, t, openPath }: { profile: UserProfile; t: Theme; openPath: (path: string) => void }) {
  const tw = useT(webProfile);
  const tr = useT(roleMessages);
  if (profile.groups.length === 0) return null;
  const roleOf = (role: string) => (role === "admin" ? tr.roleAdmin : role === "moderator" ? tr.roleModerator : null);
  return (
    <View style={[styles.box, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
      <Text accessibilityRole="header" style={[styles.boxTitle, { color: t.text }]}>
        {tw.sharedGroups} <Text style={{ color: t.subtle, fontWeight: "400" }}>({profile.groupCount})</Text>
      </Text>
      {profile.groups.map((g) => {
        const role = roleOf(g.role);
        return (
          <Pressable
            key={g.id}
            onPress={() => openPath(`/grupper/${encodeURIComponent(g.slug)}`)}
            accessibilityRole="link"
            accessibilityLabel={role ? `${g.name}, ${role}` : g.name}
            style={({ pressed }) => [styles.groupRow, pressed && { backgroundColor: t.surface2 }]}
          >
            <GroupTile id={g.id} name={g.name} cover={g.coverImageUrl} size={40} />
            <View style={{ flex: 1 }}>
              <Text numberOfLines={2} style={{ color: t.text, fontSize: 16, fontWeight: "500" }}>
                {g.name}
              </Text>
              {role && <Text style={{ color: t.subtle, fontSize: 13 }}>{role}</Text>}
            </View>
            <Ionicons name="chevron-forward" size={18} color={t.subtle} />
          </Pressable>
        );
      })}
      {profile.groupCount > profile.groups.length && (
        <Text style={[styles.groupMore, { color: t.subtle }]}>{tw.moreGroups(profile.groupCount - profile.groups.length)}</Text>
      )}
    </View>
  );
}

/** Send besked / Svar på anmodning: into the conversation there is, or a new one (`useMessagePerson`). */
function MessageButton({ t, userId, name }: { t: Theme; userId: number; name: string }) {
  const tm = useT(m);
  const { go, busy, isRequest } = useMessagePerson(userId, name);
  return <Button icon={<MessagesIcon size={17} color={t.onPrimarySolid} />} label={isRequest ? tm.replyToRequest : tm.sendMessage} onPress={go} busy={busy} style={styles.button} />;
}

/**
 * OSO-1341: somebody who takes messages from shared groups only gets "Send
 * besked" DISABLED, with the reason in words under it (the web's ProfileClient).
 * `can.message` is a boolean, so the reason is asked of the messaging route;
 * any other refusal draws nothing, as before.
 */
function RefusedMessageButton({ t, userId, name }: { t: Theme; userId: number; name: string }) {
  const api = useApi();
  const tm = useT(m);
  const ts = useT(strangerMessages);
  const messaging = useQuery({ queryKey: ["dm", "messaging", userId], queryFn: async () => (await api.messaging(userId)).data });
  if (messaging.data?.reason !== "recipient_setting") return null;
  const reason = ts.onlySharedGroups(name);
  return (
    <View style={{ gap: 6 }}>
      {/* The reason is the Text under it, read once; not also the button's hint. */}
      <Button icon={<MessagesIcon size={17} color={t.onPrimarySolid} />} label={tm.sendMessage} onPress={() => {}} disabled style={styles.button} />
      <Text style={{ color: t.muted, fontSize: 14 }}>{reason}</Text>
    </View>
  );
}

/**
 * EDIT PROFILE IN THE CARD — the web's phone profile (ProfileClient's edit
 * mode): the name's two halves, the bio and the place where the name and
 * bio were, then Gem and Annullér. Seeded once, so a background refetch never
 * overwrites what is being typed. The place opens its picker.
 */
function InlineEditor({ profile, t, onDone }: { profile: UserProfile; t: Theme; onDone: () => void }) {
  const tm = useT(m);
  const tc = useT(common);
  const tl = useT(linkMessages);
  const tn = useT(verifiedNameMessages);
  const locale = useLocale();
  const toast = useToast();
  const auth = useAuthMaybe();
  const updateMe = useUpdateMe(profile.id);
  const pickLocation = useLocationPicker();
  // A name already set changes once per account (`Me.nameChangesLeft`): with none left the halves are read-only.
  // Naming an unnamed account is free.
  const me = auth?.state.status === "signedIn" ? auth.state.me : null;
  const hasName = !!(profile.firstName || profile.lastName);
  const changeUsed = hasName && me?.nameChangesLeft === 0;
  // "Navn bekræftet" is on: the name is the legal name's words, changed only on Indstillinger › Verificering.
  const nameConfirmed = !!(me?.verifiedName ?? profile.verifiedName);
  const nameReadOnly = nameConfirmed || changeUsed;
  const nameLine = nameConfirmed ? tn.lockedHint : changeUsed ? tm.nameChangeUsed : hasName ? tm.nameChangeOnce : null;
  /** The server's refusal of the name (422: the free change is used), under the fields till the next save. */
  const [nameRefused, setNameRefused] = useState<string | null>(null);
  const [first, setFirst] = useState(profile.firstName ?? "");
  const [last, setLast] = useState(profile.lastName ?? "");
  const [bio, setBio] = useState(profile.bioText ?? "");
  const [place, setPlace] = useState(profile.baseLocation);
  const [links, setLinks] = useState(() => linkDrafts(profile.links));
  const [showLinkErrors, setShowLinkErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const loc = lookupLocation(place);
  const save = async () => {
    // A bad address is shown at its row rather than sent for the server to
    // refuse the whole save; VoiceOver has no live regions, so it is said too.
    const problem = links.map(linkProblem).find((p) => p !== null);
    if (problem) {
      setShowLinkErrors(true);
      AccessibilityInfo.announceForAccessibility(tl[problem]);
      return;
    }
    const linkList = linksBody(links);
    setSaving(true);
    setNameRefused(null);
    try {
      // §1.7: `null` clears; an emptied half really removes it. A locked name is not sent at all.
      // Nor a confirmed one: the server refuses free-text names while it is on.
      const name = nameReadOnly ? {} : { firstName: first.trim() || null, lastName: last.trim() || null };
      await updateMe({ ...name, bioText: bio, baseLocation: place, ...(linksDiffer(profile.links ?? [], linkList) ? { links: linkList } : {}) });
      toast(tm.saved);
      onDone();
    } catch (e) {
      if (e instanceof ApiError && (e.status === 422 || e.status === 409)) {
        // The free change is used (or an older server's wait): the server's words; /me read again locks the fields.
        const message = serverMessage(e, tm.saveFailed);
        setNameRefused(message);
        AccessibilityInfo.announceForAccessibility(message);
        auth?.refreshMe();
      } else toast(tm.saveFailed);
    } finally {
      setSaving(false);
    }
  };
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1, gap: 4 }}>
          <FieldName style={[styles.label, { color: t.muted }]}>{tm.firstNames}</FieldName>
          <TextField value={first} onChangeText={setFirst} editable={!nameReadOnly} autoComplete="given-name" textContentType="givenName" accessibilityLabel={tm.firstNames} accessibilityHint={nameReadOnly ? nameLine ?? undefined : undefined} style={nameReadOnly ? { backgroundColor: t.surface2 } : undefined} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <FieldName style={[styles.label, { color: t.muted }]}>{tm.lastNames}</FieldName>
          <TextField value={last} onChangeText={setLast} editable={!nameReadOnly} autoComplete="family-name" textContentType="familyName" accessibilityLabel={tm.lastNames} accessibilityHint={nameReadOnly ? nameLine ?? undefined : undefined} style={nameReadOnly ? { backgroundColor: t.surface2 } : undefined} />
        </View>
      </View>
      <Text style={{ color: t.subtle, fontSize: 12 }}>{tm.realNameHint}</Text>
      {nameLine ? <Text style={{ color: t.subtle, fontSize: 12 }}>{nameLine}</Text> : null}
      {nameRefused && (
        <Text accessibilityLiveRegion="polite" style={{ color: t.danger, fontSize: 14 }}>
          {nameRefused}
        </Text>
      )}
      <View style={{ gap: 4 }}>
        <FieldName style={[styles.label, { color: t.muted }]}>{tm.bio}</FieldName>
        <TextField value={bio} onChangeText={setBio} multiline placeholder={tm.bioPlaceholder} accessibilityLabel={tm.bio} style={styles.bio} />
      </View>
      <View style={{ gap: 4 }}>
        <FieldName style={[styles.label, { color: t.muted }]}>{tm.location}</FieldName>
        <Pressable
          onPress={() => pickLocation(place, setPlace)}
          accessibilityRole="button"
          accessibilityLabel={`${tm.location}, ${loc ? locationLabel(loc, locale) : tm.noLocation}`}
          style={[fieldStyle(t), styles.placeField]}
        >
          <Ionicons name="location-outline" size={16} color={t.subtle} />
          <Text style={{ color: loc ? t.text : t.subtle, fontSize: 15, flex: 1 }}>{loc ? locationLabel(loc, locale) : tm.noLocation}</Text>
        </Pressable>
      </View>
      <LinksEditor items={links} onChange={setLinks} showErrors={showLinkErrors} t={t} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button icon="checkmark" label={tc.save} busy={saving} onPress={() => void save()} style={styles.button} />
        <Button variant="secondary" icon="close" label={tc.cancel} onPress={onDone} style={styles.button} />
      </View>
    </View>
  );
}

/**
 * A profile's links (OSO-1290), under the place: the web's list, each row a
 * 44pt target opening in the in-app browser (or in the app, for a Theta
 * address). A site the app has a mark for shows it (`profileLinkBrand`); the
 * web, which has no marks, draws the plain link icon for all of them.
 */
function LinkList({ links, t, openPath }: { links: ProfileLink[]; t: Theme; openPath: (path: string) => void }) {
  const tl = useT(linkMessages);
  // Read with the save's own http(s) rule; a stored address that fails it is left out, as on the web.
  const shown = links.flatMap((l) => {
    const href = linkHref(l);
    return href ? [{ href, text: l.label ?? profileLinkText(href) }] : [];
  });
  if (shown.length === 0) return null;
  return (
    <View accessibilityRole="list" accessibilityLabel={tl.heading}>
      {shown.map(({ href, text }, i) => {
        const brand = profileLinkBrand(href);
        return (
          <Pressable
            key={i}
            onPress={() => openLink(href, openPath)}
            accessibilityRole="link"
            accessibilityLabel={text}
            style={({ pressed }) => [styles.linkRow, pressed && { opacity: 0.6 }]}
          >
            <Ionicons name={brand ? `logo-${brand}` : "link-outline"} size={16} color={t.subtle} />
            <Text numberOfLines={1} style={{ color: t.link, fontSize: 15, flexShrink: 1 }}>
              {text}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * The links in the profile's edit card: a title and an address per row, add
 * and remove, saved with the rest — the web's `ProfileLinksEditor`. "Tilføj
 * link" goes once there are ten.
 */
function LinksEditor({
  items,
  onChange,
  showErrors,
  t,
}: {
  items: ProfileLinkDraft[];
  onChange: (items: ProfileLinkDraft[]) => void;
  showErrors: boolean;
  t: Theme;
}) {
  const tl = useT(linkMessages);
  const update = (key: string, patch: Partial<ProfileLinkDraft>) => onChange(items.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  return (
    <View style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={[styles.label, { color: t.muted, marginBottom: -8 }]}>
        {tl.heading}
      </Text>
      <Text style={{ color: t.subtle, fontSize: 12 }}>{tl.intro(MAX_PROFILE_LINKS)}</Text>
      {items.map((d, i) => {
        const problem = showErrors ? linkProblem(d) : null;
        return (
          <View key={d.key} style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ flex: 1, gap: 6 }}>
                {/* Visible names (WCAG 2.4.6): a placeholder goes once typing starts. */}
                <FieldName style={[styles.label, { color: t.muted }]}>{tl.labelColumn}</FieldName>
                <TextField
                  value={d.label}
                  onChangeText={(label) => update(d.key, { label })}
                  maxLength={PROFILE_LINK_LABEL_MAX}
                  placeholder={tl.labelPlaceholder}
                  accessibilityLabel={tl.labelOf(i + 1)}
                />
                <FieldName style={[styles.label, { color: t.muted }]}>{tl.urlColumn}</FieldName>
                <TextField
                  value={d.url}
                  onChangeText={(url) => update(d.key, { url })}
                  maxLength={PROFILE_LINK_URL_MAX}
                  placeholder={tl.urlPlaceholder}
                  accessibilityLabel={tl.urlOf(i + 1)}
                  accessibilityHint={problem ? tl[problem] : undefined}
                  keyboardType="url"
                  autoCapitalize="none"
                  autoCorrect={false}
                  textContentType="URL"
                  invalid={!!problem}
                />
              </View>
              <IconButton label={tl.remove(i + 1)} onPress={() => onChange(items.filter((x) => x.key !== d.key))}>
                <Ionicons name="close" size={18} color={t.text} />
              </IconButton>
            </View>
            {problem && (
              <Text accessibilityLiveRegion="polite" style={{ color: t.danger, fontSize: 13 }}>
                {tl[problem]}
              </Text>
            )}
          </View>
        );
      })}
      {items.length < MAX_PROFILE_LINKS && (
        <Pressable
          onPress={() => onChange([...items, emptyLinkDraft()])}
          accessibilityRole="button"
          style={({ pressed }) => [styles.addLink, { borderColor: t.fieldBorder, backgroundColor: pressed ? t.surface : t.card }]}
        >
          <Text style={{ color: t.text, fontSize: 15, fontWeight: "600" }}>{tl.add}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** A user id that can exist: the Profil root before `me`, or `/profil/abc`, cannot. */
const validId = (id: number) => Number.isInteger(id) && id > 0;
const styles = StyleSheet.create({
  headerButton: HEADER_END_ICON,
  headerButtons: { flexDirection: "row", alignItems: "center", gap: 4 },
  // The web's cropper ratio for a profile (lib/coverAspect): 16:5.
  cover: { width: "100%", aspectRatio: PROFILE_COVER_ASPECT, overflow: "hidden" },
  // Under the cover, beside the picture; the 48s end above the name (the picture's lower half, 60, and the body's 10).
  editCorner: { position: "absolute", right: GUTTER, top: 8, flexDirection: "row", gap: 8 },
  cornerButton: { width: 48, height: 48 },
  avatarWrap: { width: AVATAR + 8, height: AVATAR + 8, borderRadius: (AVATAR + 8) / 2, borderWidth: 4, marginTop: -(AVATAR + 8) / 2, marginLeft: GUTTER },
  page: { paddingVertical: 12, paddingHorizontal: CARD_INSET },
  pageColumn: { gap: 12 },
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, overflow: "hidden" },
  boxTitle: { fontSize: 17, fontWeight: "600", paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4 },
  // The buttons' own `marginTop: 8` spaces them; the page's gap spaces them from the card.
  pageButtons: { marginTop: -8 },
  version: { fontSize: 12, textAlign: "center" },
  label: { fontSize: 12, fontWeight: "500" },
  bio: { minHeight: 84 },
  placeField: { flexDirection: "row", alignItems: "center", gap: 6 },
  avatar: { width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2 },
  camera: { position: "absolute", right: 0, bottom: 0, width: 34, height: 34, borderRadius: 17, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  body: { paddingHorizontal: GUTTER, paddingTop: 10, paddingBottom: 16, gap: 8 },
  mitidAsk: { marginHorizontal: GUTTER, marginBottom: 16 },
  // The body face, semibold: the web's profile name (18px, font-semibold).
  name: { fontSize: 18, fontWeight: "600" },
  place: { flexDirection: "row", alignItems: "center", gap: 6 },
  linkRow: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 },
  addLink: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center", paddingHorizontal: 14, borderRadius: 10, borderWidth: 1 },
  button: { marginTop: 8 },
  card: { borderWidth: 1, borderRadius: 14, paddingVertical: 16, paddingHorizontal: GUTTER, gap: 10 },
  groupRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10, minHeight: 60 },
  groupMore: { fontSize: 15, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 14 },
});
