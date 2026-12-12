import { useIsFocused, useLocalSearchParams } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, Alert, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, useReducedMotion } from "react-native-reanimated";

import { memberCountLabel } from "../../../next-app/lib/counts";
import { softHyphenate } from "../../../next-app/lib/softHyphenate";
import { serverMessage } from "../comments/hooks";
import { Avatar, mediaUrl } from "../ui/Avatar";
import { THETA_URL } from "../config";
import { useApi } from "../dm/hooks";
import { Sheet } from "../ui/Sheet";
import { useTheme, type Theme } from "../ui/theme";
import { CoverButton } from "../ui/CoverButton";
import { Feather, Ionicons, SearchIcon } from "../ui/icons";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import type { Group } from "../post/types";
import { useShell } from "../shell/Shell";
import { AdminPill } from "../groups/AdminPill";
import { GroupCoverFallback } from "../groups/GroupTile";
import { Chip } from "../ui/Chip";
import { IconButton } from "../ui/IconButton";
import { CoverBack } from "../ui/HeaderBack";
import { KeepColours } from "../ui/KeepColours";
import { SheetDivider, SheetRow, SheetRows, SheetTitle } from "../ui/SheetRow";
import { Text } from "../ui/Text";
import { useLook } from "../settings/appearance";
import { GroupBellIcon, GroupNotificationsSheet } from "./GroupNotifications";
import { InviteSheet } from "./invite";
import { useNotificationPrefs, useSettingsPush } from "../settings/hooks";
import { useFacepile, useMembershipRefresh } from "./hooks";
import { groupPath, listNames, nearestAncestor, spokenPath } from "./subgroups";
import { aroundPath } from "../../../next-app/lib/groupAncestry";
import { refreshGroups } from "../admin/hooks";
import { useGroupCover } from "../admin/settings/useGroupCover";
import coverMessages from "../i18n/messages/adminSettings";
import subgroupMessages from "../i18n/messages/subgroups";
import { useLocale, useT } from "../i18n";
import m from "../i18n/messages/group";
import searchMessages from "../i18n/messages/search";
import groupsMessages from "../i18n/messages/groups";
import webAdmin from "../../../next-app/lib/i18n/messages/groupsAdmin2";
import webGroupHeader from "../../../next-app/lib/i18n/messages/cGroupHeader";
import common from "../i18n/messages/common";
import postMessages from "../i18n/messages/post";
import { share } from "./share";
import { useOpenReport } from "../report/openReport";
import groupReportMessages from "../i18n/messages/groupReport";
import groupFollowMessages from "../i18n/messages/groupFollow";
import { FEED_KEY } from "../cachePolicy";
import { isFollowable } from "../../../next-app/lib/groupFollow";
import { CARD_INSET, GUTTER } from "../ui/layout";
import { heldJoin, openVerificationSheet, takeHeldFor } from "../verification/gate";
import { useHeldJoins } from "../verification/VerificationSheet";
import verificationMessages from "../i18n/messages/verification";
import { useCoverHeight } from "../shell/sides";

/** Groups whose faces have faded in once this session (see the facepile). */
const facesShown = new Set<string>();
/** As many faces as the card asks for (api `activeMembers`' limit). */
const FACES = 8;

export { share };

/** How far the header's chrome grows with the phone's text size: twice, as WCAG 1.4.4 asks (OSO-1339); its rows wrap. */
const CAP = 2;

/** A face is 36 wide (32 and its 2pt ring); each next one overlaps the last by 8. */
const FACE = 36;
const FACE_STEP = 28;
/** "+N" after the faces. */
const PLUS_SIZE = 13;
const PLUS_GAP = 8;
/** A member's buttons right of the faces: IconButton's 44, 8 apart, and the row's 8 before them. */
const BUTTON = 44;
const BUTTON_GAP = 8;
/** Medlem's width before it is measured: its picture, its word and its padding (OSO-1818). */
const MEMBER_BUTTON = 104;

