"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { errorText } from "@/lib/errors";
import { conversationsKey, useMe, useStartConversation } from "@/lib/hooks/useConversations";
import { thetaApi } from "@/lib/api/theta";
import { useConversationsWith, useUserMessaging, useUsersMessaging } from "@/lib/hooks/useUserMessaging";
import { useRejoinConversation } from "@/lib/hooks/useConversation";
import { usePostParticipants } from "@/lib/hooks/usePostParticipants";
import { renameConversation, type Conversation, type UserSummary } from "@/lib/api/messages";
import { useGroupRecipientsQuery } from "@/lib/hooks/useRecipientSearch";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { shareMessage } from "@/lib/shareMessage";
import { moveDraft } from "@/lib/hooks/useDraft";
import { MessageComposer, type ComposedMessage } from "./MessageComposer";
import { ConversationThread } from "./ConversationThread";
import { MAX_OTHERS, MAX_PARTICIPANTS, ParticipantPicker } from "./ParticipantPicker";
import { firstName, parseRecipientIds, personNameIn } from "./participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dmsCompose";
import inbox from "@/lib/i18n/messages/dms";
import common from "@/lib/i18n/messages/common";
import verificationGate from "@/lib/i18n/messages/verificationGate";
import strangerMessages from "@/lib/i18n/messages/strangerDms";
import { Button } from "@/components/ui/Button";
import { LinkPreview } from "@/components/LinkPreview";
import { NOT_READY_CLASS } from "@/components/ui/notReady";
import { BackLink, BackLinkPlaceholder, stepsBackToGroup } from "@/components/BackLink";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { useKnownGroup } from "@/lib/hooks/useKnownGroup";
import groupsMessages from "@/lib/i18n/messages/groups";
import invite from "@/lib/i18n/messages/dmInvite";
import { Input } from "@/components/ui/Input";
import { useSubmitLock } from "@/lib/hooks/useSubmitLock";
import { AddParticipantsDialog } from "./AddParticipantsDialog";

/**
 * NY BESKED (OSO-1310, OSO-1563): Messenger's compose, in the inbox's middle
 * pane (`MessengerLayout`'s `compose`; the whole screen on a phone). A "Til:"
 * field that takes one person or several, and picking never leaves the screen:
 * one person you have a thread with, or several you have a conversation with
 * exactly, and that conversation is shown in place to write in; otherwise this
 * is the conversation before its first message, created when it is sent
 * (`POST /conversations`). Whatever links here keeps working by its address:
 *
 *   /beskeder/ny              the inbox's "Ny besked": nobody picked yet. A
 *                             group conversation can be started from here
 *                             with a name alone, and its invitation link
 *                             opens at once (OSO-1713, `StartWithLink`)
 *   /beskeder/ny?til-id=7     a profile's "Send besked": to that person — the
 *                             thread you have with them opens at once
 *   /beskeder/ny?til-ids=7,9  these people picked to start with (OSO-1563,
 *                             "Opret ny gruppechat i stedet" from "Tilføj
 *                             deltagere"); opens nothing by itself — a
 *                             conversation with exactly them is shown in place
 *   /beskeder/ny?opslag=5     a post's "Skriv til deltagerne" (OSO-1047)
 *   /beskeder/ny?gruppe=slug  a group's members (OSO-890)
 *
 * "Send som besked" on a phone was `?del=` here; it is a page of its own now
 * (`app/beskeder/send`), and the ny page sends the old address on there.
 *
 * `?til-ids=` is read and written by `parseRecipientIds` / `newConversationWith`
 * (`participants.ts`, so the ⋮ menu can link here without importing this screen).
 */

