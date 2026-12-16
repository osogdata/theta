"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ParticipantPicker } from "@/app/beskeder/ParticipantPicker";
import { firstName, personNameIn, yourselfLabel } from "@/app/beskeder/participants";
import { RejoinCard } from "@/app/beskeder/NewConversation";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { FIELD_LABEL, Field } from "@/components/ui/Field";
import { Textarea } from "@/components/ui/Textarea";
import { cn } from "@/components/ui/cn";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import type { UserSummary } from "@/lib/api/messages";
import { errorText } from "@/lib/errors";
import { useConversations, useMe, useSendInto } from "@/lib/hooks/useConversations";
import { moveDraft, useDraft } from "@/lib/hooks/useDraft";
import { useConversationsWith, useUserMessaging } from "@/lib/hooks/useUserMessaging";
import { useGroupRecipientsQuery } from "@/lib/hooks/useRecipientSearch";
import { useLocale, useT } from "@/lib/i18n/client";
import { recentPeople } from "@/lib/recentPeople";
import { draftWithLink } from "@/lib/shareMessage";
import m from "@/lib/i18n/messages/cPost";
import common from "@/lib/i18n/messages/common";
import compose from "@/lib/i18n/messages/dmsCompose";

/** Offered before anything is typed in the dialog: few enough that it never scrolls. */
const OFFERED = 5;
/** On a phone's page, as Native's list: the recent people `recentPeople` keeps, or every member. */
const OFFERED_ON_PAGE = 12;

/**
 * "Send som besked" (OSO-930, OSO-1311): the post's or group's link to one
 * person or several, in the conversation you have with them or a new one, and
 * the reader stays where they are. As Native's "Send opslag som besked" page: who it is
 * to on top, with the people you would most likely send it to listed under
 * the field before anything is typed, and the message below, the link already
 * in it to be written around or edited.
 *
 * WHO IS OFFERED IS THE RULE: you can only share to someone who can already
 * see the post. The caller passes `members` for a post only its group can
 * see, and the picker then searches — and the list offers — that group's
 * members (OSO-890's scoped search), never anybody else. Otherwise it is the
 * ordinary new-message search, and the list is the people you last wrote to.
 *
 * Choosing that on the client is enough because a link is not access: the
 * post and its preview card are resolved for whoever opens them, so a link
 * that reached the wrong person shows them nothing.
 */
export function SendPostDialog({
  link,
  members,
  kind = "post",
  onClose,
  onSent,
}: {
  link: string;
  members?: { slug: string; name: string };
  /** A group's Del sends the group; the title says so. */
  kind?: "post" | "group";
  onClose: () => void;
  /** "Sendt til Anna": what to tell the reader. */
  onSent: (said: string) => void;
}) {
  const t = useT(m);
  return (
    <Dialog open onClose={onClose} align="top">
      <DialogHeader onClose={onClose}>
        <DialogTitle>{kind === "group" ? t.sendGroupAsMessage : t.sendPostAsMessage}</DialogTitle>
      </DialogHeader>
      <SendPostForm link={link} members={members} onSent={onSent} />
    </Dialog>
  );
}

/**
 * The form itself: the dialog's from `sm` up, and on a phone the page's
 * (`app/beskeder/send`, OSO-1532), each as Native's "Send opslag som besked":
 * one person or several (one conversation with all of them), yourself for a
 * note, the message going into the conversation you have with exactly them
 * — or "Deltag igen" for one you left — and only otherwise a new one. What is
 * written is kept as a draft per link and people, as Native's. On a phone
 * (`page`) nothing has the keyboard as it opens, the recent people (or the
 * group's members) are listed in full, and the message and Send are held at
 * the foot of the screen.
 */
