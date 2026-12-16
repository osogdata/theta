"use client";

import { useCallback, useEffect } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/Badge";
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { LoginCard } from "@/components/LoginCard";
import { useGroupJoin } from "@/components/useGroupJoin";
import { memberCountLabel } from "@/lib/counts";
import { NOT_READY_CLASS, READY_TRANSITION_CLASS } from "@/components/ui/notReady";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/cEventMembersOnly";
import mg from "@/lib/i18n/messages/cGroupHeader";
import mp from "@/lib/i18n/messages/cPost";
import auth from "@/lib/i18n/messages/auth";
import eventMessages from "@/lib/i18n/messages/events";
import { HeldJoinStatus } from "@/components/VerificationSheet";

type HostGroup = { id: number; slug: string; name: string };

const JOIN_BUTTON =
  "inline-flex items-center justify-center min-h-11 px-4 rounded-lg text-sm font-semibold whitespace-nowrap bg-primary-solid text-primary-solid-foreground hover:bg-primary-solid-hover forced-colors:border forced-colors:border-[color:ButtonText]";

/**
 * THE MODAL OVER A PRIVATE EVENT A READER MAY NOT SEE — drawn by the event
 * page over a blurred stand-in (the event's details are never sent to them).
 *
 *   signed out     the login card, titled "Log ind" — not "Velkommen tilbage",
 *                  and not an invitation. After login the page reads the event
 *                  again: a member sees it, anyone else gets the join modal.
 *   one group      "Kun for medlemmer af {gruppe}", and its join button.
 *   several        "Kun for medlemmer" and a row per group: membership of any
 *                  one of them shows the event (`eventVisible`).
 *
 * Joining is `useGroupJoin`, the same verdicts and application form as
 * everywhere else. A join that makes the reader a member reads the event again,
 * and the real page takes this one's place.
 */