/**
 * The recipients a profile's "Send besked" (`?til-id=`) or "Opret ny
 * gruppechat i stedet" (`?til-ids=`) arrived with.
 *
 * `?til-id=` REPLACES `?til=`, which carried a username: people are
 * id-addressed (O-21), and ten accounts carry a numeric username equal to a
 * DIFFERENT user's id (O-21a), so resolving a handle here could have prefilled
 * the wrong person. `GET /users/{id}` is the resolution, and `id`, `name` and
 * `avatar` on the profile are the same three fields a `UserSummary` has — the
 * picker takes it as it comes.
 *
 * `resolving` is the half the screen below needs as much as the person: until
 * this answers there is no recipient to look up, and a screen that guesses
 * "nobody, then" draws the wrong thing and takes it back. It runs genuinely
 * cold from the hover card, whose profile key is
 * `["v1", "user", userId, categoryId ?? null]` and so does not warm this one.
 */
function usePrefilledRecipients(userIds: number[]): {
  recipients: UserSummary[];
  resolving: boolean;
} {
  const answers = useQueries({
    queries: userIds.map((userId) => ({
      queryKey: ["v1", "user", userId],
      queryFn: () => thetaApi.user(userId),
      staleTime: 5 * 60 * 1000,
      // A 404 is the answer for a missing, deleted or invisible person (D7).
      retry: retryUnlessRefused,
    })),
  });

  // The full profile response has no `isBot` field (only `UserSummary` does,
  // O-21) — a prefilled recipient is a preview before the conversation
  // exists, so a missing badge here is cosmetic, not a correctness gap. One
  // that could not be found is left out; the rest are still picked.
  //
  // ALL AT ONCE, never one by one as they answer: picked one at a time, the
  // draft would follow each step (`moveDraft` below) and carry what was
  // written to the first person alone into the group's composer. So until
  // every lookup has SETTLED — answered, or failed for good — not merely
  // failed once: `retryUnlessRefused` tries a 5xx or a dropped connection
  // again, and the person it brings back would be picked a step late.
  const resolving = answers.some((a) => !a.isSuccess && !a.isError);
  return {
    recipients: resolving
      ? []
      : answers.flatMap(({ data }) => (data ? [{ id: data.id, name: data.name, avatar: data.avatar, isBot: false, nameVerified: data.verifiedName != null }] : [])),
    resolving,
  };
}

/**
 * A conversation that does not exist yet, in the inbox's middle pane: who it
 * is to at the top (more people can be added, for a group conversation), the
 * room the messages will fill, and the composer. The first message creates it.
 */
