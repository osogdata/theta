"use client";

import { Fragment, useState } from "react";
import { AdminCallsLoading } from "@/components/AdminSection";
import { PHONE_HIDDEN_TITLE } from "@/components/SectionPageTitle";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { LoadGate } from "@/components/ui/Loading";
import { PageHeader } from "@/components/ui/PageHeader";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG } from "@/lib/i18n/core";
import am from "@/lib/i18n/messages/admin";
import m from "./messages";
import { useAdminCalls, type AdminCall, type AdminCallSeat } from "./useAdminCalls";

type T = (typeof m)["da"];

/**
 * `/admin/opkald`: the newest calls, each opening to its participants with
 * what their client measured, how it went in their words, and the call's
 * event log (codes only, 1.0.14). For diagnosing a failed call afterwards.
 * A participant is "Deltager 2", never a name or an id (OSO-2335).
 */
export default function AdminCallsPage() {
  const t = useT(m);
  const ta = useT(am);
  useTitle(t.pageTitle);
  const { data: me, isLoading } = useMe();
  const calls = useAdminCalls();

  if (isLoading) return <AdminCallsLoading />;
  if (!me?.can.administerSite) {
    return (
      <div className="min-h-screen bg-ground flex items-center justify-center">
        <p className="text-muted-foreground">{t.noAccess}</p>
      </div>
    );
  }
  const rows = calls.data?.pages.flatMap((p) => p.calls) ?? [];
  return (
    <div className="pb-6">
      <PageHeader title={ta.navCalls} as="h2" className={PHONE_HIDDEN_TITLE} />
      <p className="text-sm text-muted-foreground mb-4">{t.intro}</p>
      <LoadGate ready={!calls.isPending}>
        {() =>
          calls.isError ? (
            <p className="text-sm text-destructive" role="alert">
              {t.loadFailed}
            </p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t.empty}</p>
          ) : (
            <>
              <Card className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">{t.colTime}</th>
                      <th scope="col" className="px-3 py-2 font-medium">{t.colKind}</th>
                      <th scope="col" className="px-3 py-2 font-medium">{t.colMedia}</th>
                      <th scope="col" className="px-3 py-2 font-medium">{t.colState}</th>
                      <th scope="col" className="px-3 py-2 font-medium">{t.colDuration}</th>
                      <th scope="col" className="px-3 py-2">
                        <span className="sr-only">{t.showSeats}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((c) => (
                      <CallRow key={c.id} call={c} t={t} />
                    ))}
                  </tbody>
                </table>
              </Card>
              {calls.hasNextPage && (
                <div className="mt-4">
                  <Button variant="outline" onClick={() => void calls.fetchNextPage()} disabled={calls.isFetchingNextPage}>
                    {t.more}
                  </Button>
                </div>
              )}
            </>
          )
        }
      </LoadGate>
    </div>
  );
}

/** "4:05" or "1:02:03"; the time from the answer (or the start) to the end. */
function duration(c: AdminCall): string | null {
  if (!c.endedAt) return null;
  const from = new Date(c.answeredAt ?? c.createdAt).getTime();
  const s = Math.max(0, Math.round((new Date(c.endedAt).getTime() - from) / 1000));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return hh > 0 ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

function CallRow({ call, t }: { call: AdminCall; t: T }) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const detailsId = `call-${call.id}-seats`;
  const when = new Date(call.createdAt).toLocaleString(INTL_TAG[locale], {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  return (
    <Fragment>
      <tr className="border-t border-border align-top">
        <td className="px-3 py-2 whitespace-nowrap">{when}</td>
        <td className="px-3 py-2">{call.kind === "group" ? t.group : t.direct}</td>
        <td className="px-3 py-2">{call.media === "video" ? t.video : t.audio}</td>
        <td className="px-3 py-2 font-mono text-xs">
          {call.state}
          {call.endReason ? ` / ${call.endReason}` : ""}
        </td>
        <td className="px-3 py-2 font-mono text-xs">{duration(call) ?? "–"}</td>
        <td className="px-3 py-2 text-right">
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? t.hideSeats : t.showSeats}
          </Button>
        </td>
      </tr>
      {open && (
        <tr id={detailsId}>
          <td colSpan={6} className="px-3 pb-4">
            <div className="space-y-3">
              {call.participants.map((p) => (
                <Seat key={p.seat} seat={p} t={t} />
              ))}
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

const num = (v: number | null | undefined, unit: string) => (v == null ? "–" : `${Math.round(v * 10) / 10}${unit}`);

function Seat({ seat, t }: { seat: AdminCallSeat; t: T }) {
  const s = seat.stats;
  const f = seat.feedback;
  return (
    <section className="rounded-card border border-border p-3" aria-label={t.seat(seat.seat)}>
      <h4 className="font-semibold text-foreground">
        {t.seat(seat.seat)} <span className="font-mono text-xs text-muted-foreground">{seat.state}</span>
      </h4>
      <p className="text-xs text-muted-foreground font-mono">
        {t.joined}: {seat.joinedAt ?? "–"} · {t.left}: {seat.leftAt ?? "–"}
      </p>

      <h5 className="mt-2 text-xs font-medium text-muted-foreground">{t.stats}</h5>
      {s ? (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 text-xs font-mono">
          <dt>{t.rtt}</dt>
          <dd>
            {num(s.rttMsP50, " ms")} / {num(s.rttMsP95, " ms")}
          </dd>
          <dt>{t.jitter}</dt>
          <dd>{num(s.jitterMsP95, " ms")}</dd>
          <dt>{t.loss}</dt>
          <dd>
            {num(s.lossInPct, " %")} / {num(s.lossOutPct, " %")}
          </dd>
          <dt>{t.candidate}</dt>
          <dd>{s.candidate ?? "–"}</dd>
          <dt>{t.app}</dt>
          <dd>
            {s.platform} {s.appVersion ?? ""}
          </dd>
          <dt>{t.endCause}</dt>
          <dd>{s.endCause ?? "–"}</dd>
        </dl>
      ) : (
        <p className="text-xs text-muted-foreground">{t.noStats}</p>
      )}

      <h5 className="mt-2 text-xs font-medium text-muted-foreground">{t.feedback}</h5>
      {f ? (
        <p className="text-sm">
          <strong>{f.rating === "good" ? t.good : t.bad}</strong>
          {f.reasons.length > 0 && <span className="font-mono text-xs"> ({f.reasons.join(", ")})</span>}
          {f.comment && <span className="block whitespace-pre-wrap">{f.comment}</span>}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{t.noFeedback}</p>
      )}

      {s?.log && s.log.length > 0 ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">{t.log(s.log.length)}</summary>
          <pre className="mt-1 max-h-80 overflow-auto rounded bg-muted p-2 text-xs leading-5">
            {s.log.map((e) => `${String(e.t).padStart(7)} ${e.ev}${e.d ? ` ${e.d}` : ""}`).join("\n")}
          </pre>
        </details>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">{t.noLog}</p>
      )}
    </section>
  );
}
