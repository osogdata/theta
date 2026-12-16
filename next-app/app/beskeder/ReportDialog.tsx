"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { isThetaError } from "@theta/api-client";
import { errorText } from "@/lib/errors";
import { getReportTargets, type GroupSummary } from "@/lib/api/messages";
import { useReportSender } from "@/lib/hooks/useMessageRequests";
import { retryUnlessNotFound } from "@/lib/hooks/useConversation";
import { personNameIn } from "./participants";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/dmsReport";
import mc from "@/lib/i18n/messages/common";
import { SharedGroupChip } from "./SharedGroupChip";
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { BUTTON_EDGE } from "@/components/ui/forcedColors";
import { Checkbox } from "@/components/ui/Checkbox";
import { usePageOrDialog } from "@/lib/hooks/usePageOrDialog";
import type { IllegalContentCategory } from "@/lib/api/contentReports";
import { IllegalCategoryChoice, illegalReportReady, ReportRouteChoice, type ReportRoute } from "@/components/IllegalReportFields";
import illegal from "@/lib/i18n/messages/illegalReport";

/**
 * "Anmeld" — reachable from a message request and from an open
 * conversation.
 *
 * The report goes to the admins of ONE group the two of you share, chosen here.
 * The server re-validates that choice against the current memberships, so this
 * picker is a convenience, never the authorisation. With no shared group it
 * goes to Theta's staff (`toStaff`, OSO-1341), sent without a group.
 *
 * `can.report` is that authorisation, and it carries the route's refusals (no
 * duplicate, and the evidence rule), so the submit button it draws is never a
 * button on a request that always 422s.
 *
 * WHERE A GROUP IS SHARED IT STARTS WITH ONE CHOICE (OSO-1594): "Bryder
 * gruppens regler", to that group's admins as above, or "Ulovligt indhold",
 * to Theta with one of six categories and no group. With no shared group
 * there is only Theta, so no choice, and one of the categories must be picked
 * (OSO-1615). "Blokér afsenderen og skjul samtalen" is on every route.
 *
 * THE TWO ARE TWO REPORTS, one each (`can.report`, `can.reportIllegal`): one
 * already filed is said, and the other is the form, with no choice left.
 */
export interface ReportPersonProps {
  conversationId: number;
  /** Absent defaults, server-side, to who the request is from: `addedBy`. */
  userId?: number;
  /** Pre-tick "block and hide" when opened from a request, not from a thread. */
  defaultBlock: boolean;
  onClose: () => void;
  onReported?: (result: { blocked: boolean; declined: boolean }) => void;
}

/**
 * The form, in whichever frame it is drawn: `frame` gets its fields and its
 * one button, and puts them in a dialog's body and footer or on the Anmeld
 * page (OSO-1532) — one copy of the form for both.
 */