/**
 * HOW MANY FACES FIT IN `room` (OSO-1354): all `faces` when they cover every
 * member and fit; otherwise as many as leave room for "+N" after them. A
 * number's character is about 0.62 of the size it is set in; it is counted as
 * 0.7 and 4pt more, so "+N" never reaches the buttons. `scale` is the label's
 * size factor (the phone's and Udseende's, capped as the label is).
 */
export function facesThatFit(room: number, faces: number, members: number, scale: number): number {
  const fit = (width: number) => (width < FACE ? 0 : 1 + Math.floor((width - FACE) / FACE_STEP));
  if (faces >= members && fit(room) >= faces) return faces;
  const plus = PLUS_GAP + 4 + Math.ceil(`+${members}`.length * PLUS_SIZE * 0.7 * scale);
  return Math.min(faces, fit(room - plus));
}

/**
 * THE GROUP HEADER (spec 2026-09-24 §1 Group page; the web's GroupHeader.tsx).
 * Everything it offers is read off `group.can` (D11), never off a role — the
 * role is only the label on the membership button, as on the web.
 *
 * `routeRef` is the slug (or id) the screen was opened with, which keys the
 * group's document; everything else is keyed by the canonical `group.slug`. A
 * change invalidates both, so a link spelled differently refreshes too.
 */