export function SendPostForm({
  link,
  members,
  onSent,
  page = false,
}: {
  link: string;
  members?: { slug: string; name: string };
  /** Who it went to: a name, yourself, or how many when several were picked. */
  onSent: (said: string) => void;
  page?: boolean;
}) {
  const t = useT(m);
  const tc = useT(common);
  const tCompose = useT(compose);
  const toId = useId();
  const offeredId = useId();
  const locale = useLocale();
  const personName = personNameIn(locale);
  const { data: me } = useMe();
  /** You, for a note to yourself — never among a members-only post's group, as Native's. */
  const self: UserSummary | undefined = me && !members ? { id: me.id, name: me.name, avatar: me.avatar, isBot: false, nameVerified: me.verifiedName != null } : undefined;
  const [to, setToState] = useState<UserSummary[]>([]);
  /** The "+" was pressed: the list stays up to pick several in a row, until every chip is gone (Native's). */
  const [adding, setAdding] = useState(false);
  const setTo = (next: UserSummary[]) => {
    setToState(next);
    if (next.length === 0) setAdding(false);
  };
  const [term, setTerm] = useState("");
  const message = useRef<HTMLTextAreaElement>(null);
  const send = useSendInto();
  const { people: offered, loading } = useOffered(members?.slug, me?.id, !!self, page ? OFFERED_ON_PAGE : OFFERED);
  // Nobody offered twice, and you only while nobody else is picked: a note to yourself is with nobody else.
  const pickedIds = new Set(to.map((u) => u.id));
  const listed = offered.filter((u) => !pickedIds.has(u.id) && (u.id !== self?.id || to.length === 0));
  const shown = page ? listed : listed.slice(0, OFFERED);
  const nameOf = (u: UserSummary) => (u.id === self?.id ? yourselfLabel(u, locale) : personName(u));

  /**
   * THE CONVERSATION IT GOES TO, as Native's: with one person, theirs (or your
   * notes); with several, the one with exactly them. One you left is offered
   * back ("Deltag igen") rather than a second beside it. Nothing is sent until
   * that is known: sent meanwhile, it could start a second conversation.
   */
  const sole = to.length === 1 ? to[0] : null;
  const one = useUserMessaging(sole?.id ?? null);
  const several = useConversationsWith(to.length > 1 ? to.map((u) => u.id) : []);
  const answer = sole ? one.data : to.length > 1 && !several.isPlaceholderData ? several.data : undefined;
  const current = answer?.conversationId ?? null;
  const rejoinId = current == null ? (answer?.leftConversationId ?? null) : null;
  // Through retries too: a lookup that failed once and is tried again is not
  // settled, and a Send meanwhile could start a second conversation.
  const lookingUp = sole ? one.isPending : to.length > 1 && (several.isPending || several.isPlaceholderData);
  const toSelf = sole != null && sole.id === self?.id;
  const firstContact = sole != null && !toSelf && one.data != null && one.data.canMessage && current == null && rejoinId == null && one.data.firstMessageIsRequest;

  /**
   * KEPT AS A DRAFT, as Native's: per link and per the people picked, so what
   * was written to Anna never waits for Bo. It follows the picks (`moveDraft`,
   * before the draft is read), and starts as the link and a space — once: a
   * link the reader took out stays out.
   */
  const pickedKey = to
    .map((u) => u.id)
    .sort((a, b) => a - b)
    .join(",");
  const scope = `message:new:del:${link}:${pickedKey}`;
  const lastScope = useRef(scope);
  useLayoutEffect(() => {
    if (lastScope.current !== scope) moveDraft(lastScope.current, scope);
    lastScope.current = scope;
  }, [scope]);
  const draft = useDraft(scope);
  const seeded = useRef(false);
  useEffect(() => {
    if (!draft.hydrated || seeded.current) return;
    seeded.current = true;
    if (!draft.value) draft.setValue(draftWithLink("", link) ?? link);
  }, [draft, link]);
  const text = draft.value;

  const said = () => (to.length > 1 ? t.sentToMany(to.length) : t.sentTo(toSelf ? t.yourself : personName(to[0])));
  const submit = () => {
    if (lookingUp) return;
    // Emptied out: the link alone, as there is nothing else to send.
    const bodyMarkdown = text.trim() || link;
    send.mutate(
      { conversationId: current, recipientUserIds: to.map((u) => u.id), bodyMarkdown },
      {
        onSuccess: () => {
          draft.forget();
          onSent(said());
        },
      },
    );
  };
  // Back into the one you left, what was written added to its draft: in the body, and no
  // message box or Send meanwhile — that conversation is where to write (Native's).
  // Held as it is once pressed, until the conversation opens (or the rejoin fails):
  // the refetch after rejoining would otherwise bring the message box back first.
  const [held, setHeld] = useState<number | null>(null);
  const rejoinShown = rejoinId ?? held;
  const rejoinCard = rejoinShown != null && (
    <RejoinCard
      conversationId={rejoinShown}
      onHold={(on) => setHeld(on ? rejoinShown : null)}
      onRejoined={() => moveDraft(scope, `message:${rejoinShown}`, { append: true })}
    />
  );
  const sendButton = (
    <Button onClick={submit} disabled={to.length === 0 || lookingUp || send.isPending} className={page ? "w-full" : undefined}>
      {sole ? t.sendToName(toSelf ? t.yourself : firstName(personName(sole))) : tc.send}
    </Button>
  );
  const fields = (
    <>
        {/* Visible names above both fields, as on the login page (WCAG 3.3.2): the placeholder is gone after a pick. */}
        <div>
          <label htmlFor={toId} className={FIELD_LABEL}>
            {tCompose.to}
          </label>
          {/* Several may be picked, as Native's. On a phone nothing has the keyboard
              as it opens: the list is there to tap. */}
          <ParticipantPicker
            id={toId}
            value={to}
            onChange={setTo}
            excludeIds={me && !self ? [me.id] : []}
            self={self}
            inGroup={members?.slug}
            onTerm={setTerm}
            autoFocus={!page}
            onAdd={adding ? undefined : () => setAdding(true)}
          />
        </div>
        {/* Who may be picked, said whenever it is narrowed: the rule, not just a heading. */}
        {members && (to.length > 0 || term.trim() || (!loading && offered.length === 0)) && (
          <p className="text-xs text-subtle-foreground">{tCompose.groupMembers(members.name)}</p>
        )}
        {/* Hidden while the picker's own matches are up: one list of people at a time. */}
        {(to.length === 0 || adding) && !term.trim() && (loading || listed.length > 0) && (
          <section aria-labelledby={offeredId}>
            {/* Nearer the names it heads than the field above (proximity). */}
            <h3 id={offeredId} className="pt-2 pb-1 text-xs font-semibold text-subtle-foreground">
              {members ? tCompose.groupMembers(members.name) : t.recentPeople}
            </h3>
            <ul className="-mx-2">
              {/* Loading: the rows' places, so the message box does not move when they come. */}
              {loading &&
                Array.from({ length: page ? OFFERED_ON_PAGE : OFFERED }, (_, i) => (
                  <li key={i} aria-hidden className={cn("flex items-center gap-3 px-2", page ? "py-2" : "py-1.5")}>
                    <span className={cn("shrink-0 rounded-full bg-surface-2", page ? "h-10 w-10" : "h-8 w-8")} />
                    <span className="h-3 w-32 rounded bg-surface-2" />
                  </li>
                ))}
              {shown.map((user) => (
                <li key={user.id}>
                  <button
                    type="button"
                    onClick={() => {
                      // Adding: one more, as Native's — somebody beside you makes it theirs, not a note.
                      setTo(adding ? [...to.filter((u) => u.id !== self?.id), user] : [user]);
                      // The row goes with the list: the message is next. Not on a
                      // phone, where focus would bring the keyboard over the list.
                      if (!page && !adding) requestAnimationFrame(() => message.current?.focus());
                    }}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary",
                      // A phone's rows as Native's: a bigger picture and name, a finger's height.
                      page ? "py-2 text-base" : "py-1.5",
                    )}
                  >
                    <Avatar url={user.avatar?.small ?? null} name={nameOf(user)} size={page ? "md" : "sm"} />
                    <span className="min-w-0 truncate">{nameOf(user)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {/* Said where the message is written, as Native's: the first one is a request. */}
        {firstContact && sole && <p className="text-xs text-subtle-foreground">{tCompose.requestNotice(firstName(personName(sole)))}</p>}
        {rejoinCard}
    </>
  );
  const messageField = (
    <Field label={t.sendMessageLabel} className={page ? undefined : "pt-2"}>
      {(field) => <Textarea {...field} ref={message} value={text} onChange={(e) => draft.setValue(e.target.value)} rows={3} />}
    </Field>
  );
  const error = send.isError && (
    <p role="alert" className="text-sm text-destructive">
      {errorText(send.error, tCompose.sendFailed)}
    </p>
  );

  if (page) {
    return (
      <div className="space-y-2">
        {fields}
        {/* At the foot of the screen, as Native's composer: the message and Send stay
            in reach however long the list. Over the app's dock inside Native. */}
        {!rejoinCard && (
          <div data-bottom-bar className="sticky bottom-0 native:bottom-(--native-dock-space) z-10 -mx-4 space-y-2 border-t border-border bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {messageField}
            {error}
            {sendButton}
          </div>
        )}
      </div>
    );
  }
  return (
    <>
      {/* Not scrolling while a name is typed: the picker's suggestions hang below
          the field, over the footer. Otherwise it scrolls, so at 200% zoom the
          message and Send can still be reached (WCAG 1.4.10). A class, not
          `scroll`: that swaps the element, and the field would lose the caret. */}
      <DialogBody scroll={false} className={cn("space-y-2", !term.trim() && "min-h-0 overflow-y-auto")}>
        {fields}
        {!rejoinCard && messageField}
        {error}
      </DialogBody>
      {!rejoinCard && <DialogFooter>{sendButton}</DialogFooter>}
    </>
  );
}

/**
 * Who to offer before anything is typed: a members-only post's group members,
 * otherwise the people you have one-to-one conversations with, latest first.
 */
function useOffered(groupSlug: string | undefined, selfId: number | undefined, offerSelf: boolean, max: number): { people: UserSummary[]; loading: boolean } {
  const { data: members, isError: membersFailed } = useGroupRecipientsQuery(groupSlug);
  const { data, isError } = useConversations({ enabled: !groupSlug });
  const people = useMemo(() => {
    // Not the group's AI bots: nobody sharing a post means them (as Ny besked's "Vælg alle").
    if (groupSlug) return (members?.items ?? []).filter((u) => u.id !== selfId && !u.isBot);
    // Your notes count as you, in their own place, as Native's list.
    return recentPeople(data?.pages[0]?.items ?? [], offerSelf, max);
  }, [groupSlug, members, data, selfId, offerSelf, max]);
  // A failed list offers nobody rather than loading for ever; the search still works.
  return { people, loading: groupSlug ? members === undefined && !membersFailed : data === undefined && !isError };
}
