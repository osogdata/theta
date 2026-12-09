"use client";

import { useEffect, useId, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { useRouter, useSearchParams } from "next/navigation";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { hiddenPostsQuery, ModerationQueue, moderationQueueQuery, moderationTab } from "@/components/ModerationQueue";
import { WordlistManager, bannedWordsQuery } from "@/components/WordlistManager";
import { getMembership, updateNotifyOnFlags } from "@/lib/api/moderation";
import { useUpdateGroup } from "@/lib/hooks/useGroups";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { retryUnlessRefused } from "@/lib/hooks/queryRetry";
import { Switch } from "@/components/ui/Switch";
import { Segmented } from "@/components/ui/Segmented";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupsAdmin";
import { AdminCard } from "@/components/GroupAdminFrame";

type ModerationMode = "flag_mode" | "approval_mode";
const MODES = ["flag_mode", "approval_mode"] as const satisfies readonly ModerationMode[];

/**
 * INDHOLD & MODERERING, ON /api/v1
 *
 * THE CAPABILITY IS READ, NOT DERIVED. The old page computed
 * `role === "admin" || role === "moderator"` from a legacy membership blob;
 * `group.can.moderate` is the same predicate the routes below enforce, and
 * `current_user_role` is gone from the wire precisely because recomputing it
 * was its only use (D11).
 *
 * A 404 IS THE ANSWER, NOT AN ERROR. A group the viewer may not reach and a
 * group that does not exist are deliberately identical (D7), so a failed read redirects rather
 * than rendering "something went wrong" — which would confirm that a group
 * exists to somebody who may not see it.
 *
 * "Notifikationer ved markeret indhold" MOVED TO THE MEMBERSHIP (§2.14). It is
 * a property of the viewer's own row, not of the group, so it is read from
 * `GET /groups/{ref}/members/{me}` and written with one `PATCH
 * /groups/{ref}/membership` — the same route that owns favourites and the
 * visited stamp. `GET/PUT …/moderation/notify` are gone.
 *
 * NOT EVERY MODERATOR OF THIS GROUP HAS A ROW IN IT — and this page read and
 * wrote one unconditionally. `can.moderate` is true for a class that holds
 * no membership here: an INHERITED PARENT-GROUP ADMIN, newly admitted by this
 * batch. (Platform staff were the other such class until OSO-517 made a site
 * admin an ordinary user in groups they hold no role in.) For them
 * `GET /groups/{ref}/members/{me}` is a 404 and `PATCH
 * /groups/{ref}/membership` is a 404 as well — its UPDATE carries `status =
 * 'active'` in the WHERE clause, so "an inherited parent admin with no row of
 * their own" is named in the route's own description as getting one. The
 * switch therefore sat at "off", flipping it did nothing, and neither
 * direction said a word.
 *
 * `viewerMembership` answers the first case: `null` means no row. It does NOT
 * answer the second — `currentUserMembership` SYNTHESISES `{active, admin}`
 * for a parent admin — so the 404 from the read is treated as the answer it
 * is ("you have no row here") rather than as a failure, and the setting
 * explains itself instead of pretending to work. `viewerMembership.isInherited`
 * would let the read be skipped outright; it is asked for in this pass's
 * `orchestratorDiffs`.
 */
export function ModerationBody({ slug }: { slug: string }) {
  const t = useT(m);
  const notifyId = useId();
  const { data: group, isLoading, isError } = useV1Group(slug);
  const { data: me } = useMe();
  const router = useRouter();
  const queryClient = useQueryClient();
  useTitle(group ? t.moderationTitle(group.name) : undefined);

  const canModerate = group?.can.moderate ?? false;

  // ONE WAIT FOR THE QUEUE AND THE WORD LIST (2026-10-23): they used to come
  // each with a loader of its own, one under the other, and push each other
  // down as they came. The same reads they make, so they find them done.
  const fane = useSearchParams()?.get("fane");
  // The Skjult tab reads the hidden posts, not the flags (see `hiddenPostsQuery`).
  const tab = moderationTab(fane);
  const queue = useInfiniteQuery({
    ...moderationQueueQuery(slug, tab),
    enabled: canModerate && tab !== "post_hidden",
  });
  const hidden = useInfiniteQuery({
    ...hiddenPostsQuery(slug),
    enabled: canModerate && tab === "post_hidden",
  });
  const words = useInfiniteQuery({ ...bannedWordsQuery(slug), enabled: canModerate });

  useEffect(() => {
    if (!isLoading && (isError || (group && !canModerate))) {
      router.replace(`/grupper/${slug}`);
    }
  }, [isLoading, isError, group, canModerate, router, slug]);

  // The group's own save: its answer written straight into the cache the page
  // renders from, and in the one queue of this group's writes, so a change
  // made before the last one answered still lands last.
  const moderationModeMutation = useUpdateGroup(slug);
  // The mode an admin picked, asked about before it is saved (as in the app).
  const [confirming, setConfirming] = useState<ModerationMode | null>(null);

  // The representation's own answer to "do I hold a row here at all".
  const mayHaveOwnRow = group?.viewerMembership != null;

  const membershipQuery = useQuery({
    queryKey: ["v1", "membership", slug, me?.id],
    queryFn: () => getMembership(slug, me!.id),
    enabled: !!me && canModerate && mayHaveOwnRow,
    // A 404 here is a real answer (D7), not a blip: retrying it is retrying a
    // correct response.
    retry: retryUnlessRefused,
  });

  const notifyOnFlagsMutation = useMutation({
    mutationFn: (enabled: boolean) => updateNotifyOnFlags(slug, enabled),
    onSuccess: (membership) =>
      queryClient.setQueryData(["v1", "membership", slug, me?.id], membership),
  });

  if (isLoading || !group) return null;
  if (!canModerate) return null;

  // The choice is shown the moment it is made; the PATCH's answer replaces it.
  const moderationMode =
    (moderationModeMutation.isPending ? moderationModeMutation.variables.moderationMode : undefined) ??
    group.moderationMode;
  const modeText = {
    flag_mode: { label: t.flagMode, help: t.flagModeHelp },
    approval_mode: { label: t.approvalMode, help: t.approvalModeHelp },
  } satisfies Record<ModerationMode, { label: string; help: string }>;

  /** Moderating this group without belonging to it. */
  const hasOwnRow =
    mayHaveOwnRow && !isThetaError(membershipQuery.error, "notFound");
  /**
   * FALLS BACK TO THE COLUMN'S DEFAULT, WHICH IS NOW TRUE (drizzle/0036).
   *
   * While the membership query is in flight — or when it errored — this is the
   * only answer available, and `false` was the wrong one: it drew the switch
   * OFF for a moderator who is in fact being paged, and clicking it sent a
   * `true` that changed nothing while reading as "I just turned this on".
   */
  const notifyOnFlags = membershipQuery.data?.notifyOnFlags ?? true;

  return (
    <AdminCard title={t.moderationHeading} ready={!queue.isLoading && !hidden.isLoading && !words.isLoading}>
      <div className="divide-y divide-border">
        {/* OSO-1419: the two modes side by side, each with what it does, so
            an admin can tell them apart before choosing. Changing it is an
            ADMIN act (`can.administer`, the split the routes make); a
            moderator reads which one is on. */}
        <div className="p-4">
          <p className="text-sm font-medium text-foreground">
            {t.moderationMode}
          </p>
          {group.can.administer ? (
            <Segmented
              radio
              wrap
              label={t.moderationMode}
              className="mt-2"
              options={MODES.map((mode) => ({ value: mode, label: modeText[mode].label }))}
              value={moderationMode}
              onChange={(mode) => {
                if (mode !== moderationMode) setConfirming(mode);
              }}
            />
          ) : (
            <p className="mt-1 text-sm text-foreground">{modeText[moderationMode].label}</p>
          )}
          <ul className="mt-2 space-y-1">
            {MODES.map((mode) => (
              <li key={mode} className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{modeText[mode].label}:</span>{" "}
                {modeText[mode].help}
              </li>
            ))}
          </ul>
          {moderationModeMutation.isError && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {t.moderationModeFailed}
            </p>
          )}
          <ConfirmDialog
            open={confirming !== null}
            title={confirming ? t.switchToTitle(modeText[confirming].label) : ""}
            description={confirming ? modeText[confirming].help : undefined}
            confirmLabel={t.switchTo}
            variant="primary"
            onConfirm={() => {
              if (confirming) moderationModeMutation.mutate({ moderationMode: confirming });
              setConfirming(null);
            }}
            onCancel={() => setConfirming(null)}
          />
        </div>

        <div className="p-4">
          <div className="flex items-center justify-between">
            <div>
              {/* Tied to the switch only when it is drawn: without a membership there is none. */}
              <label htmlFor={hasOwnRow ? notifyId : undefined} className="text-sm font-medium text-foreground">
                {t.notifyOnFlags}
              </label>
              <p id={`${notifyId}-help`} className="text-xs text-muted-foreground mt-0.5">
                {hasOwnRow
                  ? t.notifyOnFlagsHelp
                  : t.notifyOnFlagsNoMembership}
              </p>
            </div>
            {hasOwnRow && (
              <Switch
                id={notifyId}
                aria-describedby={`${notifyId}-help`}
                checked={notifyOnFlags}
                onChange={() => notifyOnFlagsMutation.mutate(!notifyOnFlags)}
                disabled={notifyOnFlagsMutation.isPending || membershipQuery.isLoading}
              />
            )}
          </div>
          {notifyOnFlagsMutation.isError && (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {t.settingSaveFailed}
            </p>
          )}
        </div>

        <div className="divide-y divide-border">
          <div>
            {/* The slug IS the address (D8) — no id to resolve on the way in. */}
            <ModerationQueue groupRef={slug} />
          </div>

          <div className="p-4">
            <h2 className="text-sm font-medium text-foreground mb-3">{t.wordlist}</h2>
            <WordlistManager groupRef={slug} />
          </div>
        </div>
      </div>
    </AdminCard>
  );
}