export function NewConversation({ search }: { search: string }) {
  const params = new URLSearchParams(search);
  const t = useT(m);
  const ts = useT(strangerMessages);
  const tInbox = useT(inbox);
  const tc = useT(common);
  const tv = useT(verificationGate);
  const personName = personNameIn(useLocale());
  const router = useRouter();
  /** `?til-ids=` is several people picked; `?til-id=` one, whose thread opens at once. */
  const severalPrefilled = params.has("til-ids");
  const prefilled = usePrefilledRecipients(
    // No more than one conversation holds — the picker's own cap — however long the link.
    severalPrefilled ? parseRecipientIds(params.get("til-ids")).slice(0, MAX_OTHERS) : parseRecipientIds(params.get("til-id")).slice(0, 1),
  );
  const [chosen, setChosen] = useState<UserSummary[] | null>(null);
  const start = useStartConversation();
  const queryClient = useQueryClient();

  /**
   * `?opslag=` — a post's "Skriv til deltagerne" (OSO-1047). The SERVER says
   * who: its author and commenters the viewer may write to. They are picked
   * to start with, and the post sits as a card over the composer; it goes out
   * as a link under what is written (`shareMessage`), so the conversation
   * says what it is about. A conversation with exactly them already is opened
   * instead, the link put in its draft (`usePostParticipants`).
   */
  const opslagParam = params.get("opslag");
  const opslag = opslagParam && /^\d+$/.test(opslagParam) ? Number(opslagParam) : null;
  const postLink = opslag != null && typeof window !== "undefined" ? `${window.location.origin}/opslag/${opslag}` : null;
  const fromPost = usePostParticipants(opslag);
  const postConversation = fromPost.data?.conversationId ?? null;
  useEffect(() => {
    if (postConversation != null) router.replace(`/beskeder/${postConversation}`);
  }, [postConversation, router]);

  // Derived, not an effect: the prefilled recipients are whatever the queries
  // have resolved until the user touches the picker, after which their choice wins.
  const recipients = chosen ?? fromPost.data?.users ?? prefilled.recipients;

  /**
   * `?gruppe=` — a group's members (OSO-890). The picker searches that group's
   * members only, "Vælg alle" is offered when the whole group fits in one
   * conversation (`memberCount` counts the viewer), and a thread with EVERY
   * one of them is named after the group (renameable as any other). A few
   * picked members are a side conversation, not the group's chat, and keep
   * their names.
   *
   * Its ids come from the picker's own scoped search, which already leaves out
   * the viewer and every deleted, deactivated or staged account — so "all"
   * never names somebody `POST /conversations` would 404 on. Nor the group's
   * AI bots: nobody tapping "Vælg alle" means them.
   *
   * Scoped only for an ACTIVE MEMBER of a group that loaded. A stale link or
   * an ex-member gets the plain search, not one that 404s on every keystroke.
   */
  const gruppe = params.get("gruppe");
  const { data: groupDoc } = useV1Group(gruppe ?? "");
  const group = groupDoc?.viewerMembership?.status === "active" ? groupDoc : undefined;
  const { data: everyone, error: everyoneFailed } = useGroupRecipientsQuery(
    group?.slug,
    group != null && group.memberCount <= MAX_PARTICIPANTS,
  );
  const pickedIds = new Set(recipients.map((r) => r.id));
  const addable =
    recipients.length < MAX_OTHERS ? (everyone?.items ?? []).filter((u) => !u.isBot && !pickedIds.has(u.id)) : [];
  const pickAll = () => setChosen([...recipients, ...addable].slice(0, MAX_OTHERS));
  const allPicked =
    group != null &&
    group.memberCount <= MAX_PARTICIPANTS &&
    everyone != null &&
    recipients.length > 1 &&
    everyone.items.every((u) => u.isBot || pickedIds.has(u.id));

  /**
   * ONE recipient, so `GET /users/{id}/messaging` can answer. Derived: the
   * lookup follows whoever is the sole recipient right now, and the query key
   * carries the id, so switching person cannot leave the previous person's
   * answer on screen.
   */
  const sole = recipients.length === 1 ? recipients[0] : null;
  const { data: messaging, failureCount } = useUserMessaging(sole?.id ?? null);
  /** The thread these two already have, or null — including "not yet known". */
  const existing = sole ? (messaging?.conversationId ?? null) : null;
  const soleName = sole ? firstName(personName(sole)) : "";
  /** The server's own verdict on `POST /conversations`, before it is sent. */
  const refused = sole != null && messaging != null && !messaging.canMessage;

  /** A note to yourself: the search finds you, and `?til-id=` may name you. */
  const { data: me, isPending: mePending } = useMe();
  const self: UserSummary | undefined =
    me && !group ? { id: me.id, name: me.name, avatar: me.avatar, isBot: false, nameVerified: me.verifiedName != null } : undefined;
  const toSelf = sole != null && me != null && sole.id === me.id;

  /**
   * THE CONVERSATION THAT OPENS AT ONCE (OSO-1310): the one with the person
   * this address was opened for — a profile's "Send besked" — or with
   * yourself, whenever you are the one picked. Never somebody picked HERE
   * (OSO-1563): picking stays on this screen, so a second and a third person
   * can follow, and the conversation you have is shown in place below. Nor
   * `?til-ids=`, which names people to go on picking from.
   */
  const opensAtOnce = (chosen === null && !severalPrefilled) || toSelf ? existing : null;

  /**
   * Several people: the conversation with exactly them — the one the viewer is
   * in, or else the one they left. Never the previous people's answer: kept on
   * screen while the next one is asked, it would offer A and B's conversation
   * to someone now writing to A, B and C.
   */
  const withThem = useConversationsWith(recipients.length > 1 ? recipients.map((r) => r.id) : []);
  const groupAnswer = recipients.length > 1 && !withThem.isPlaceholderData ? (withThem.data ?? null) : null;
  const liveGroup = groupAnswer?.conversationId ?? null;
  const leftGroup = liveGroup == null ? (groupAnswer?.leftConversationId ?? null) : null;
  /** The conversation the message would go to — with one person or several. */
  const current = existing ?? liveGroup;

  /**
   * THE CONVERSATION TO RE-ENTER, FROZEN ONCE "Deltag igen" IS PRESSED. The
   * rejoin invalidates the lookups this is read from, and their fresh answer
   * — no longer left — would swap the card for "Gå til samtale" in the moment
   * before the conversation opens.
   */
  const [rejoining, setRejoining] = useState<number | null>(null);
  const rejoinTarget = rejoining ?? leftGroup ?? (sole ? (messaging?.leftConversationId ?? null) : null);

  /**
   * NOTHING UNTIL WE KNOW WHICH SCREEN THIS IS. `existing` reads null while
   * the lookup is in flight as well as when there is genuinely no thread, so
   * rendering the composer on "not null" put one on screen and swapped it for
   * the thread a moment later. A group conversation must NOT wait on the
   * one-person lookup, which never runs there. `failureCount === 0` rather
   * than `!isError`: a first attempt that failed drops the wait and puts the
   * composer back — not knowing is a reason to stop hiding it.
   */
  const awaitingLookup =
    (chosen === null && prefilled.resolving) ||
    (opslag != null && (fromPost.isPending || postConversation != null)) ||
    (sole != null && mePending) ||
    opensAtOnce != null ||
    (sole != null && messaging === undefined && failureCount === 0) ||
    (recipients.length > 1 &&
      (withThem.data === undefined || withThem.isPlaceholderData) &&
      withThem.failureCount === 0);

  /**
   * FIRST CONTACT, said where the message will be: the server decides it at
   * creation — `usersWithPriorContact()` seats the recipient `pending` rather
   * than `accepted` (backend/src/data/dms.ts, Q19) — so the first message is a
   * request until they say yes (OSO-669, OSO-1310). The messaging route asks
   * the same question (`firstMessageIsRequest`): somebody you share a group
   * chat with is not asked. Shown only where we KNOW, a single recipient it
   * has answered for.
   */
  const firstContact = sole != null && messaging != null && !toSelf && messaging.firstMessageIsRequest;
  /**
   * THE SAME FOR SEVERAL (OSO-1576): a group conversation no longer needs a
   * shared group, and each person in it with no prior contact gets it as a
   * request. One lookup per person picked, the 1:1's own query; named only
   * once each has answered.
   */
  const others = recipients.length > 1 ? recipients.filter((r) => r.id !== me?.id) : [];
  const othersMessaging = useUsersMessaging(others.map((r) => r.id));
  const requestedNames = others
    .filter((_, i) => othersMessaging[i]?.data?.firstMessageIsRequest === true)
    .map((r) => firstName(personName(r)));
  /**
   * A DRAFT PER ADDRESS, as the app's: per post or group, and otherwise per
   * the people PICKED (not `?til-id=`, which the picker can change), so what
   * was written to A never waits in B's composer. Never the old shared
   * `message:new`, which still holds somebody's text.
   */
  const pickedKey = recipients
    .map((r) => r.id)
    .sort((a, b) => a - b)
    .join(",");
  const draftScope = `message:new:${
    opslag != null
      ? `opslag:${opslag}`
      : gruppe
        ? `gruppe:${gruppe}`
        : pickedKey
  }`;
  /**
   * The text follows the address: adding or removing a person moves the draft
   * to the new scope before the composer reads it (a layout effect runs ahead
   * of its hydrating effect). Only between scopes with someone picked, so a
   * stale nobody-picked draft is not pulled into a `?til-id=` composer.
   */
  const pickedScope = useRef<string | null>(null);
  useLayoutEffect(() => {
    // Nobody picked: what was written to the last person stays theirs.
    if (recipients.length === 0) {
      pickedScope.current = null;
      return;
    }
    if (pickedScope.current != null && pickedScope.current !== draftScope) moveDraft(pickedScope.current, draftScope);
    pickedScope.current = draftScope;
  }, [draftScope, recipients.length]);

  useEffect(() => {
    if (opensAtOnce != null) router.replace(`/beskeder/${opensAtOnce}`);
  }, [opensAtOnce, router]);
  const composing =
    rejoinTarget == null && current == null && !refused && !awaitingLookup;
  /**
   * THE CONVERSATION THESE PEOPLE HAVE, SHOWN IN PLACE (OSO-1563), as
   * Messenger's and the app's (OSO-1113): its messages under the "Til:" field
   * and its own composer, so the message is written where it lands. Not with
   * a post to send (`?opslag=`): that goes into the
   * conversation's draft only when the reader says so ("Gå til samtale").
   */
  const inPlace = opslag == null && rejoinTarget == null && !awaitingLookup ? current : null;
  /** Nobody picked on the plain "Ny besked": a named group conversation can start by its link alone. */
  const startWithLink = recipients.length === 0 && opslag == null && !gruppe && !awaitingLookup;

  async function handleSend(composed: ComposedMessage) {
    if (recipients.length === 0) throw new Error(t.pickRecipient);
    try {
      const conversation = await start.mutateAsync({
        recipientUserIds: recipients.map((r) => r.id),
        bodyMarkdown: postLink ? shareMessage(postLink, composed.text) : composed.text,
      });
      // The ordinary rename, so the room says who named it. One that fails
      // (a group name over the 80 a conversation's may have) leaves the
      // thread unnamed, not the message unsent.
      if (allPicked) {
        await renameConversation(conversation.id, group.name).catch(() => {});
        // The create's own refresh ran before the name existed.
        void queryClient.invalidateQueries({ queryKey: conversationsKey });
      }
      router.replace(`/beskeder/${conversation.id}`);
    } catch (e) {
      // The server's own Danish string for its refusals (no shared group, more
      // than 100 people), and its per-field ones ahead of that (OSO-443).
      throw new Error(errorText(e, t.sendFailed));
    }
  }

  return (
    <>
      <div className="shrink-0 bg-surface border-b border-border px-4 py-3 space-y-2">
        <h2 className="sr-only">{t.heading}</h2>
        {/* From a group's card, the way back to that group, at every width; on
            a phone otherwise, where the list is not beside it, back to it. */}
        {gruppe ? (
          <GroupBackLink group={gruppe} />
        ) : (
          <div className="lg:hidden">
            <BackLink href="/beskeder">{tInbox.heading}</BackLink>
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wide text-subtle-foreground">{t.to}</span>
          {addable.length > 0 && (
            <Button variant="ghost" size="sm" className="-my-2" onClick={pickAll}>
              {t.selectAll}
            </Button>
          )}
        </div>
        <ParticipantPicker
          value={recipients}
          onChange={setChosen}
          autoFocus={!params.has("til-id") && !severalPrefilled && opslag == null}
          inGroup={group?.slug}
          self={self}
          browse="everyone"
        />
        {opslag != null && fromPost.isError ? (
          // Nobody to write to, or not allowed to: the server's sentence.
          <p role="alert" className="text-xs text-destructive">
            {errorText(fromPost.error, tc.somethingWentWrong)}
          </p>
        ) : fromPost.data ? (
          <p className="text-xs text-subtle-foreground">
            {t.postParticipants(fromPost.data.total - fromPost.data.users.length)}
          </p>
        ) : group && !everyone && everyoneFailed ? (
          // Why there is no "Vælg alle": the day's allowance of people, say.
          <p role="alert" className="text-xs text-destructive">
            {errorText(everyoneFailed, tc.somethingWentWrong)}
          </p>
        ) : group ? (
          <p className="text-xs text-subtle-foreground">{t.groupMembers(group.name)}</p>
        ) : null}
      </div>

      {inPlace != null ? (
        <div className="flex-1 min-h-0 flex flex-col">
          {/* The caret stays in the "Til:" field, for the next name. */}
          <ConversationThread key={inPlace} conversationId={inPlace} autoFocus={false} />
        </div>
      ) : (
      <>
      {/* The room the messages will fill; what is known about them so far at its foot. The
          "nobody on Theta yet" card sits right under "Til:" instead (Niels, OSO-1713). */}
      <div className={`flex-1 min-h-0 overflow-y-auto px-4 py-3 flex flex-col gap-3 ${startWithLink ? "justify-start" : "justify-end"}`}>
        {startWithLink ? (
          <StartWithLink />
        ) : rejoinTarget != null && (rejoining != null || !awaitingLookup) ? (
          <RejoinCard
            conversationId={rejoinTarget}
            onHold={(held) => setRejoining(held ? rejoinTarget : null)}
          />
        ) : awaitingLookup ? null : current != null ? (
          /* No composer: a second thread with the same people would split the
             conversation in two, and neither half would be the one they
             answer in. */
          <div className="rounded-xl border border-border bg-surface-2 p-4 space-y-2.5">
            <p className="text-sm font-semibold text-foreground">{t.alreadyHaveConversation}</p>
            <Button asChild>
              <Link href={`/beskeder/${current}`}>{t.goToConversation}</Link>
            </Button>
          </div>
        ) : refused ? (
          /* THE SERVER HAS ALREADY SAID NO, on a 200 (`canMessage: false`).
             Reachable from a stale or hand-typed `?til-id=`. */
          <div className="rounded-xl bg-muted p-3.5 space-y-1.5">
            <p className="text-sm font-semibold text-foreground">{t.cantWriteTo(soleName)}</p>
            <p className="text-sm text-muted-foreground">
              {messaging.reason === "recipient_setting" ? ts.refusedBySetting(soleName, messaging.recipientSetting) : t.noSharedGroup}
            </p>
          </div>
        ) : sole != null && messaging?.recipientReadOnly ? (
          /* OSO-1577: they can read it, and not answer until they are verified. */
          <p className="self-center max-w-sm rounded-xl bg-muted px-3.5 py-2.5 text-center text-sm text-muted-foreground">
            {tv.recipientReadOnly(soleName)}
          </p>
        ) : firstContact ? (
          <p className="self-center max-w-sm rounded-xl bg-muted px-3.5 py-2.5 text-center text-sm text-muted-foreground">
            {t.requestNotice(soleName)}
          </p>
        ) : composing && requestedNames.length > 0 ? (
          <p className="self-center max-w-sm rounded-xl bg-muted px-3.5 py-2.5 text-center text-sm text-muted-foreground">
            {t.groupRequestNotice(requestedNames)}
          </p>
        ) : null}
      </div>

      <div className="shrink-0 border-t border-border bg-surface px-4 py-3 space-y-2">
        {/* The post this conversation is about, sent as a link under the text:
            only over the composer that sends it. */}
        {composing && postLink && fromPost.data && <LinkPreview url={postLink} />}
        {rejoinTarget != null || current != null || refused ? null : awaitingLookup ? (
          /* The composer's own height, so nothing jumps when it arrives. */
          <div aria-hidden="true" className={`h-[38px] rounded-[18px] bg-muted ${NOT_READY_CLASS}`} />
        ) : (
          /* No `uploadScope`, so no attachment button: an upload is authorised
             against the conversation it belongs to (§1.11) and there is none
             yet — `POST /conversations` takes no attachments. For a request
             the line under it says when they can come. */
          <>
            <MessageComposer
              draftScope={draftScope}
              onSend={handleSend}
              allowEmpty={postLink != null}
              autoFocus={prefilled.recipients.length > 0}
            />
            {firstContact && <p className="text-xs text-subtle-foreground">{t.attachLater}</p>}
          </>
        )}
      </div>
      </>
      )}
    </>
  );
}

/**
 * A GROUP CONVERSATION WITH NOBODY IN IT YET (OSO-1713, D11): a name is all
 * it takes, and "Tilføj deltagere" opens with its link the moment it exists, which is how
 * a chat from another app moves here. Closing the dialog goes to the
 * conversation. People who pick recipients never meet this: it is only drawn
 * while the "Til:" field is empty.
 */
function StartWithLink() {
  const t = useT(invite);
  const router = useRouter();
  const start = useStartConversation();
  const [name, setName] = useState("");
  const [created, setCreated] = useState<Conversation | null>(null);
  // A double click must not make two conversations: `isPending` is only true a render later.
  const lock = useSubmitLock();
  const trimmed = name.trim();
  return (
    <>
    <form
      className="rounded-xl border border-border bg-surface-2 p-4 space-y-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (start.isPending || created) return;
        // A group conversation with or without a name: `startAsGroup` says so, not the name.
        lock(() =>
          start.mutateAsync(
            { recipientUserIds: [], startAsGroup: true, ...(trimmed ? { name: trimmed } : {}) },
            { onSuccess: setCreated },
          ),
        );
      }}
    >
      <p className="text-sm font-semibold text-foreground">{t.newGroupTitle}</p>
      <p className="text-sm text-muted-foreground">{t.newGroupBody}</p>
      <Input
        value={name}
        onChange={(e) => setName(e.target.value)}
        // The server's bound on a conversation's name.
        maxLength={80}
        placeholder={t.newGroupName}
        aria-label={t.newGroupName}
      />
      {start.isError && (
        <p role="alert" className="text-sm text-destructive">
          {errorText(start.error, t.newGroupFailed)}
        </p>
      )}
      <Button type="submit" disabled={start.isPending || created != null}>
        {start.isPending ? t.newGroupCreating : t.newGroupCreate}
      </Button>
    </form>
    {/* Beside the form, not in it: a button in the dialog must not submit it. */}
    {created && (
      // The link is made at once: a chat started here was started to invite by it.
      <AddParticipantsDialog
        conversation={created}
        linkAtOnce
        closeLabel={t.goToConversation}
        onClose={() => router.replace(`/beskeder/${created.id}`)}
      />
    )}
    </>
  );
}

