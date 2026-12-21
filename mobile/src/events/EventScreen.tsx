import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Linking, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { attendeeCountLabel, formatCount, interestedCountLabel } from "../../../next-app/lib/counts";
import { THETA_URL } from "../config";
import { Avatar } from "../ui/Avatar";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useTheme, type Theme } from "../ui/theme";
import { share } from "../group/GroupHeader";
import { PageFooter, useOnReturn, useRefresh } from "../group/ui";
import { Segmented } from "../ui/Segmented";
import { BlockBody } from "../post/blocks";
import { stackHref } from "../shell/routes";
import { useShell } from "../shell/Shell";
import { StackTabContext } from "../shell/WebScreen";

import { useActionSheet } from "../ui/ActionSheet";
import { HidingHeader } from "../ui/HidingHeader";
import { PAGE_HEADER_H, PageHeader } from "../ui/PageHeader";
import { CoverBack } from "../ui/HeaderBack";
import { KeepColours } from "../ui/KeepColours";
import { useConfirm } from "../ui/confirm";
import { CropModal, pickForCrop, type CropSource } from "../ui/CropModal";
import { IconButton } from "../ui/IconButton";
import { useMyGroups } from "../groups/hooks";
import { useMarkOpenedRead } from "../notifications/hooks";
import { Text } from "../ui/Text";
import { Arrive, LoadingScreen, useLoadGate } from "../ui/Loading";
import { CARD_INSET } from "../ui/layout";
import { useLocale, useT } from "../i18n";
import common from "../i18n/messages/common";
import m from "../i18n/messages/events";
import type { EventDoc, SeriesScope } from "./api";
import seriesMessages from "../../../next-app/lib/i18n/messages/cEvents";
import { formatDate } from "../../../next-app/lib/dates";
import { EventRsvpButton } from "./EventRsvpButton";
import { addEventToCalendar } from "./calendar";
import { EventCover, InviteOnlyBadge, PublicBadge } from "./EventCard";
import { EventAttendanceRequest } from "./EventAttendanceRequest";
import { RemoveAttendeeButton, useOpenRemoveAttendee } from "./EventRequestsScreen";
import { RemovedPeople, useRemoveFromEvent } from "./EventRemovals";
import grouplessMessages from "../i18n/messages/groupless";
import invitePeopleMessages from "../i18n/messages/eventInvite";
import { attendeesHidden, attendeesRefused, rsvpArea, showInvitedHint } from "./attendance";
import attendanceMessages from "../../../next-app/lib/i18n/messages/eventAttendance";
import attendanceAdminMessages from "../../../next-app/lib/i18n/messages/eventAttendanceAdmin";
import { EventFaq } from "./EventFaq";
import faqMessages from "../../../next-app/lib/i18n/messages/eventFaq";
import { eventsKey, knownEvent } from "./EventList";
import { softHyphenate } from "../../../next-app/lib/softHyphenate";
import { eventSharePath, eventSignupPagePath } from "../../../next-app/lib/standalonePages";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";
import { EventNotVisible, JoinGroupsModal } from "./EventMembersOnly";
import { EventOrganizers } from "./EventOrganizers";
import { eventWhen } from "./format";
import { CoverButton } from "../ui/CoverButton";
import { Feather, Ionicons } from "../ui/icons";
import { LoadFailed } from "../ui/LoadFailed";
import { PinMapStill } from "../geo/PinMapStill";
import { routeHref } from "../geo/routeHref";
import { locationHref } from "../../../next-app/lib/locationHref";

const eventKey = (id: number) => ["event", id] as const;

/**
 * THE EVENT PAGE, NATIVE (next-app/app/begivenheder/[id]/EventDetailClient.tsx;
 * spec 2026-09-25 §2.6). Everything it offers is read off `event.can` (D11).
 * The RSVP is one button with an action sheet (divergence 51); each part's
 * edit button opens it in the native form (src/events/EventForm.tsx), and
 * the page re-reads on the way back.
 */
