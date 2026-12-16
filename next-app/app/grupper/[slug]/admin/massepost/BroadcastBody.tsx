"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { Group } from "@theta/api-client";
import { useGroupSubtree } from "@/lib/hooks/useGroups";
import { useV1Group } from "@/lib/hooks/useGroupPage";
import { useTitle } from "@/lib/hooks/useTitle";
import { createBroadcast, getBroadcast, type Broadcast } from "@/lib/api/broadcasts";
import { Input } from "@/components/ui/Input";
import { BroadcastHistory, broadcastHistoryKey } from "./BroadcastHistory";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/groupsAdmin2";
import { AdminCard } from "@/components/GroupAdminFrame";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { Field } from "@/components/ui/Field";

/**
 * MASSEPOST, ON /api/v1
 *
 * `?ancestor=<ref>` on the one groups collection lists the WHOLE tree below
 * the group (OSO-1452, D14: massepost reaches every level), in one page by
 * contract. The old call took the first 50 and the "send til N grupper"
 * number silently meant "the first 50 that matched", which on a parent with
 * more sub-groups than that is a mass-post that misses people and says it
 * did not.
 *
 * ONE MEMBER COUNT (G1). `displayMemberCount`'s reconciliation of a live and
 * an imported figure is gone: `memberCount` is the number, and `?sort=largest`
 * orders by the same one.
 *
 * THE PROGRESS POLL IS THE SERVER'S TO STOP (§1.10/D12). `meta.pollAfterMs` is
 * present while the fan-out runs and ABSENT once it is terminal, so the client
 * no longer decides when to stop by inspecting `status`.
 *
 * THE IN-FLIGHT BROADCAST IS COMPONENT STATE, THE HISTORY IS NOT (OSO-435).
 * `activeBroadcastId` does not survive a reload, so the sent list below the
 * form is where a broadcast lands once the page has forgotten it — it is
 * invalidated when a send is accepted and again when the poll stops, so the
 * row's counts and status are the ones the progress card ended on.
 */
export function BroadcastBody({ slug }: { slug: string }) {
  const t = useT(m);
  const { data: group, isLoading, isError } = useV1Group(slug);
  const router = useRouter();
  const queryClient = useQueryClient();
  useTitle(group ? t.broadcastTitle(group.name) : undefined);

  // `can.administer` is the route's own predicate; only a group at the top of
  // a tree sends (D14), and only when it has sub-groups, which the document
  // counts for us.
  const canSend = group?.can.administer ?? false;
  const isParent = group?.depth === 1 && (group?.subGroupCount ?? 0) > 0;

  useEffect(() => {
    if (!isLoading && (isError || (group && (!canSend || !isParent)))) {
      router.replace(`/grupper/${slug}`);
    }
  }, [isLoading, isError, group, canSend, isParent, router, slug]);

  // D14 (OSO-1452): every group below, at every level, in one read
  // (`?ancestor=`, never paged), where `?parent=` was the direct children.
  const subtree = useGroupSubtree(slug, { enabled: !!group && canSend && isParent });
  const subGroups = useMemo(() => subtree.data ?? [], [subtree.data]);
  const subGroupsLoading = subtree.isLoading;

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [minMembers, setMinMembers] = useState("");
  const [prefixes, setPrefixes] = useState(""); // comma-separated postcode prefixes
  const [activeBroadcastId, setActiveBroadcastId] = useState<number | null>(null);

  const targets = useMemo(
    () => filterTargets(subGroups, minMembers, prefixes),
    [subGroups, minMembers, prefixes],
  );

  const createMutation = useMutation({
    mutationFn: () =>
      createBroadcast(slug, {
        title: title.trim() || null,
        bodyMarkdown: body.trim(),
        // REQUIRED and intersected server-side against this group's whole
        // tree (D14). The legacy field was optional and meant "everywhere".
        targetGroupIds: targets.map((g) => g.id),
      }),
    onSuccess: (b) => {
      setActiveBroadcastId(b.id);
      setTitle("");
      setBody("");
      queryClient.invalidateQueries({ queryKey: broadcastHistoryKey(slug) });
    },
  });

  const statusQuery = useBroadcastProgress(slug, activeBroadcastId, () =>
    queryClient.invalidateQueries({ queryKey: broadcastHistoryKey(slug) }),
  );

  const fieldId = useId();

  if (isLoading || !group) return null;
  if (!canSend || !isParent) return null;

  const canSubmit = body.trim().length > 0 && targets.length > 0 && !createMutation.isPending;

  return (
    // The form comes with the count of its recipients, so its last line does
    // not change under the reader.
    <AdminCard title={t.broadcast} ready={!subGroupsLoading}>
      <div className="p-4 space-y-4">
        <p className="text-sm text-muted-foreground">{t.broadcastIntro(group.name)}</p>
        {activeBroadcastId && statusQuery.data ? (
          <BroadcastStatus broadcast={statusQuery.data} onNew={() => setActiveBroadcastId(null)} />
        ) : (
          <>
            <Field label={t.titleOptional}>
              {(input) => (
                <Input
                  {...input}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t.titlePlaceholder}
                  className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
                />
              )}
            </Field>

            <Field label={t.message}>
              {(input) => (
                <textarea
                  {...input}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={6}
                  placeholder={t.messagePlaceholder}
                  className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:border-transparent"
                />
              )}
            </Field>

            <fieldset className="rounded-lg border border-border p-3 space-y-3">
              <legend className="px-1 text-xs font-medium text-muted-foreground">{t.narrowRecipients}</legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor={`${fieldId}-min`} className="block text-xs text-muted-foreground mb-1">{t.minMembers}</label>
                  <Input
                    id={`${fieldId}-min`}
                    type="number"
                    min="0"
                    value={minMembers}
                    onChange={(e) => setMinMembers(e.target.value)}
                    placeholder={t.minMembersPlaceholder}
                    className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                  />
                </div>
                <div>
                  <label htmlFor={`${fieldId}-postcodes`} className="block text-xs text-muted-foreground mb-1">{t.postcodes}</label>
                  <Input
                    id={`${fieldId}-postcodes`}
                    value={prefixes}
                    onChange={(e) => setPrefixes(e.target.value)}
                    placeholder={t.postcodesPlaceholder}
                    className="w-full rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                  />
                </div>
              </div>
            </fieldset>

            <div className="flex items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                {subGroupsLoading
                  ? t.loadingSubGroups
                  : t.sendingTo(
                      <span className="font-semibold text-foreground">{targets.length}</span>,
                      subGroups.length,
                    )}
              </p>
              <button
                onClick={() => createMutation.mutate()}
                disabled={!canSubmit || subGroupsLoading}
                className={`rounded-lg bg-primary-solid ${BUTTON_EDGE} px-4 py-2 text-sm font-medium text-primary-solid-foreground hover:bg-primary-solid-hover transition-colors disabled:opacity-50`}
              >
                {createMutation.isPending ? t.sendingEllipsis : t.sendToGroups(targets.length)}
              </button>
            </div>
            {createMutation.isError && (
              <p className="text-sm text-destructive">{t.sendFailed}</p>
            )}
          </>
        )}
      </div>

      <BroadcastHistory slug={slug} onFollow={setActiveBroadcastId} />
    </AdminCard>
  );
}

