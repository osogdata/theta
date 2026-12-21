"use client";

import { useState } from "react";
import { isThetaError } from "@theta/api-client";
import { BackLink } from "@/components/BackLink";
import { SettingsPage } from "@/components/SettingsSidebar";
import { TimeAgo } from "@/components/TimeAgo";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { Session } from "@/lib/api/session";
import { formatDate } from "@/lib/dates";
import { deviceOf } from "@/lib/deviceName";
import { useLogout } from "@/lib/hooks/useLogout";
import { useTitle } from "@/lib/hooks/useTitle";
import { useOneAtATime, useRevokeOtherSessions, useRevokeSession, useSessions } from "@/lib/hooks/useTwoStep";
import { showNotice } from "@/lib/notice";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/twoStepSettings";
import common from "@/lib/i18n/messages/common";
import nav from "@/lib/i18n/messages/cSettingsSidebar";

const CARD = "bg-surface rounded-2xl border border-border p-6 shadow-sm";
/** Where the focus goes once what had it is gone (a row, "Log ud alle andre steder"). */
const HEADING_ID = "sessions-heading";

function focusHeading() {
  // The heading stays mounted across the refetch. Move focus before the control disappears.
  document.getElementById(HEADING_ID)?.focus();
}

/**
 * `/indstillinger/konto/sessioner` (OSO-2225, spec D11): every place the
 * account is signed in, "Denne enhed" first among equals, "Log ud" on each
 * and "Log ud alle andre steder" (`DELETE /sessions?scope=others`). Signing
 * out this device is the ordinary log-out, which also clears what the
 * browser kept.
 */
export default function SessionsPage() {
  const t = useT(m);
  const tc = useT(common);
  const tn = useT(nav);
  useTitle(t.sessionsTitle);
  const sessions = useSessions();
  const others = useRevokeOtherSessions();
  const [asking, setAsking] = useState(false);
  const once = useOneAtATime();
  const rows = sessions.data?.pages.flatMap((p) => p.items) ?? [];
  const hasOthers = rows.some((s) => !s.isCurrent);

  return (
    <SettingsPage path="/indstillinger/konto" ready={!sessions.isPending}>
      <div>
        <BackLink href="/indstillinger/konto">{tn.account}</BackLink>
      </div>
      <section className={CARD} aria-labelledby="sessions-heading">
        <h2 id={HEADING_ID} tabIndex={-1} className="text-lg font-semibold text-foreground outline-none">
          {t.sessionsHeading}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">{t.sessionsIntro}</p>
        {sessions.isError ? (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {tc.somethingWentWrongTryAgain}
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-border">
            {rows.map((session) => (
              <SessionRow key={session.id} session={session} />
            ))}
          </ul>
        )}
        {sessions.hasNextPage && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={sessions.isFetchingNextPage}
            onClick={() => void sessions.fetchNextPage()}
          >
            {sessions.isFetchingNextPage ? tc.loading : tc.showMore}
          </Button>
        )}
        {hasOthers && (
          <Button type="button" variant="destructive" size="sm" className="mt-4" onClick={() => setAsking(true)}>
            {t.signOutOthers}
          </Button>
        )}
      </section>
      <ConfirmDialog
        open={asking}
        title={t.signOutOthersTitle}
        description={t.signOutOthersBody}
        confirmLabel={t.signOutOthers}
        pending={others.isPending}
        onCancel={() => {
          setAsking(false);
          others.reset();
        }}
        onConfirm={() =>
          once((done) =>
            others.mutate(undefined, {
              onSuccess: () => {
                setAsking(false);
                showNotice(t.signedOutOthers);
                focusHeading();
              },
              onSettled: done,
            }),
          )
        }
      >
        {others.error && (
          <p role="alert" className="text-sm text-destructive">
            {isThetaError(others.error) ? others.error.message : tc.somethingWentWrongTryAgain}
          </p>
        )}
      </ConfirmDialog>
    </SettingsPage>
  );
}

function SessionRow({ session }: { session: Session }) {
  const t = useT(m);
  const tc = useT(common);
  const locale = useLocale();
  const revoke = useRevokeSession();
  const logout = useLogout("/login");
  const [leaving, setLeaving] = useState(false);
  const once = useOneAtATime();
  const { browser, system, app } = deviceOf(session.userAgent);
  const name = app
    ? t.app
    : browser && system
      ? t.browserOn(browser, system)
      : (browser ?? system ?? session.userAgent ?? t.unknownDevice);
  const busy = revoke.isPending || leaving;

  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">
          {name}
          {session.isCurrent && (
            <span className="ml-2 rounded-full border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground">
              {t.thisDevice}
            </span>
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {session.lastSeenAt && (
            <>
              {t.lastSeen("")}
              <TimeAgo date={session.lastSeenAt} />
              {" · "}
            </>
          )}
          {t.signedInAt(formatDate(session.createdAt, locale))}
          {session.ipAddress && ` · ${t.ipAddress(session.ipAddress)}`}
        </p>
        {revoke.isError && (
          <p role="alert" className="text-xs text-destructive">
            {tc.somethingWentWrongTryAgain}
          </p>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0 self-start sm:self-auto"
        aria-label={t.signOutLabel(name)}
        disabled={busy}
        onClick={async () => {
          if (session.isCurrent) {
            setLeaving(true);
            await logout();
            setLeaving(false);
          } else {
            once((done) =>
              revoke.mutate(session.id, {
                onSuccess: () => {
                  showNotice(t.signedOutOne);
                  focusHeading();
                },
                onSettled: done,
              }),
            );
          }
        }}
      >
        {t.signOut}
      </Button>
    </li>
  );
}