export function EventScreen({ id }: { id: number }) {
  const t = useTheme();
  const api = useApi();
  const qc = useQueryClient();
  const stackTab = useContext(StackTabContext);
  const { openPath, openWeb, dockSpace, me } = useShell();
  const tm = useT(m);
  const tc = useT(common);
  const tf = useT(faqMessages);
  const ta = useT(attendanceMessages);
  const tad = useT(attendanceAdminMessages);
  const tse = useT(seriesMessages);
  const tg = useT(grouplessMessages);
  const ti = useT(invitePeopleMessages);
  const locale = useLocale();
  const { sayFailed } = useConfirm();
  const sheet = useActionSheet();
  const toast = useToast();
  const [joinOpen, setJoinOpen] = useState(false);
  const [busy, setBusy] = useState<"ics" | "delete" | "cover" | "mute" | null>(null);
  const [crop, setCrop] = useState<CropSource | null>(null);
  // The new cover is uploaded against one of the event's groups the reader is in (the web's rule).
  const myGroups = useMyGroups();
  const [who, setWho] = useState<"going" | "interested">("going");
  const navigation = useNavigation();

  const known = knownEvent(qc, id);
  const query = useQuery({
    queryKey: eventKey(id),
    queryFn: async () => (await api.event(id)).data as EventDoc,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    ...(known ? { initialData: known.event, initialDataUpdatedAt: known.updatedAt } : {}),
  });
  // No top bar (Thea, 2026-10-13): the card starts at the top, as a group's,
  // and on the way back up a header with the "‹" and the event's name pops in
  // (Thea, 2026-10-14). The way back is the round "‹" over the cover (OSO-1552),
  // besides the swipe and Android's back. Until the event is there (loading,
  // failed, not this reader's), the stack's bar and its "‹" stay: there is no
  // cover to carry one.
  const loaded = !!query.data;
  useLayoutEffect(() => {
    navigation.setOptions({ headerShown: !loaded });
  }, [navigation, loaded]);
  const attendees = useInfiniteQuery({
    queryKey: [...eventKey(id), "rsvps", who],
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const res = await api.eventRsvps(id, who, pageParam || undefined);
      return { rows: res.data ?? [], next: res.page?.nextCursor ?? null };
    },
    getNextPageParam: (last) => last.next ?? undefined,
    // A refusal (an invite-only event's 403) is an answer, not a hiccup to retry.
    retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
    // Who is coming is not a link-only reader's (OSO-785: a 404); an older
    // server sends no `readDiscussion`. On an invite-only event it is the
    // editors' and the attendees' only (spec 2026-10-30): not asked for.
    enabled: !!query.data && query.data.can.readDiscussion !== false && !attendeesHidden(query.data),
  });
  // Back from an edit (or a web page it opened): what changed there shows.
  useOnReturn(() => void qc.invalidateQueries({ queryKey: eventKey(id) }));
  // Anmodninger (OSO-1269) is a screen of its own, pushed over this one.
  const openRequests = () => router.push(stackHref(stackTab, `/begivenheder/${id}/anmodninger`) as never);
  // Inviter personer (OSO-2342) is one too.
  const openInvitePeople = () => router.push(stackHref(stackTab, `/begivenheder/${id}/inviter`) as never);
  // Opened on the web's tab (`?fane=anmodninger`, where a request's
  // notification leads): the requests come in over the event, once, so back
  // is the event, where the web lands. Not an editor (any more): the event alone, as there.
  const { fane } = useLocalSearchParams<{ fane?: string }>();
  const managesAttendance = query.data?.can.manageAttendance === true;
  const sentToRequests = useRef(false);
  useEffect(() => {
    if (fane !== "anmodninger" || !managesAttendance || sentToRequests.current) return;
    sentToRequests.current = true;
    openRequests();
  }, [fane, managesAttendance]); // eslint-disable-line react-hooks/exhaustive-deps -- once, on the first answer that says they may
  // "Fjern" on an attendee's row opens the Afvis page about them.
  const removeAttendee = useOpenRemoveAttendee(id);
  // "Fjern fra begivenheden" on a groupless event (OSO-1643): asked, then done.
  const removeFromEvent = useRemoveFromEvent(id);
  // The removed list too (OSO-1643): another organiser may have removed someone.
  const refreshControl = useRefresh(query.refetch, attendees.refetch, () => qc.invalidateQueries({ queryKey: ["event", id, "removals"] }));

  const e = query.data;
  // Nothing for a second, then the loader; the event fades in (`ui/Loading`).
  const gate = useLoadGate(!!e || !query.isLoading);
  // Opening the event reads its notifications (OSO-1051), as on the web.
  useMarkOpenedRead(e ? { eventId: e.id } : null);
  // Not this reader's to see, but with a group to name: the blurred page and how to join.
  if (!e && query.error instanceof ApiError && query.error.status === 404) {
    return <EventNotVisible eventId={id} notFound={tm.notFound} onMember={() => void query.refetch()} />;
  }
  if (!gate.show) return <LoadingScreen label={tm.loadingEvent} />;
  if (!e) {
    return <LoadFailed error={query.error} onRetry={() => query.refetch()} failed={{ title: tm.loadFailed }} background={t.bg} />;
  }

  const { goingCount, interestedCount } = e.rsvpSummary;
  const rows = attendees.data?.pages.flatMap((p) => p.rows) ?? [];
  const signupUrl = `${THETA_URL}${eventSignupPagePath(id)}`;
  // Invite-only (spec 2026-10-30): a request and where it stands, or the ordinary answer.
  const area = rsvpArea(e);
  // Not theirs to see who is coming: the counts in the tabs stand, never an error.
  const peopleHidden = attendeesHidden(e) || (attendees.error instanceof ApiError && attendeesRefused(attendees.error.status));

  const openLocation = () => {
    const url = locationHref(e.locationUrl) ?? (Platform.OS === "ios" ? "https://maps.apple.com/?q=" : "geo:0,0?q=") + encodeURIComponent(e.location ?? "");
    Linking.openURL(url).catch(() => {});
  };
  const addToCalendar = async () => {
    setBusy("ics");
    await addEventToCalendar(e, locale).catch(() => sayFailed(tm.calendarFileFailed));
    setBusy(null);
  };
  /**
   * SKIFT COVER, as on the web's event page and a group's: cropped as the
   * web's cover is (2:1), uploaded in the scope of one of the event's groups
   * the reader is a member of — the only kind the server admits — and saved.
   */
  const saveCover = async (file: Parameters<typeof api.uploadFile>[0], squareAt?: number) => {
    const scope = e.groups.find((g) => myGroups.data?.some((mine) => mine.id === g.id))?.id;
    // A groupless event's cover names no group (OSO-1643).
    if (scope === undefined && !e.groupless) return sayFailed(tm.coverUploadFailed);
    setBusy("cover");
    try {
      const up = await api.uploadCover(file, scope === undefined ? { type: "event_cover" } : { type: "cover", id: scope }, squareAt);
      await api.updateEvent(id, { coverUploadId: up.id as never });
      await query.refetch();
      void qc.invalidateQueries({ queryKey: eventsKey });
    } catch {
      sayFailed(tm.coverUploadFailed);
    }
    setBusy(null);
  };
  // The page's own edits open that part in the native form (OSO-1268) at the
  // web's address for it (src/shell/routes.ts); saved, the event is in the cache.
  const editPart = (part: "info" | "details" | "groups") => openPath(`/begivenheder/${id}?rediger=${part}`);
  const editButton = (label: string, part: "info" | "details" | "groups") => (
    <IconButton label={label} onPress={() => editPart(part)}>
      <Feather name="edit" size={18} color={t.text} />
    </IconButton>
  );

  // Asked in the app's own drawer (as Log ud and Forlad gruppen), not the system's alert.
  // A date of a series asks whether the later dates go too (OSO-1283).
  const remove = () =>
    e.series
      ? sheet(tse.seriesDeleteTitle, [
          { text: tse.seriesOnlyThis, icon: "trash-outline", destructive: true, onPress: () => void doRemove("one") },
          { text: tse.seriesFollowing, icon: "trash-outline", destructive: true, onPress: () => void doRemove("following") },
        ])
      : sheet(tm.deleteBody(e.title), [{ text: tm.deleteEvent, icon: "trash-outline", destructive: true, onPress: () => void doRemove() }]);
  const doRemove = async (scope?: SeriesScope) => {
      setBusy("delete");
      try {
        await api.deleteEvent(id, scope);
        void qc.invalidateQueries({ queryKey: eventsKey });
        // Always away from the deleted event: back, or (opened cold) the list IN
        // ITS PLACE, so back cannot return to it.
        if (router.canGoBack()) router.back();
        else router.replace(stackHref(stackTab, "/begivenheder") as never);
        // A later 404 keeps the old data in react-query: drop it, or it renders again.
        qc.removeQueries({ queryKey: eventKey(id) });
      } catch {
        sayFailed(tm.deleteFailed);
      }
      setBusy(null);
  };

  // The event's "…" (OSO-1228), as the web's: the reader's own notifications about it.
  const actions = () =>
    sheet(tm.eventActions, [
      {
        text: e.muted ? tm.unmute : tm.mute,
        icon: e.muted ? "notifications-outline" : "notifications-off-outline",
        onPress: () => void toggleMute(),
      },
    ]);
  const toggleMute = async () => {
    setBusy("mute");
    try {
      await api.muteEvent(id, !e.muted);
      await query.refetch();
    } catch {
      sayFailed(tm.muteFailed);
    }
    setBusy(null);
  };

  const hasDetails = (e.descriptionBlocks?.length ?? 0) > 0 || !!e.description;

  return (
    // CARDS ON THE PAGE'S GROUND, as on the web: the event (cover and all),
    // then Detaljer, Grupper, Deltagere and Diskussion each in its own.
    <Arrive fade={gate.fade} style={{ flex: 1 }}>
      <HidingHeader popIn height={PAGE_HEADER_H} header={<PageHeader back title={e.title} />}>
      {(scroll) => (
      <ScrollView keyboardShouldPersistTaps="handled" style={{ backgroundColor: t.ground }} contentContainerStyle={[styles.page, { paddingBottom: dockSpace + 12 }]} refreshControl={refreshControl} ref={scroll.ref} onScroll={scroll.onScroll} scrollEventThrottle={scroll.scrollEventThrottle}>
        <View style={[styles.box, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
        {/* The cover, the ‹ and "Skift cover" on it keep their colours together under Smart Invert. */}
        <KeepColours style={null}>
          <EventCover uri={e.coverUrl} height={220} />
          {/* Over the cover, or the gradient that stands in for one: the same
              spot always. First, so a screen reader reaches it first. */}
          <CoverBack />
          {e.can.edit && (
            <CoverButton label={tm.changeCover} onPress={() => void pickForCrop().then(setCrop, () => sayFailed(tm.imageUnreadable))} busy={busy === "cover"} />
          )}
        </KeepColours>
        <View style={styles.pad}>
          <View style={styles.titleRow}>
            <View style={{ flex: 1, gap: 6 }}>
              {/* Offentlig after the date, as on the web. */}
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <Text style={{ color: t.primary, fontSize: 14, fontWeight: "600" }}>{eventWhen(e.startsAt, e.endsAt, locale)}</Text>
                {e.isPubliclyVisible && <PublicBadge inline />}
                {e.inviteOnly === true && <InviteOnlyBadge inline />}
              </View>
              {/* A long word breaks with a hyphen instead of running out of the screen. */}
              <Text accessibilityRole="header" accessibilityLabel={e.title} android_hyphenationFrequency="full" style={[styles.title, { color: t.text }]}>
                {softHyphenate(e.title)}
              </Text>
            </View>
            {e.can.edit && editButton(tm.editEvent, "info")}
          </View>

          {e.series ? <InfoLine t={t} icon="repeat-outline" text={tse.seriesRepeats(e.series.repeat, formatDate(e.series.lastStartsAt, locale))} /> : null}
          {/* A link stays a link (as the web). A place is plain text a long press copies (OSO-1307):
              the maps app is "Vis på kort" under it, or the pin's "Vis rute". */}
          {e.location && locationHref(e.locationUrl) ? (
            <Pressable onPress={openLocation} hitSlop={8} accessibilityRole="link" accessibilityHint={tm.opensLink} style={styles.line}>
              <Ionicons name="location-outline" size={18} color={t.muted} />
              <Text style={{ color: t.primary, fontSize: 15, fontWeight: "400", flexShrink: 1 }}>{e.location}</Text>
            </Pressable>
          ) : e.location ? (
            <View style={styles.line}>
              <Ionicons name="location-outline" size={18} color={t.muted} />
              <Text selectable style={{ color: t.muted, fontSize: 15, fontWeight: "400", flexShrink: 1 }}>{e.location}</Text>
            </View>
          ) : null}
          {/* The pin's address, directly under the place (as the web). */}
          {e.point && e.address ? <Text selectable style={{ color: t.muted, fontSize: 14, fontWeight: "400", marginLeft: 26 }}>{e.address}</Text> : null}
          {e.location && !locationHref(e.locationUrl) && !e.point ? (
            <Pressable onPress={openLocation} hitSlop={8} accessibilityRole="link" accessibilityHint={tm.opensMap} style={styles.line}>
              <Ionicons name="map-outline" size={18} color={t.muted} />
              <Text style={{ color: t.primary, fontSize: 15, fontWeight: "400" }}>{tm.showOnMap}</Text>
            </Pressable>
          ) : null}
          {e.capacity ? <InfoLine t={t} icon="people-outline" text={tm.places(goingCount, e.capacity)} /> : null}

          {e.point && <EventPinMap point={e.point} t={t} />}

          {/* Arrangeret af: the organizing group, or the creator and the co-editors (OSO-1228). */}
          <EventOrganizers event={e} onOpenPath={openPath} />

          <View style={[styles.rule, { backgroundColor: t.border }]} />

          {/* The answer, and beside it the counts as icon and number (the web's phone row). */}
          <View style={styles.rsvpRow}>
          {area === "pending" || area === "declined" || area === "request" ? (
            <EventAttendanceRequest eventId={id} request={e.myAttendanceRequest ?? null} canRequest={area === "request"} />
          ) : area === "rsvp" ? (
            <>
              <EventRsvpButton eventId={id} myRsvp={e.myRsvp} canRsvpGoing={e.can.rsvpGoing} openSignup={e.isPublic && !!e.openSignup} />
              {/* On the list and not answered yet: why the ordinary button is theirs. */}
              {showInvitedHint(e) && <Text style={{ color: t.muted, fontSize: 14, fontWeight: "400" }}>{ta.youAreInvited}</Text>}
            </>
          ) : area === "removed" ? (
            // OSO-1643 (D8): taken off a groupless event by its organizers. Said plainly, nothing to press.
            <Text style={{ color: t.muted, fontSize: 15, fontWeight: "400", flexShrink: 1 }}>{tg.removedFromEvent}</Text>
          ) : area === "join" ? (
            <Pressable
              // Not the first group: the drawer lists them all, and any one of them will do.
              onPress={() => setJoinOpen(true)}
              accessibilityRole="button"
              style={[styles.rsvp, { backgroundColor: t.primaryMuted }]}
            >
              <Ionicons name="person-add-outline" size={18} color={t.primary} />
              <Text style={{ color: t.primary, fontSize: 15, fontWeight: "600" }}>{tm.joinToRsvp}</Text>
            </Pressable>
          ) : null}
          <View style={styles.counts}>
            <Count t={t} icon="checkmark" count={goingCount} label={attendeeCountLabel(goingCount, locale)} />
            {interestedCount > 0 && <Count t={t} icon="star-outline" count={interestedCount} label={interestedCountLabel(interestedCount, locale)} />}
          </View>
          </View>

          {/* Under the answer, as on the web's phone page: just their icons, named for a screen reader. */}
          <View style={styles.actions}>
            {/* With open sign-up, the sign-up page (OSO-1082) until the event is over: what a stranger is sent the link for. */}
            <IconButton label={tm.shareEvent} onPress={() => void share(`${THETA_URL}${eventSharePath(e)}`)}>
              <Ionicons name="share-social-outline" size={18} color={t.text} />
            </IconButton>
            <IconButton label={tm.addToCalendar} onPress={() => void addToCalendar()} busy={busy === "ics"}>
              <Ionicons name="calendar-outline" size={18} color={t.text} />
            </IconButton>
            <IconButton label={tm.eventActions} onPress={actions} busy={busy === "mute"}>
              <Ionicons name="ellipsis-horizontal" size={18} color={t.text} />
            </IconButton>
            {e.can.delete && (
              <IconButton label={tm.deleteEvent} onPress={remove} busy={busy === "delete"}>
                <Ionicons name="trash-outline" size={18} color={t.danger} />
              </IconButton>
            )}
          </View>
          {/* The web's caveat, beside the share button: a link a stranger cannot open is still worth sending to members. */}
          {!e.isPubliclyVisible && <Text style={{ color: t.subtle, fontSize: 13, fontWeight: "400", marginTop: 6 }}>{tm.membersOnlyLink}</Text>}

          {/* The sign-up page of its own (OSO-785), for the organizer to pass on (OSO-1082), as on the web. */}
          {e.can.edit && e.openSignup && (
            <View style={[styles.signupPage, { backgroundColor: t.fill }]}>
              <Text accessibilityRole="header" style={{ color: t.text, fontSize: 15, fontWeight: "600" }}>{tm.signupPage}</Text>
              <Text style={{ color: t.muted, fontSize: 14, fontWeight: "400" }}>{tm.signupPageHint}</Text>
              <View style={styles.chips}>
                <Pressable onPress={() => void share(signupUrl, e.title)} accessibilityRole="button" style={[styles.chip, { backgroundColor: t.card }]}>
                  <Ionicons name="share-social-outline" size={15} color={t.text} />
                  <Text style={{ color: t.text, fontSize: 14, fontWeight: "500" }}>{tm.shareSignupPage}</Text>
                </Pressable>
                <Pressable
                  onPress={() => void Clipboard.setStringAsync(signupUrl).then(() => SYSTEM_SAYS_COPIED || toast(tm.linkCopied), () => toast(tm.couldNotCopy))}
                  accessibilityRole="button"
                  style={[styles.chip, { backgroundColor: t.card }]}
                >
                  <Ionicons name="link-outline" size={15} color={t.text} />
                  <Text style={{ color: t.text, fontSize: 14, fontWeight: "500" }}>{tm.copyLink}</Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>
        </View>

        {(hasDetails || e.can.edit) && (
          <Block t={t} title={tm.details} action={e.can.edit ? editButton(tm.editDetails, "details") : undefined}>
            {hasDetails ? (
              <BlockBody
                blocks={e.descriptionBlocks}
                fallback={e.description ?? ""}
                t={t}
                selectable
                links={{ onOpenPath: openPath, onOpenProfile: (userId) => openPath(`/profil/${userId}`) }}
              />
            ) : (
              // An editor's empty description: what the field asks for, greyed.
              <Text style={{ color: t.subtle, fontSize: 15, fontWeight: "400" }}>{tm.descriptionPlaceholder}</Text>
            )}
          </Block>
        )}

        {/* OSO-1227. `?.`: an event the app cached before the field existed has none. */}
        {(e.faq?.length ?? 0) > 0 && (
          <Block t={t} title={tf.heading}>
            <EventFaq faq={e.faq} t={t} links={{ onOpenPath: openPath, onOpenProfile: (userId) => openPath(`/profil/${userId}`) }} />
          </Block>
        )}

        {/* The groups are the organizers' to change, not a co-editor's (OSO-1228). A groupless event has none (OSO-1643). */}
        {!e.groupless && <Block t={t} title={tm.groups} action={e.can.manageEditors ?editButton(tm.editGroups, "groups") : undefined}>
          <View style={styles.chips}>
            {e.groups.map((g) => (
              <Pressable key={g.id} onPress={() => openPath(`/grupper/${encodeURIComponent(g.slug)}`)} accessibilityRole="link" style={[styles.chip, { backgroundColor: t.fill }]}>
                <Ionicons name="people-outline" size={15} color={t.text} />
                <Text style={{ color: t.text, fontSize: 14, fontWeight: "500" }}>{g.name}</Text>
              </Pressable>
            ))}
          </View>
        </Block>}

        {e.can.readDiscussion !== false && <Block t={t} title={tm.attendees}>
          <Segmented
            fill
            options={[
              { key: "going", label: tm.goingTab(goingCount) },
              { key: "interested", label: tm.interestedTab(interestedCount) },
            ]}
            value={who}
            onChange={setWho}
            accessibilityLabel={tm.showAttendees}
            style={{ marginHorizontal: 0 }}
          />
          {/* The web's third tab, here a row to a screen of its own (OSO-1269). */}
          {e.can.manageAttendance === true && (
            <Pressable
              onPress={openRequests}
              accessibilityRole="link"
              style={({ pressed }) => [styles.requests, { backgroundColor: pressed ? t.fill : t.primaryMuted }]}
            >
              <Ionicons name="mail-unread-outline" size={18} color={t.primary} />
              <Text style={{ color: t.primary, fontSize: 15, fontWeight: "600", flex: 1 }}>{tad.requestsToJoinTab(e.pendingRequestCount ?? 0)}</Text>
              <Ionicons name="chevron-forward" size={16} color={t.primary} />
            </Pressable>
          )}
          {/* The organizers', on any event until it is over (OSO-2342): people on Theta invited by name. */}
          {e.can.edit && new Date(e.endsAt ?? e.startsAt).getTime() > Date.now() && (
            <Pressable
              onPress={openInvitePeople}
              accessibilityRole="link"
              style={({ pressed }) => [styles.requests, { backgroundColor: pressed ? t.fill : t.primaryMuted }]}
            >
              <Ionicons name="person-add-outline" size={18} color={t.primary} />
              <Text style={{ color: t.primary, fontSize: 15, fontWeight: "600", flex: 1 }}>{ti.title}</Text>
              <Ionicons name="chevron-forward" size={16} color={t.primary} />
            </Pressable>
          )}
          {peopleHidden && (
            <Text style={[styles.muted, { color: t.subtle, paddingVertical: 12 }]}>{ta.attendeesForInvited}</Text>
          )}
          {!peopleHidden && rows.map((r) => (
            <View key={r.user.id} style={styles.personRow}>
              <Pressable onPress={() => openPath(`/profil/${r.user.id}`)} accessibilityRole="link" style={styles.person}>
                <Avatar user={r.user} size={36} />
                <Text numberOfLines={1} style={{ color: t.text, fontSize: 15, fontWeight: "500", flex: 1 }}>
                  {r.user.name}
                </Text>
              </Pressable>
              {/* A groupless event's organizers remove a person from it (OSO-1643), never its creator;
                  else an editor of an invite-only event takes somebody off the list by declining them, as on the web. */}
              {e.can.removeAttendees === true
                ? r.user.id !== me?.id && r.user.id !== e.createdBy?.id && <RemoveAttendeeButton user={r.user} label={tg.removeFromEventOf(r.user.name ?? "")} onPress={() => removeFromEvent(r.user)} />
                : e.can.manageAttendance === true && r.user.id !== me?.id && <RemoveAttendeeButton user={r.user} onPress={() => removeAttendee(r.user)} />}
            </View>
          ))}
          {!peopleHidden && !attendees.isLoading && !attendees.isError && rows.length === 0 && (
            <Text style={[styles.muted, { color: t.subtle, paddingVertical: 12 }]}>{who === "going" ? tm.noSignUpsYet : tm.noInterested}</Text>
          )}
          {!peopleHidden && <PageFooter loading={attendees.isLoading || attendees.isFetchingNextPage} failed={attendees.isError} onRetry={() => attendees.refetch()}>
            {attendees.hasNextPage ? (
              <Pressable onPress={() => attendees.fetchNextPage()} accessibilityRole="button" style={styles.retry}>
                <Text style={{ color: t.primary, fontSize: 15, fontWeight: "500", textAlign: "center" }}>{tc.showMoreItems}</Text>
              </Pressable>
            ) : null}
          </PageFooter>}
          {/* After the list and its "no one yet", so each reads as its own (OSO-1643). */}
          {e.can.removeAttendees === true && <RemovedPeople eventId={id} onOpenProfile={(userId) => openPath(`/profil/${userId}`)} />}
        </Block>}

        <Pressable
          onPress={() => openPath(`/begivenheder/${id}/diskussion`)}
          accessibilityRole="link"
          style={({ pressed }) => [styles.box, styles.discussion, { backgroundColor: pressed ? t.fill : t.card, borderColor: t.cardBorder }]}
        >
          <Text style={{ color: t.text, fontSize: 16, fontWeight: "700", flex: 1 }}>
            {/* "Diskussion (N)", as on the web: N is its posts, not their comments. */}
            {tm.discussion}
            {e.postCount > 0 ? <Text style={{ color: t.muted, fontWeight: "400" }}> ({formatCount(e.postCount, locale)})</Text> : null}
          </Text>
          <Ionicons name="chevron-forward" size={18} color={t.subtle} />
        </Pressable>

        {!e.can.rsvp && e.groups.length > 0 && (
          <JoinGroupsModal open={joinOpen} onClose={() => setJoinOpen(false)} groups={e.groups} onMember={() => void query.refetch()} />
        )}

        <CropModal
          source={crop}
          // 2:1, as the web's event page and sign-up page draw a cover.
          aspect={2}
          square={{ name: e.title }}
          onCancel={() => setCrop(null)}
          onCrop={(file, squareAt) => {
            setCrop(null);
            void saveCover(file, squareAt);
          }}
        />

      </ScrollView>
      )}
      </HidingHeader>
    </Arrive>
  );
}

/** The pin: a still 160 px map (decorative: the address line and "Vis rute" carry the content) and "Vis rute". Tapping the map is "Vis rute". */
function EventPinMap({ point, t }: { point: NonNullable<EventDoc["point"]>; t: Theme }) {
  const tm = useT(m);
  // A phone with no map app for `geo:` (a de-Googled Android): OpenStreetMap in the browser instead.
  const route = () =>
    Linking.openURL(routeHref(point, Platform.OS)).catch(() => Linking.openURL(routeHref(point, "web")).catch(() => {}));
  return (
    <View style={{ marginTop: 10, gap: 8 }}>
      <PinMapStill point={point} onPress={route} style={styles.map} />
      <Pressable onPress={route} accessibilityRole="link" hitSlop={8} style={styles.line}>
        <Ionicons name="navigate-outline" size={18} color={t.muted} />
        <Text style={{ color: t.primary, fontSize: 15, fontWeight: "400" }}>{tm.showRoute}</Text>
      </Pressable>
    </View>
  );
}

function InfoLine({ t, icon, text }: { t: Theme; icon: keyof typeof Ionicons.glyphMap; text: string }) {
  return (
    <View style={styles.line}>
      <Ionicons name={icon} size={18} color={t.muted} />
      <Text style={{ color: t.muted, fontSize: 15, fontWeight: "400", flexShrink: 1 }}>{text}</Text>
    </View>
  );
}

/** "✓ 6": a count's icon and number; the whole sentence ("6 deltagere") for a screen reader. */
function Count({ t, icon, count, label }: { t: Theme; icon: keyof typeof Ionicons.glyphMap; count: number; label: string }) {
  return (
    <View accessible accessibilityLabel={label} style={styles.count}>
      <Ionicons name={icon} size={15} color={t.muted} />
      <Text style={{ color: t.muted, fontSize: 15, fontWeight: "400" }}>{count}</Text>
    </View>
  );
}

function Block({ t, title, action, children }: { t: Theme; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <View style={[styles.box, styles.block, { backgroundColor: t.card, borderColor: t.cardBorder }]}>
      {/* The heading, and the part's edit button at its right (the web's card corner). */}
      <View style={styles.blockHead}>
        <Text accessibilityRole="header" style={{ color: t.text, fontSize: 17, fontWeight: "700", flex: 1 }}>
          {title}
        </Text>
        {action}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  muted: { fontSize: 14, fontWeight: "400", textAlign: "center" },
  retry: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16 },
  pad: { padding: 16, gap: 6 },
  title: { fontSize: 24, fontWeight: "700" },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  blockHead: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 36, marginBottom: 8 },
  map: { height: 160, borderRadius: 12, overflow: "hidden" },
  line: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 10 },
  rsvp: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, minHeight: 46, minWidth: 168, borderRadius: 10, paddingHorizontal: 16 },
  // Wraps: "Bliv medlem for at tilmelde dig" and the counts may not share a line.
  rsvpRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 16 },
  counts: { flexDirection: "row", alignItems: "center", gap: 16 },
  count: { flexDirection: "row", alignItems: "center", gap: 4 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  // A thin line between sections, inset from the edges (the web's dividers), not a grey band.
  // Cards 6 from the screen's edge (CARD_INSET), as on every page.
  page: { paddingVertical: 12, paddingHorizontal: CARD_INSET, gap: 12 },
  // A card, as the web's: its own ground, a thin edge, 16px corners.
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, overflow: "hidden" },
  block: { padding: 16 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  signupPage: { marginTop: 12, padding: 12, borderRadius: 10, gap: 6 },
  chip: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 36, paddingHorizontal: 12, borderRadius: 10 },
  requests: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, paddingHorizontal: 12, borderRadius: 10, marginTop: 10 },
  personRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  person: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 },
  discussion: { flexDirection: "row", alignItems: "center", minHeight: 56, paddingHorizontal: 16 },
});