/**
 * The progress read, conditionally polled.
 *
 * `pollAfterMs` is the whole stop condition: the server drops it once the
 * broadcast is terminal — on the `unchanged` branch as well — so the client
 * neither guesses a cadence nor decides when the job is done. An unchanged
 * tick carries no document, so it resolves to the one already held.
 *
 * `onSettled` fires once per broadcast, on the first tick that carried no
 * `pollAfterMs` — the broadcast is terminal and whatever lists it should read
 * it again. The first tick can already be that one when the fan-out is small.
 */
function useBroadcastProgress(ref: string, broadcastId: number | null, onSettled: () => void) {
  const seen = useRef<{ state: string; broadcast: Broadcast | null } | null>(null);
  const pollAfterMs = useRef<number | null>(null);
  const settledFor = useRef<number | null>(null);

  return useQuery({
    queryKey: ["v1", "broadcast", ref, broadcastId],
    queryFn: async () => {
      const previous = seen.current;
      const result = await getBroadcast(ref, broadcastId!, {
        ...(previous ? { ifChanged: previous.state } : {}),
      });
      pollAfterMs.current = result.pollAfterMs;
      if (result.pollAfterMs === null && settledFor.current !== broadcastId) {
        settledFor.current = broadcastId;
        onSettled();
      }
      if (result.unchanged) return previous?.broadcast ?? null;
      seen.current = { state: result.state ?? "", broadcast: result.data };
      return result.data;
    },
    enabled: broadcastId !== null,
    refetchInterval: () => pollAfterMs.current ?? (false as const),
    refetchIntervalInBackground: false,
    staleTime: 0,
  });
}

function filterTargets(subGroups: Group[], minMembers: string, prefixes: string): Group[] {
  const min = parseInt(minMembers, 10);
  const prefixList = prefixes
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  return subGroups.filter((g) => {
    // ONE count (G1) — the server reconciles the live and the imported figure.
    if (!Number.isNaN(min) && g.memberCount < min) return false;
    if (prefixList.length > 0) {
      const loc = g.baseLocation ?? "";
      const matches = prefixList.some((p) => loc.startsWith(`postnummer:${p}`));
      if (!matches) return false;
    }
    return true;
  });
}

function BroadcastStatus({ broadcast, onNew }: { broadcast: Broadcast; onNew: () => void }) {
  const t = useT(m);
  const done = broadcast.status === "completed";
  const failed = broadcast.status === "failed";
  return (
    <div className="rounded-lg border border-border p-4 space-y-3">
      <div className="flex items-center gap-2">
        {done ? (
          <span className="text-havgroen-500 dark:text-havgroen-300 high-contrast:text-success-muted-foreground">✓</span>
        ) : failed ? (
          <span className="text-destructive">✕</span>
        ) : (
          <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />
        )}
        <p className="text-sm font-medium text-foreground">
          {done ? t.broadcastSent : failed ? t.broadcastFailed : t.sendingBroadcast}
        </p>
      </div>
      <p className="text-sm text-muted-foreground">
        {t.groupsProgress(broadcast.createdCount, broadcast.targetCount)}
      </p>
      <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
        <div
          className={`h-full ${failed ? "bg-red-500" : "bg-violet-500"} transition-all`}
          style={{ width: `${broadcast.targetCount ? (broadcast.createdCount / broadcast.targetCount) * 100 : 0}%` }}
        />
      </div>
      {(done || failed) && (
        <button
          onClick={onNew}
          className="text-sm font-medium text-primary hover:underline"
        >
          {t.newBroadcast}
        </button>
      )}
    </div>
  );
}