/**
 * "‹ <gruppe>" for Ny besked opened from a group's card (OSO-890): back to the
 * group, stepping back when that is where the reader came from. The cached
 * group's name (`useKnownGroup`) first, a bar of the same size while it loads.
 */
function GroupBackLink({ group }: { group: string }) {
  const tg = useT(groupsMessages);
  const known = useKnownGroup(group);
  const { data } = useV1Group(group);
  const doc = data ?? known;
  if (!doc) {
    return (
      <BackLinkPlaceholder>
        <span className="w-40" />
      </BackLinkPlaceholder>
    );
  }
  return (
    <BackLink href={`/grupper/${doc.slug}`} group={doc} stepsBackFrom={stepsBackToGroup(doc.slug)}>
      {tg.backToNamed(doc.name)}
    </BackLink>
  );
}

/**
 * A CONVERSATION THE VIEWER LEFT — a 1:1, or one with exactly these people.
 * Still theirs to go back to, rather than a second one beside it.
 */
export function RejoinCard({
  conversationId,
  onHold,
  onRejoined,
}: {
  conversationId: number;
  /** Pressed: the pane holds this card as it is until the conversation opens — or the rejoin fails. */
  onHold: (held: boolean) => void;
  /** Back in, before it opens: "Send som besked" moves what was written into its draft. */
  onRejoined?: () => void;
}) {
  const t = useT(m);
  const router = useRouter();
  const rejoin = useRejoinConversation(conversationId);
  const [failed, setFailed] = useState(false);
  // Held until the pane is gone, not just while the request runs: the button
  // must not light up again in the moment before the conversation opens.
  const [busy, setBusy] = useState(false);
  async function handleRejoin() {
    onHold(true);
    setFailed(false);
    setBusy(true);
    try {
      await rejoin.mutateAsync();
      onRejoined?.();
      router.push(`/beskeder/${conversationId}`);
    } catch {
      setFailed(true);
      setBusy(false);
      onHold(false);
    }
  }
  return (
    <div className="rounded-xl border border-border bg-surface-2 p-4 space-y-2.5">
      <p className="text-sm font-semibold text-foreground">{t.alreadyHaveConversation}</p>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {t.rejoinFailed}
        </p>
      )}
      <Button type="button" onClick={handleRejoin} disabled={busy}>
        {t.returnToConversation}
      </Button>
    </div>
  );
}