export function GroupHeader({
  group,
  routeRef,
  onOpenMembers,
  back = false,
}: {
  group: Group;
  routeRef: string;
  /** Absent while Medlemmer is hidden: the faces are then just faces. */
  onOpenMembers?: () => void;
  /** The group's own page, which has no top bar: the round "‹" over the cover (OSO-1552). */
  back?: boolean;
}) {
  const t = useTheme();
  const locale = useLocale();
  const tm = useT(m);
  const tw = useT(webAdmin);
  const twh = useT(webGroupHeader);
  const tc = useT(common);
  const tg = useT(groupsMessages);
  const tp = useT(postMessages);
  const ts = useT(searchMessages);
  const tcv = useT(coverMessages);
  const tr = useT(groupReportMessages);
  const tf = useT(groupFollowMessages);
  const openReport = useOpenReport();
  const tsg = useT(subgroupMessages);
  const toast = useToast();
  const api = useApi();
  const qc = useQueryClient();
  const { me, openPath } = useShell();
  const slug = group.slug;
  const status = group.viewerMembership?.status;
  const invited = status === "invited";
  // OSO-1508: an admin of a group above administers this one without being in
  // it, and joins it straight in, like an invited person.
  const inherited = !!group.viewerMembership?.isInherited;
  const direct = invited || inherited;
  const isMember = status === "active" && !inherited;
  const isPending = status === "pending";
  // The web's GroupHeader: `?invitation=` from an open link's "Besøg gruppen først".
  const { invitation } = useLocalSearchParams<{ invitation?: string }>();
  // Only an invitation to THIS group, as on the web.
  const invitationLink = useQuery({
    queryKey: ["invite-link-token", invitation ?? ""],
    queryFn: async () => (await api.publicInviteLink(invitation!)).data,
    enabled: !!invitation && !group.viewerMembership,
    retry: false,
    staleTime: 60_000,
  });
  const fromInvitation = !!invitation && invitationLink.data?.groupId === group.id && !group.viewerMembership && group.can.join;
  const isPrivate = group.privacyLevel !== "public_group";
  const facepileQuery = useFacepile(slug, group.can.readContent);
  const facepile = facepileQuery.data ?? [];
  // While the faces load their room is kept, empty (nothing is drawn in the
  // first second, `ui/Loading`), and they fade in.
  const facesLoading = group.can.readContent && facepileQuery.isPending && group.memberCount > 0;
  // The faces share their row with a member's buttons (OSO-1354): as many as
  // the room left of the buttons holds, the rest in "+N". Until the row is
  // measured, the room is the screen's width less the card's insets and the buttons,
  // so the first frame already has its faces.
  const screen = useWindowDimensions();
  const [measuredRoom, setFacesRoom] = useState<number | null>(null);
  // Medlem, with its word (OSO-1818), and three pictures: the bell, Del and Søg.
  const buttonsWidth = isMember ? MEMBER_BUTTON + 3 * BUTTON + 4 * BUTTON_GAP : 0;
  const facesRoom =
    measuredRoom ??
    screen.width - 2 * (CARD_INSET + GUTTER + StyleSheet.hairlineWidth) - buttonsWidth;
  const look = useLook();
  const shownFaces = facesThatFit(facesRoom, facesLoading ? Math.min(group.memberCount, FACES) : facepile.length, group.memberCount, Math.min(CAP, screen.fontScale * look.scale));
  const reduced = useReducedMotion();
  // Each tab draws its own card, so the card mounts again on every tab
  // switch: the faces fade in the first time a group shows them, not again.
  const facesDrawn = facepile.length > 0 && shownFaces > 0;
  useEffect(() => {
    if (facesDrawn) facesShown.add(slug);
  }, [facesDrawn, slug]);

  const [busy, setBusy] = useState<"join" | "leave" | null>(null);
  const [sheet, setSheet] = useState(false);
  // OSO-1527: the "⋯" beside Bliv medlem.
  const [more, setMore] = useState(false);
  const [notifications, setNotifications] = useState(false);
  // A member's notification switches are read with the card, as the bell
  // read them: read on the tap, the drawer rose with its title alone and
  // jumped to full height when they came. Kept 5 minutes, as on the web: the
  // card mounts again on every tab.
  useNotificationPrefs({ enabled: isMember, staleTime: 5 * 60_000 });
  const push = useSettingsPush();
  const refresh = useMembershipRefresh(slug, routeRef);
  const tv = useT(verificationMessages);
  const heldHere = useHeldJoins().has(group.id);
  // Back from the Ansøg page with a join that was kept: the sheet, once this page is in front and has settled.
  // Gone again before that (cleanup), or come back to much later (`takeHeldFor`): no sheet.
  const focused = useIsFocused();
  useEffect(() => {
    const name = focused ? takeHeldFor(group.id) : null;
    if (!name) return;
    const timer = setTimeout(() => openVerificationSheet({ heldGroup: name }), 350);
    return () => clearTimeout(timer);
  }, [focused, group.id]);
  // The button turned into a status under the sheet: said, for a reader who cannot see it change.
  const wasHeld = useRef(heldHere);
  useEffect(() => {
    if (heldHere && !wasHeld.current) AccessibilityInfo.announceForAccessibility(tv.heldJoin(group.name));
    wasHeld.current = heldHere;
  }, [heldHere, tv, group.name]);
  const run = async (what: "join" | "leave", f: () => Promise<unknown>, fallback: string) => {
    setBusy(what);
    try {
      await f();
    } catch (e) {
      // Kept until the person is verified (OSO-1577): the sheet says so, and nothing failed.
      if (heldJoin(e, group.name)) return;
      Alert.alert(fallback, serverMessage(e, tc.tryAgainDot));
    } finally {
      setBusy(null);
    }
  };

  // OSO-1524: Følg, on a group public to everyone; its posts in the home feed, nothing else.
  const followable = isFollowable(group);
  const toggleFollow = async () => {
    try {
      if (group.isFollowing) await api.unfollowGroup(slug);
      else await api.followGroup(slug);
      void qc.invalidateQueries({ queryKey: FEED_KEY });
      await refresh();
    } catch (e) {
      toast(serverMessage(e, tf.followFailed));
    }
  };

  const join = () =>
    run(
      "join",
      async () => {
        await api.joinGroup(slug);
        await refresh();
      },
      isPrivate && !direct ? tm.requestFailed : tm.joinFailed,
    );

  const leave = async () => {
    const withdrawing = group.can.withdraw;
    // D8 (OSO-1452): leaving also leaves the members-only sub-groups below,
    // and the dialog says which (the server's dry run, `leave-preview`). The
    // dialog is the only place that is told (D15), so it waits for the read,
    // and a read that fails says so (`null`), as the web's LeaveGroupFlow.
    // Leaving itself is still allowed then.
    let also: string[] | null = [];
    if (!withdrawing) {
      setBusy("leave");
      also = await api.leavePreview(slug).then((r) => (r.data?.alsoLeaves ?? []).map((g) => g.name), () => null);
      setBusy(null);
    }
    const body = withdrawing ? tm.withdrawBody(group.name) : tm.leaveBody(group.name);
    const below = also === null ? tsg.alsoLeavesUnknown : also.length > 0 ? tsg.alsoLeaves(listNames(also, tsg.and)) : null;
    Alert.alert(
      withdrawing ? tm.withdrawTitle : tm.leaveTitle,
      below ? `${body}\n\n${below}` : body,
      [
        { text: tc.cancel, style: "cancel" },
        {
          text: withdrawing ? tm.withdraw : tm.leaveGroup,
          style: "destructive",
          onPress: () =>
            void run(
              "leave",
              async () => {
                await api.leaveGroup(slug);
                // The sub-groups left with it: their documents (the viewer is no
                // longer in them). Also when the preview failed: there may be some.
                if (also === null || also.length > 0) void refreshGroups(qc);
                await refresh();
              },
              withdrawing ? tm.withdrawFailed : tm.leaveFailed,
            ),
        },
      ],
    );
  };

  /**
   * Del link til gruppe: the group page's own address, for every member, in a
   * sheet like a post's Del — as the web does (OSO-958). It is also how a
   * member invites: the Inviter button went (2026-12-12), and whoever the
   * group lets invite finds the open link and QR code here, under a line.
   */
  const groupUrl = `${THETA_URL}/grupper/${encodeURIComponent(slug)}`;
  const [sharing, setSharing] = useState(false);
  const [inviting, setInviting] = useState(false);
  const fromShareSheet = (then: () => void) => {
    setSharing(false);
    then();
  };

  /**
   * A member's buttons (the web's CARD_ACTIONS_ROW): Medlem, the bell, Del
   * link til gruppe and Søg i gruppen. OSO-1818: Medlem says its word, and
   * its sheet holds "Administrer notifikationer" beside Forlad gruppen, where
   * people looked for both; the bell is back on the card too (2026-12-12).
   */
  const memberButtons = (
    <View style={styles.iconRow}>
                  {/* Also for a member who may not leave: Anmeld gruppe is here (OSO-1527). */}
                  <MemberButton label={tm.memberButton} a11yLabel={tm.membership} busy={busy === "leave"} onPress={() => setSheet(true)} />
                  {/* The group's notifications, and whether it is in the home feed. */}
                  <IconButton label={tm.notificationsFromGroup} onPress={() => setNotifications(true)}>
                    <GroupBellIcon group={group} />
                  </IconButton>
                  <IconButton label={tm.shareGroup} onPress={() => setSharing(true)}>
                    {/* The phone's own share picture (Figma, OSO-1818). */}
                    <Ionicons name={Platform.OS === "ios" ? "share-outline" : "share-social-outline"} size={18} color={t.text} />
                  </IconButton>
                  {/* "Søg i gruppen" (OSO-1282): search, scoped to this group — the web's pill. */}
                  <IconButton label={ts.searchGroup} onPress={() => openPath(`/soeg?gruppe=${group.id}`)}>
                    <SearchIcon size={18} color={t.text} />
                  </IconButton>
                </View>
  );

  // The group's own chat (OSO-1016) is the tab right after Opslag
  // (GroupScreen, group chat opt-in); the header has no message button.
  // OSO-1573: whoever may change the cover (an admin: the PATCH is theirs,
  // as Gruppeindstillinger's "Skift cover") taps the picture itself.
  const coverChange = useGroupCover(group, group.slug);
  const coverStyle = [styles.cover, { aspectRatio: undefined, height: useCoverHeight(3, CARD_INSET + StyleSheet.hairlineWidth) }];
  const cover = coverChange.preview ?? mediaUrl(group.coverImageUrl);
  const picture = cover ? (
    <Image source={{ uri: cover }} style={coverStyle} contentFit="cover" cachePolicy="memory-disk" transition={0} accessibilityIgnoresInvertColors />
  ) : (
    <GroupCoverFallback id={group.id} name={group.name} letters={false} style={coverStyle} />
  );

  // D12: up to the nearest ancestor the reader may see, named by the path
  // ("Horne Land › Udvalg"), the top level cut first when it is long. A line
  // in the card under the name, not a "‹" above it: it is a link to the
  // parent, not the way back (OSO-1552).
  const up = nearestAncestor(group);
  const [beforePath, afterPath] = aroundPath(tg.subGroupOf);

  return (
    <View>
      <View style={[styles.card, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
        {/* The cover, the ‹ and "Skift cover" on it keep their colours together under Smart Invert. */}
        <KeepColours style={null}>
          {/* The way back: the page has no top bar (OSO-1552). First, so a
              screen reader reaches it before the cover's own button. */}
          {back && <CoverBack />}
          {group.can.administer ? (
            <Pressable
              onPress={coverChange.pick}
              disabled={!!coverChange.preview}
              accessibilityRole="button"
              accessibilityLabel={tcv.changeCover}
              accessibilityState={{ busy: !!coverChange.preview }}
              style={({ pressed }) => pressed && styles.coverPressed}
            >
              {picture}
              {/* "Skift cover" in the corner names the button, as on the web and the event page. */}
              <CoverButton label={tcv.changeCover} busy={!!coverChange.preview} />
            </Pressable>
          ) : (
            picture
          )}
        </KeepColours>
        {group.can.administer && coverChange.modal}
        <View style={styles.body}>
          {/* The way into the admin pages, which open on their overview: the
              Admin pill of Mine grupper and the web's side menu, right of the
              group's own name, with what is waiting on its corner. */}
          <View style={styles.nameRow}>
            {/* A long word breaks with a hyphen at a syllable-ish point, not
                with its last letter alone on the next line (OSO-1352), as the
                event page's title. */}
            <Text accessibilityRole="header" accessibilityLabel={group.name} android_hyphenationFrequency="full" style={[styles.name, { color: t.text, flex: 1 }]}>
              {softHyphenate(group.name)}
            </Text>
            {group.can.moderate && (
              <AdminPill t={t} group={group} arrow onPress={() => openPath(`/grupper/${encodeURIComponent(slug)}/admin`)} />
            )}
          </View>
          {up && (
            <Pressable
              onPress={() => openPath(`/grupper/${encodeURIComponent(up.slug)}`)}
              accessibilityRole="link"
              accessibilityLabel={tg.subGroupOf(spokenPath(group))}
              style={styles.parentLink}
              hitSlop={8}
            >
              {beforePath ? <Text maxFontSizeMultiplier={CAP} numberOfLines={1} style={[styles.parentText, { color: t.muted }]}>{beforePath}</Text> : null}
              <Text maxFontSizeMultiplier={CAP} numberOfLines={1} ellipsizeMode="head" style={[styles.parentText, styles.parentPath, { color: t.text }]}>
                {groupPath(group)}
              </Text>
              {afterPath ? <Text maxFontSizeMultiplier={CAP} numberOfLines={1} style={[styles.parentText, { color: t.muted }]}>{afterPath}</Text> : null}
              <Ionicons name="chevron-forward" size={14} color={t.muted} />
            </Pressable>
          )}
          <Text style={{ color: t.muted, fontSize: 14, fontWeight: "400", marginTop: 2 }}>
            {tm.privacy(group.privacyLevel)} · {memberCountLabel(group.memberCount, locale)}
            {group.isFollowing ? ` · ${tf.youFollow}` : ""}
          </Text>

          {/* Faces left, a member's buttons right, on one row (OSO-1354): a
              narrow phone shows fewer faces, never fewer buttons. */}
          {(isMember || facesLoading || facepile.length > 0) && (
            <View style={styles.faceRow}>
              <View style={styles.facesRoom} onLayout={(e) => setFacesRoom(e.nativeEvent.layout.width)}>
                {facesLoading && (
                  <View style={[styles.facepile, { opacity: 0 }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    <View style={styles.faces}>
                      {Array.from({ length: shownFaces }, (_, i) => (
                        <View key={i} style={[styles.face, { marginLeft: i === 0 ? 0 : -8, borderColor: t.card }]}>
                          <View style={[styles.faceSlot, { backgroundColor: t.surface2 }]} />
                        </View>
                      ))}
                    </View>
                  </View>
                )}
                {/* No face fits (a narrow phone, large text): "+N" alone, still the way into Medlemmer. */}
                {facepile.length > 0 && (
                  <Pressable
                    onPress={onOpenMembers}
                    disabled={!onOpenMembers}
                    accessibilityRole={onOpenMembers ? "button" : undefined}
                    accessibilityLabel={tm.membersA11y(memberCountLabel(group.memberCount, locale))}
                    style={[styles.facepile, shownFaces === 0 && { minWidth: 44 }]}
                  >
                    {/* The faces fade in rather than pop, as on the web. */}
                    {facepile.slice(0, shownFaces).map((m, i) => (
                      <Animated.View key={m.user.id} entering={reduced || facesShown.has(slug) ? undefined : FadeIn.duration(300)} style={[styles.face, { marginLeft: i === 0 ? 0 : -8, borderColor: t.card }]}>
                        <Avatar user={m.user} size={32} />
                      </Animated.View>
                    ))}
                    {group.memberCount > shownFaces && (
                      <Text maxFontSizeMultiplier={CAP} numberOfLines={1} style={{ color: t.muted, fontSize: PLUS_SIZE, fontWeight: "500", marginLeft: shownFaces > 0 ? PLUS_GAP : 0, flexShrink: 1 }}>
                        +{group.memberCount - shownFaces}
                      </Text>
                    )}
                  </Pressable>
                )}
              </View>

              {isMember && memberButtons}
            </View>
          )}

          {!isMember && (
            <View style={[styles.iconRow, { flexWrap: "wrap", justifyContent: "flex-end", marginTop: 16 }]}>
              {isPending ? (
                // The status IS the way out: pressing "Anmodning sendt" asks whether to withdraw it.
                <HeaderButton t={t} label={tm.requestSent} icon="time-outline" warn disabled={!group.can.withdraw} onPress={() => void leave()} busy={busy === "leave"} />
              ) : heldHere ? (
                // The join is kept until the person is verified (OSO-1577): the status, and the way to get there.
                <HeaderButton t={t} label={tv.heldButton} icon="time-outline" warn onPress={() => openVerificationSheet({ heldGroup: group.name })} />
              ) : fromInvitation ? (
                // Here from an invitation's "Besøg gruppen først" (2026-12-12): the way in is the invitation, as on the web.
                <HeaderButton
                  t={t}
                  primary
                  label={twh.backToInvitation}
                  a11yHint={twh.youAreInvited}
                  onPress={() => openPath(`/invitationer/link/${encodeURIComponent(invitation!)}`)}
                />
              ) : group.can.join ? (
                <>
                  {/* OSO-1353: an invited person joins straight in, no questions asked. */}
                  {invited && (
                    <View style={{ alignSelf: "center" }}>
                      <Chip label={tm.invited} tone="primary" />
                    </View>
                  )}
                  <HeaderButton
                    t={t}
                    primary
                    label={isPrivate && !direct ? tm.requestToJoin : tm.join}
                    busy={busy === "join"}
                    onPress={() => (!direct && group.requiresApproval && group.applicationQuestions.length > 0 ? push(`/grupper/${encodeURIComponent(routeRef)}/ansoeg`) : void join())}
                  />
                </>
              ) : null}
              {/* OSO-1527: Del gruppe and Anmeld gruppe, for anybody signed in. */}
              {me && (
                <IconButton label={tr.moreFor(group.name)} onPress={() => setMore(true)}>
                  <Ionicons name="ellipsis-horizontal" size={18} color={t.text} />
                </IconButton>
              )}
            </View>
          )}
        </View>
      </View>

      {/* Medlem's sheet (OSO-1818): as the web's menu, the way out last, under a line. */}
      <Sheet open={sheet} onClose={() => setSheet(false)}>
        <SheetRows>
          <SheetRow
            icon="notifications-outline"
            label={tm.manageNotifications}
            onPress={() => {
              setSheet(false);
              setNotifications(true);
            }}
          />
          <SheetRow
            icon="flag-outline"
            label={tr.reportGroup}
            onPress={() => {
              setSheet(false);
              openReport({ kind: "group", id: group.id });
            }}
          />
          {group.can.leave && (
            <>
              <SheetDivider />
              <SheetRow
                icon="exit-outline"
                label={tm.leaveGroup}
                onPress={() => {
                  setSheet(false);
                  void leave();
                }}
              />
            </>
          )}
        </SheetRows>
      </Sheet>

      {/* Not a member: Del gruppe goes straight to the phone's share sheet, as the web's. */}
      <Sheet open={more} onClose={() => setMore(false)}>
        <SheetRows>
          {(followable || group.isFollowing) && (
            <SheetRow
              icon={group.isFollowing ? "eye-off-outline" : "eye-outline"}
              label={group.isFollowing ? tf.unfollow : tf.follow}
              onPress={() => {
                setMore(false);
                void toggleFollow();
              }}
            />
          )}
          <SheetRow
            icon="share-outline"
            label={tr.shareGroup}
            onPress={() => {
              setMore(false);
              void share(groupUrl, group.name);
            }}
          />
          <SheetRow
            icon="flag-outline"
            label={tr.reportGroup}
            onPress={() => {
              setMore(false);
              openReport({ kind: "group", id: group.id });
            }}
          />
        </SheetRows>
      </Sheet>

      {isMember && <GroupNotificationsSheet group={group} open={notifications} onClose={() => setNotifications(false)} />}

      {isMember && (
        <>
          <Sheet open={sharing} onClose={() => setSharing(false)}>
            <SheetTitle>{tm.shareGroup}</SheetTitle>
            <SheetRows>
              <SheetRow
                icon="link-outline"
                label={tp.copyLink}
                onPress={() => {
                  setSharing(false);
                  void Clipboard.setStringAsync(groupUrl).then(() => SYSTEM_SAYS_COPIED || toast(tp.copied), () => {});
                }}
              />
              <SheetRow icon="messages" label={tp.sendAsMessage} onPress={() => fromShareSheet(() => openPath(`/beskeder/ny?link=${encodeURIComponent(groupUrl)}`))} />
              <SheetRow icon="share-outline" label={tp.moreShareOptions} onPress={() => fromShareSheet(() => void share(groupUrl, group.name))} />
              {/* The open link and its QR code, for whoever the group lets invite (2026-12-12). */}
              {group.can.invite && (
                <>
                  <SheetDivider />
                  <SheetRow icon="person-add-outline" label={tw.inviteToGroup} onPress={() => fromShareSheet(() => setInviting(true))} />
                </>
              )}
            </SheetRows>
          </Sheet>
          {group.can.invite && <InviteSheet group={group} open={inviting} onClose={() => setInviting(false)} />}
        </>
      )}
    </View>
  );
}

/**
 * MEDLEM (OSO-1818): the icon buttons' frame (ui/IconButton) with its word
 * beside the picture — the button that holds the way out of the group and
 * its notifications says what it is.
 */
function MemberButton({ label, a11yLabel, busy, onPress }: { label: string; a11yLabel: string; busy: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      // What you are, then what it is for (WCAG 2.4.6); it starts with the word shown (2.5.3).
      accessibilityLabel={a11yLabel}
      accessibilityState={{ busy }}
      hitSlop={{ top: 4, bottom: 4 }}
      style={({ pressed }) => [styles.memberButton, { borderColor: t.fieldBorder, backgroundColor: pressed ? t.surface : t.card }]}
    >
      {busy ? <ActivityIndicator size="small" color={t.text} /> : <Feather name="user-check" size={16} color={t.text} />}
      <Text maxFontSizeMultiplier={CAP} style={{ color: t.text, fontSize: 14, lineHeight: 20, fontWeight: "500" }}>
        {label}
      </Text>
    </Pressable>
  );
}

function HeaderButton({
  t,
  label,
  icon,
  onPress,
  primary,
  muted,
  warn,
  chevron,
  busy,
  disabled,
  badge = 0,
  a11yLabel,
  a11yHint,
}: {
  t: Theme;
  /** Absent for an icon-only button, which then needs `a11yLabel`. */
  label?: string;
  icon?: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  primary?: boolean;
  muted?: boolean;
  warn?: boolean;
  chevron?: boolean;
  busy?: boolean;
  disabled?: boolean;
  badge?: number;
  a11yLabel?: string;
  a11yHint?: string;
}) {
  const tm = useT(m);
  // A primary button (Bliv medlem …) is the filled button's pair, as ui/Button's primary.
  const bg = primary ? t.primarySolid : muted ? t.primaryMuted : warn ? t.warnBg : t.surface;
  const fg = primary ? t.onPrimarySolid : muted ? t.primary : warn ? t.warn : t.text;
  // The count in the brand's colour, never red (red says urgent); swapped on a filled button so it still shows.
  const [badgeFill, badgeInk] = primary ? [t.onPrimarySolid, t.primarySolid] : [t.primary, t.primaryText];
  return (
    <Pressable
      onPress={onPress}
      disabled={busy || disabled}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel ?? (chevron && label ? tm.moreChoices(label) : label)}
      accessibilityHint={a11yHint}
      accessibilityState={{ busy: !!busy, disabled: !!disabled }}
      style={({ pressed }) => [styles.button, { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 }]}
    >
      {busy ? <ActivityIndicator size="small" color={fg} /> : icon && <Ionicons name={icon} size={17} color={fg} />}
      {label ? (
        <Text maxFontSizeMultiplier={CAP} style={{ color: fg, fontSize: 15, fontWeight: "500" }}>
          {label}
        </Text>
      ) : null}
      {chevron && <Ionicons name="chevron-down" size={15} color={fg} />}
      {badge > 0 && (
        <View style={[styles.badge, { backgroundColor: badgeFill }]}>
          <Text maxFontSizeMultiplier={CAP} style={[styles.badgeText, { color: badgeInk }]}>
            {badge > 99 ? "99+" : badge}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // The web's cropper ratio (lib/coverAspect): 3:1.
  cover: { width: "100%", aspectRatio: 3 },
  coverPressed: { opacity: 0.85 },
  // Its room left of the chevron: the path gives way, the words around it do not.
  parentLink: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%", minHeight: 28, marginTop: 2 },
  parentText: { fontSize: 14, fontWeight: "400", flexShrink: 0 },
  parentPath: { fontWeight: "500", flexShrink: 1 },
  nameRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  card: { marginTop: 12, marginHorizontal: CARD_INSET, borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, overflow: "hidden" },
  body: { paddingHorizontal: GUTTER, paddingTop: 12, paddingBottom: 16 },
  faceRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 12 },
  // "+N" never draws under the buttons: it shrinks within this room, and what does not fit is cut.
  facesRoom: { flex: 1, minWidth: 0, overflow: "hidden" },
  iconRow: { flexDirection: "row", gap: 8 },
  // The web's group h1 (`font-bold text-2xl`): Inter, no longer Neureal (2026-12-08).
  name: { fontSize: 24, lineHeight: 32, fontWeight: "700" },
  facepile: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%", minHeight: 44 },
  face: { borderWidth: 2, borderRadius: 18 },
  faces: { flexDirection: "row" },
  faceSlot: { width: 32, height: 32, borderRadius: 16 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: 10 },
  memberButton: { flexDirection: "row", alignItems: "center", gap: 4, height: 36, paddingLeft: 12, paddingRight: 16, borderRadius: 8, borderWidth: 1 },
  badge: { minWidth: 20, minHeight: 20, borderRadius: 999, paddingHorizontal: 5, alignItems: "center", justifyContent: "center" },
  badgeText: { fontSize: 12, fontWeight: "600" },
});