export function ReportPersonForm({
  conversationId,
  userId,
  defaultBlock,
  onClose,
  onReported,
  frame,
}: ReportPersonProps & { frame: (body: ReactNode, footer: ReactNode) => ReactNode }) {
  const t = useT(m);
  const tc = useT(mc);
  const personName = personNameIn(useLocale());
  const [groupId, setGroupId] = useState<GroupSummary["id"] | null>(null);
  const ti = useT(illegal);
  const [route, setRoute] = useState<ReportRoute | null>(null);
  const [pickedCategory, setCategory] = useState<IllegalContentCategory | null>(null);
  const [reason, setReason] = useState("");
  const [block, setBlock] = useState(defaultBlock);
  const [error, setError] = useState<string | null>(null);

  const { data, isLoading, isError, error: targetsError } = useQuery({
    queryKey: ["v1", "report-targets", conversationId, userId ?? null],
    queryFn: () => getReportTargets(conversationId, userId),
    staleTime: 60 * 1000,
    // A 404 here is the D7 answer — the other account is gone, or your seat
    // is — and it will never become anything else. (No shared group is not a
    // 404: since OSO-1341 that report goes to Theta.)
    // Retrying it is retrying a correct answer, and then telling the user to
    // "Prøv igen" against it is an instruction that cannot succeed.
    retry: retryUnlessNotFound,
  });

  const report = useReportSender(conversationId);

  const target = data?.user;
  const groups = data?.groups ?? [];
  const toStaff = data?.toStaff === true;
  const targetName = target ? personName(target) : null;
  const reportedPlain = data?.alreadyReported === true;
  // `=== true`: a server from before the fields (a rolling deploy) offers the report as it was.
  const reportedIllegal = data?.alreadyReportedIllegal === true;
  const canPlain = data?.can.report === true;
  const canIllegal = data?.can.reportIllegal === true;
  // Both routes are used, or the only one this form has with no shared group.
  const alreadyReported = reportedIllegal && (reportedPlain || toStaff);
  // Nothing filed on a route still closed: they wrote nothing in a thread you
  // opened (the evidence rule), so say that rather than a dead button.
  const nothingToReport = !!data && !alreadyReported && !canPlain && !canIllegal;
  // One route: it is the form, and there is no choice to make. With no shared
  // group that is the one with a category (OSO-1615); without one only against
  // a server from before the categories.
  const only: ReportRoute | null = !toStaff && canPlain && canIllegal ? null : canIllegal ? "illegal" : "rules";

  // Auto-select when there is nothing to choose between. Derived rather than
  // pushed into state by an effect, so the picker has a valid value on the very
  // first render after the targets load.
  const selectedGroupId =
    groupId ?? (groups.length === 1 ? groups[0].id : null);

  const chosen = only ?? route;
  // Theta reads it: there is no shared group, or it is reported as illegal.
  const toTheta = toStaff || chosen === "illegal";
  // A category picked before going back to "Bryder gruppens regler" is not sent.
  const category = chosen === "illegal" ? pickedCategory : null;
  const ready =
    chosen !== null &&
    (toTheta || selectedGroupId !== null) &&
    (chosen === "rules" || illegalReportReady(category, reason));

  async function handleSubmit() {
    if (!target || !ready) return;
    setError(null);
    try {
      const result = await report.mutateAsync({
        userId: target.id,
        groupId: toTheta ? null : selectedGroupId,
        reason: reason.trim() || undefined,
        block,
        ...(category ? { category } : {}),
      });
      onReported?.({ blocked: result.blocked, declined: result.declined });
      onClose();
    } catch (e) {
      // One error shape: the server's own Danish message when it has one —
      // its per-field ones first, where it sent them (OSO-443).
      setError(errorText(e, t.sendFailed));
    }
  }

  return frame(
    <>
      {isLoading && (
        <p className="text-sm text-subtle-foreground py-4">
          {t.fetching}
        </p>
      )}

      {isError && !isLoading && (
        <p
          className={`text-sm py-4 ${
            isThetaError(targetsError, "notFound")
              ? "text-subtle-foreground"
              : "text-destructive"
          }`}
        >
          {isThetaError(targetsError, "notFound")
            ? t.gone
            : t.prepareFailed}
        </p>
      )}

      {alreadyReported && (
        <p className="text-sm text-foreground py-4">
          {t.alreadyReported(targetName)}
        </p>
      )}

      {nothingToReport && (
        <p className="text-sm text-foreground py-4">
          {t.nothingToReport(targetName)}
        </p>
      )}

      {data && !alreadyReported && !nothingToReport && (
        <div className="space-y-4">
          <p className="text-sm text-foreground">
            {t.aboutToReport(
              <strong className="font-semibold text-foreground">
                {targetName ?? t.thePerson}
              </strong>,
            )}
          </p>

          {/* One report is filed already: said, with who has it, and the other is what is left. */}
          {reportedPlain && <p className="text-sm text-muted-foreground">{toStaff ? ti.dmReportedStaff : ti.dmReportedAdmins}</p>}
          {reportedIllegal && <p className="text-sm text-muted-foreground">{ti.dmReportedIllegal}</p>}

          {!toStaff && only === null && <ReportRouteChoice value={route} onChange={setRoute} rulesHint={ti.routeRulesHintDm} />}

          {toStaff && (
            <div>
              <p className="text-sm font-medium text-foreground">{t.sendToStaff}</p>
              <p className="text-xs text-subtle-foreground mt-1">{t.staffNote}</p>
            </div>
          )}

          {chosen === "illegal" && <IllegalCategoryChoice value={pickedCategory} onChange={setCategory} />}

          {!toStaff && chosen === "rules" && (
            <div>
              <label
                htmlFor="dm-report-group"
                className="block text-sm font-medium text-foreground mb-1"
              >
                {t.sendTo}
              </label>
              <select
                id="dm-report-group"
                value={selectedGroupId ?? ""}
                onChange={(e) =>
                  setGroupId(
                    groups.find((g) => String(g.id) === e.target.value)?.id ??
                      null
                  )
                }
                className="w-full px-4 py-2.5 text-sm bg-surface border border-border rounded-xl text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
              >
                <option value="">{t.chooseGroup}</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
              <div className="flex flex-wrap items-center gap-1.5 mt-2">
                {groups.map((group) => (
                  <SharedGroupChip key={group.id} group={group} />
                ))}
              </div>
            </div>
          )}

          <div>
            <label
              htmlFor="dm-report-reason"
              className="block text-sm font-medium text-foreground mb-1"
            >
              {category === "other" ? ti.moreRequired : t.reason}
            </label>
            <textarea
              id="dm-report-reason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={category === "other" ? undefined : t.reasonPlaceholder}
              aria-required={category === "other"}
              className="w-full px-4 py-2.5 text-sm bg-surface border border-border rounded-xl text-foreground placeholder:text-subtle-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
            />
          </div>

          <Checkbox
            checked={block}
            onChange={(e) => setBlock(e.target.checked)}
            label={t.blockAndHide}
          />

          {chosen !== null && (
            <p className="text-xs text-subtle-foreground">
              {toTheta ? t.staffSee(targetName) : t.adminsSee(targetName)}
            </p>
          )}

          {error && (
            <p className="text-xs text-destructive">{error}</p>
          )}
        </div>
      )}
    </>,
    // Closing is the ✕ in the header, as in every dialog with a title;
    // "Luk" stays where there is nothing left to do but close.
    alreadyReported || nothingToReport ? (
      <button
        type="button"
        onClick={onClose}
        className="px-4 py-2 text-sm font-medium text-foreground bg-muted rounded-xl hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
      >
        {tc.close}
      </button>
    ) : (
      <button
        type="button"
        onClick={handleSubmit}
        disabled={!data || !ready || report.isPending}
        className={`px-4 py-2 text-sm font-medium text-primary-solid-foreground bg-primary-solid ${BUTTON_EDGE} rounded-xl hover:bg-primary-solid-hover transition-colors disabled:opacity-50`}
      >
        {report.isPending ? t.sending : t.send}
      </button>
    ),
  );
}

