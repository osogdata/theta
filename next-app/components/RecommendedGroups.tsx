"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { components } from "@theta/api-client";
import { errorText } from "@/lib/errors";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useJoinGroup } from "@/lib/hooks/useMembers";
import { ApplicationModal } from "./ApplicationModal";
import { GroupInitial } from "./GroupInitial";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { cn } from "./ui/cn";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/invitations";
import privacy from "@/lib/i18n/messages/cLinkPreview";
import { isJoinHeld, useIsJoinKept } from "@/lib/hooks/useVerification";
import { HeldJoinStatus } from "./VerificationSheet";

type RecommendedGroup = components["schemas"]["RecommendedGroup"];

/**
 * THE GROUPS A PERSONAL LINK RECOMMENDS (OSO-454) — on the link's landing page
 * and on the welcome screen (OSO-974).
 *
 * A RECOMMENDATION IS A SUGGESTION, so the button is the group's ordinary
 * door: `PUT /groups/{ref}/membership`, the call `GroupHeader` makes. Public
 * means Bliv medlem; closed and Skjult mean Ansøg, with the group's questions
 * in the header's own `ApplicationModal`. Nothing here can let anybody past a
 * gate the group page would not.
 *
 * THE STATE IS THE GROUP'S, READ PER ROW (`useV1Group`): what the viewer
 * already is in it decides the control, and after a tap the row changes in
 * place — "Medlem", "Anmodning sendt" — while the list around it stays. A
 * signed-out reader gets the rows without controls: they sign up first.
 */
export function RecommendedGroups({
  groups,
  signedIn,
  tiles = false,
}: {
  groups: readonly RecommendedGroup[];
  signedIn: boolean;
  /** Each group a grey tile of its own, as the personal link's page draws them (2026-12-04). */
  tiles?: boolean;
}) {
  const tp = useT(privacy);
  const label = {
    public_group: tp.publicGroup,
    private_group: tp.privateGroup,
    secret_group: tp.secretGroup,
  } as const;

  return (
    <ul className={tiles ? "flex flex-col gap-1" : "divide-y divide-border"}>
      {groups.map((g) => (
        <li key={g.id} className={tiles ? "flex items-center gap-2 rounded-xl bg-muted py-4 pl-3 pr-4" : "flex items-center gap-3 py-3"}>
          {g.coverImageUrl ? (
            <img src={g.coverImageUrl} alt="" className={cn(tiles ? "size-9" : "w-10 h-10", "rounded-lg object-cover shrink-0")} />
          ) : (
            <GroupInitial id={g.id} name={g.name} className={cn(tiles ? "size-9" : "w-10 h-10", "rounded-lg text-sm font-bold shrink-0")} />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground truncate">{g.name}</p>
            <p className={cn("text-xs", tiles ? "font-light text-subtle-foreground" : "text-muted-foreground")}>{label[g.privacyLevel]}</p>
          </div>
          {signedIn && <GroupAction slug={g.slug} name={g.name} />}
        </li>
      ))}
    </ul>
  );
}

function GroupAction({ slug, name }: { slug: string; name: string }) {
  const t = useT(m);
  const { data: group } = useV1Group(slug);
  const join = useJoinGroup(slug);
  const [asking, setAsking] = useState(false);
  /**
   * THE BUTTON GOES AWAY UNDER THE FOCUS when the join lands — it is replaced
   * by "Medlem" or "Anmodning sendt". So the outcome is said in a live region
   * that is mounted from the start (one mounted WITH its text is not reliably
   * read), and focus moves to the row's state rather than falling to <body>.
   */
  const stateRef = useRef<HTMLDivElement>(null);
  const joined = join.isSuccess;
  useEffect(() => {
    if (joined) stateRef.current?.focus();
  }, [joined]);

  /**
   * `join.data` before the document: the mutation answers with the membership
   * it made while the invalidated group is still on its way back.
   */
  const status = join.data?.status ?? group?.viewerMembership?.status;
  // The server's own rule (`routes/v1/memberships.ts`): only a group that
  // wants approval runs its questions.
  const wantsApproval = !!group && (group.requiresApproval || group.privacyLevel !== "public_group");
  const hasQuestions = wantsApproval && (group?.applicationQuestions.length ?? 0) > 0;
  const send = (answers?: Record<string, string>) =>
    join.mutate(answers, {
      onSuccess: () => setAsking(false),
      onError: (error) => isJoinHeld(error) && setAsking(false),
    });
  // OSO-1577: kept until the person is verified. Said in place of the button, not as an error.
  const freshlyHeld = isJoinHeld(join.error);
  const held = useIsJoinKept(slug) || freshlyHeld;

  const control = !group ? null : status === "active" ? (
    <Link href={`/grupper/${slug}`}>
      <Badge tone="success">{t.member}</Badge>
    </Link>
  ) : status === "pending" ? (
    <Badge tone="warning">{t.requestSent}</Badge>
  ) : held ? (
    <HeldJoinStatus fresh={freshlyHeld} className="max-w-[12rem] text-right text-xs font-medium text-muted-foreground" />
  ) : !group.can.join ? null : ( // banned or expelled: no door to pretend there is
    <Button
      type="button"
      variant={wantsApproval ? "outline" : "primary"}
      disabled={join.isPending}
      aria-label={wantsApproval ? t.applyTo(name) : t.joinGroup(name)}
      onClick={() => {
        if (!hasQuestions) return send();
        join.reset(); // or the last refusal greets an empty form
        setAsking(true);
      }}
    >
      {wantsApproval ? t.apply : t.join}
    </Button>
  );

  return (
    <div
      ref={stateRef}
      tabIndex={-1}
      className="shrink-0 flex flex-col items-end gap-1 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span role="status" className="sr-only">
        {joined ? (status === "active" ? t.joinedGroup(name) : t.requestSentTo(name)) : ""}
      </span>
      {control}
      {join.isError && !asking && !held && (
        <p role="alert" className="text-xs text-destructive">
          {errorText(join.error, t.actionFailed)}
        </p>
      )}
      {asking && group && (
        <ApplicationModal
          questions={group.applicationQuestions}
          onSubmit={send}
          onClose={() => setAsking(false)}
          isPending={join.isPending}
          error={join.isError ? errorText(join.error, t.actionFailed) : null}
        />
      )}
    </div>
  );
}