export function EventMembersOnly({
  eventId,
  groups,
  signedIn,
}: {
  eventId: number;
  groups: HostGroup[];
  signedIn: boolean;
}) {
  const t = useT(m);
  const ta = useT(auth);
  const queryClient = useQueryClient();
  const readAgain = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["v1", "event", eventId] });
  }, [queryClient, eventId]);

  if (!signedIn) {
    return (
      <LoginCard
        heading={ta.signIn}
        onSignedIn={(fullLoad) => (fullLoad ? window.location.reload() : readAgain())}
        brand={
          <p
            aria-hidden
            className="text-5xl text-center mb-6 tracking-tight text-primary forced-colors:text-[color:CanvasText]"
            style={{ fontFamily: "Neureal, var(--font-inter), sans-serif" }}
          >
            Theta{/* i18n-ignore: the product name */}
          </p>
        }
        framed
      />
    );
  }

  const [only] = groups;
  return (
    <div className="bg-surface rounded-2xl border border-border p-6 shadow-xl space-y-4">
      <div className="flex items-center gap-3">
        <span aria-hidden className="w-10 h-10 shrink-0 rounded-full flex items-center justify-center bg-surface-2 border border-border text-foreground">
          {/* The lock says "for members" without colour (achromatopsia). */}
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="11" width="18" height="11" rx="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
        </span>
        <h2 id="event-members-only-title" className="text-lg font-semibold text-foreground">
          {groups.length === 1 && only ? t.titleOne(only.name) : t.titleMany}
        </h2>
      </div>
      {groups.length === 1 && only ? (
        <>
          <p className="text-sm text-muted-foreground">
            {t.bodyOne(
              <Link href={`/grupper/${only.slug}`} className="font-semibold text-foreground underline">
                {only.name}
              </Link>,
            )}
          </p>
          <SingleJoin group={only} onMember={readAgain} />
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t.bodyMany}</p>
          <ul className="space-y-2">
            {groups.map((g) => (
              <li key={g.id}>
                <GroupRow group={g} onMember={readAgain} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * "BLIV MEDLEM FOR AT TILMELDE DIG" on an event the reader can see but not
 * answer (none of its groups theirs): every group behind it, each with its own
 * join button — any one of them will do, and the reader chooses which. The
 * same card as above, as a dialog. Joined, the event is read again and the
 * dialog closes, so the RSVP button is there. The site's standard dialog:
 * title and ✕ in the header, the groups in the body.
 */
export function JoinGroupsDialog({
  eventId,
  groups,
  open,
  onClose,
}: {
  eventId: number;
  groups: HostGroup[];
  open: boolean;
  onClose: () => void;
}) {
  const t = useT(m);
  const te = useT(eventMessages);
  const queryClient = useQueryClient();
  const joined = useCallback(() => {
    onClose();
    void queryClient.invalidateQueries({ queryKey: ["v1", "event", eventId] });
  }, [onClose, queryClient, eventId]);
  return (
    <Dialog open={open} onClose={onClose}>
      <DialogHeader onClose={onClose}>
        <DialogTitle>{te.joinToRsvp}</DialogTitle>
      </DialogHeader>
      <DialogBody className="space-y-4">
        <p className="text-sm text-muted-foreground">{groups.length === 1 ? t.joinBodyOne : t.joinBodyMany}</p>
        <ul className="space-y-2">
          {groups.map((g) => (
            <li key={g.id}>
              <GroupRow group={g} onMember={joined} />
            </li>
          ))}
        </ul>
      </DialogBody>
    </Dialog>
  );
}

/** One group: its picture, name and kind, and its own join button. */
function GroupRow({ group: summary, onMember }: { group: HostGroup; onMember: () => void }) {
  const tg = useT(mg);
  const locale = useLocale();
  const join = useGroupJoin(summary.slug);
  const group = join.group;
  return (
    <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl border border-border bg-surface-2/50">
      {group?.coverImageUrl ? (
        <img src={group.coverSquareUrl2x ?? group.coverImageUrl} alt="" className="w-9 h-9 rounded-lg object-cover shrink-0" />
      ) : (
        <div aria-hidden className="w-9 h-9 rounded-lg shrink-0 bg-primary-muted/50 flex items-center justify-center text-primary [.dark.high-contrast_&]:text-primary-muted-foreground font-bold text-sm">
          {summary.name[0]}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <Link href={`/grupper/${summary.slug}`} className="block text-sm font-semibold text-foreground truncate hover:underline">
          {summary.name}
        </Link>
        {/* The second line arrives with the group document; its box is there
            from the start so nothing moves. */}
        <p className="text-xs text-subtle-foreground h-[1lh]">
          {group && `${tg.privacy(group.privacyLevel) ?? group.privacyLevel} · ${memberCountLabel(group.memberCount, locale)}`}
        </p>
      </div>
      <JoinAction join={join} onMember={onMember} />
    </div>
  );
}

function SingleJoin({ group, onMember }: { group: HostGroup; onMember: () => void }) {
  return <JoinAction join={useGroupJoin(group.slug)} onMember={onMember} />;
}

/** The button, or "Anmodning sendt", or a sentence for someone who may not join. */
function JoinAction({
  join,
  onMember,
}: {
  join: ReturnType<typeof useGroupJoin>;
  onMember: () => void;
}) {
  const tp = useT(mp);
  const { state, joinLabel, pending, start, failure, held, heldFresh, form } = join;

  useEffect(() => {
    if (state === "joined" || state === "member") onMember();
  }, [state, onMember]);

  return (
    <div className="space-y-2">
      {held ? (
        // OSO-1577: kept until verified.
        <HeldJoinStatus fresh={heldFresh} className="text-sm font-medium text-foreground" />
      ) : state === "requested" ? (
        <Badge tone="warning">{tp.requestSent}</Badge>
      ) : state === "refused" ? (
        <p className="text-sm text-muted-foreground">{tp.cantJoinGroup}</p>
      ) : (
        <button
          type="button"
          onClick={start}
          disabled={pending || state !== "join"}
          // Drawn dimmed while the group document is on its way, so the row
          // does not jump when it lands (`NOT_READY_CLASS`).
          className={`${JOIN_BUTTON} ${READY_TRANSITION_CLASS} ${state === "join" ? "" : NOT_READY_CLASS}`}
        >
          {joinLabel}
        </button>
      )}
      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      )}
      {form}
    </div>
  );
}