/** "Anmeld" as a dialog, from `sm` up. */
export function ReportDialog(props: ReportPersonProps) {
  const t = useT(m);
  return (
    <ReportPersonForm
      {...props}
      frame={(body, footer) => (
        <Dialog open onClose={props.onClose} align="top">
          <DialogHeader onClose={props.onClose}>
            <DialogTitle>{t.title}</DialogTitle>
          </DialogHeader>
          <DialogBody>{body}</DialogBody>
          <DialogFooter>{footer}</DialogFooter>
        </Dialog>
      )}
    />
  );
}

/** The Anmeld page's address for reporting somebody in a conversation. */
export function reportPersonHref({ conversationId, userId, defaultBlock }: Omit<ReportPersonProps, "onClose" | "onReported">) {
  return `/anmeld?samtale=${conversationId}${userId != null ? `&person=${userId}` : ""}${defaultBlock ? "&bloker=1" : ""}`;
}

/**
 * "Anmeld" in a conversation: `start` opens the dialog, or on a phone the
 * Anmeld page (OSO-1532); `dialog` is where the caller draws it. A phone that
 * reported with "block" ticked lands in the inbox, which is where `onReported`
 * sends a reader who blocked from the dialog too.
 */
export function useReportPerson({
  conversationId,
  defaultBlock,
  onReported,
}: Omit<ReportPersonProps, "onClose" | "userId" | "conversationId"> & { conversationId: number | null | undefined }) {
  const report = usePageOrDialog((userId: number | undefined) =>
    reportPersonHref({ conversationId: conversationId!, userId, defaultBlock }),
  );
  const start = (userId?: number) => {
    if (conversationId != null) report.start(userId);
  };
  const dialog =
    report.open && conversationId != null ? (
      <ReportDialog
        conversationId={conversationId}
        userId={report.open.value}
        defaultBlock={defaultBlock}
        onClose={report.close}
        onReported={onReported}
      />
    ) : null;
  return { start, dialog };
}
