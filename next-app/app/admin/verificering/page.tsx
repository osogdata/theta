"use client";

import { useId, useState } from "react";
import { isThetaError } from "@theta/api-client";
import { AdminCard, AdminVerificationLoading } from "@/components/AdminSection";
import { PHONE_HIDDEN_TITLE } from "@/components/SectionPageTitle";
import { formatRuleDate } from "@/components/VerificationSheet";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { LoadGate } from "@/components/ui/Loading";
import { Notice } from "@/components/ui/Notice";
import { PageHeader } from "@/components/ui/PageHeader";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { errorText } from "@/lib/errors";
import {
  useAdminVerificationLookup,
  useAdminVerificationRequests,
  useAdminVerificationStatus,
  useDismissVerificationRequest,
  useConfirmVerifiedName,
  useGrantThetaVerification,
  useGrantNameChange,
  useReleaseMitid,
  useRevokeThetaVerification,
  useSendVerificationAnnouncement,
  useTagVerificationRequest,
  type AdminUserVerification,
  type AdminVerificationRequest,
} from "@/lib/hooks/useAdminVerification";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { useLocale, useT } from "@/lib/i18n/client";
import { INTL_TAG, type Locale } from "@/lib/i18n/core";
import admin from "@/lib/i18n/messages/admin";
import m from "@/lib/i18n/messages/adminVerification";
import { THETA_TIME_ZONE } from "@/lib/dates";
import { ReplyButtons, ReplyTemplates, TAGS } from "./replies";

/**
 * `/admin/verificering` (OSO-1577): where Theta's site admins see who has
 * asked for a meeting, grant and revoke "Verificeret af Theta", and send the
 * one announcement of the date. Admins only: the section's menu and every
 * route behind this page are `can.administerSite`, which a moderator lacks.
 */
export default function AdminVerificationPage() {
  const t = useT(m);
  const ta = useT(admin);
  useTitle(t.pageTitle);
  const { data: me, isLoading } = useMe();

  if (isLoading) return <AdminVerificationLoading />;
  if (!me?.can.administerSite) {
    return (
      <div className="min-h-screen bg-ground flex items-center justify-center">
        <p className="text-muted-foreground">{ta.noAccess}</p>
      </div>
    );
  }
  return (
    <div className="pb-6">
      <PageHeader title={t.nav} as="h2" className={PHONE_HIDDEN_TITLE} />
      <p className="mb-4 text-sm text-muted-foreground">{t.intro}</p>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <Requests />
        <div className="space-y-6">
          <ReplyTemplates />
          <Lookup />
          <Rule />
        </div>
      </div>
    </div>
  );
}

/** In Theta's zone, whichever the admin's browser is in: the times are compared with the rule's Danish date. */
const dateTime = (iso: string, locale: Locale) =>
  new Intl.DateTimeFormat(INTL_TAG[locale], { dateStyle: "long", timeStyle: "short", timeZone: THETA_TIME_ZONE }).format(new Date(iso));

/** The date, how many are unverified, and the announcement. */
function Rule() {
  const t = useT(m);
  const locale = useLocale();
  const status = useAdminVerificationStatus();
  const announce = useSendVerificationAnnouncement();
  const [confirming, setConfirming] = useState(false);
  const s = status.data;
  const sent = announce.data ?? s?.announcement ?? null;

  return (
    <AdminCard title={t.statusTitle}>
      <LoadGate ready={!status.isLoading} fill={false}>
        {() =>
          s && (
            <div className="space-y-3 text-sm text-foreground">
              <p>
                {!s.requiredFrom
                  ? t.noDate
                  : s.enforced
                    ? t.enforced(formatRuleDate(s.requiredFrom, locale))
                    : t.announced(formatRuleDate(s.requiredFrom, locale))}
              </p>
              <p>{t.unverified(s.unverifiedCount)}</p>
              {!s.cprConfigured && <Notice tone="warning">{t.cprNotConfigured}</Notice>}

              <div className="border-t border-border pt-3 space-y-2">
                <h4 className="font-semibold">{t.announceTitle}</h4>
                <p className="text-muted-foreground">{t.announceIntro}</p>
                {sent ? (
                  <Notice tone="success" role="status">
                    {t.announceSent(dateTime(sent.sentAt, locale), sent.recipientCount)}
                  </Notice>
                ) : !s.requiredFrom ? (
                  <p className="text-muted-foreground">{t.announceNeedsDate}</p>
                ) : (
                  <Button type="button" onClick={() => setConfirming(true)} disabled={announce.isPending}>
                    {announce.isPending ? t.announcing : t.announce}
                  </Button>
                )}
                {announce.isError && (
                  <Notice tone="destructive" role="alert">
                    {errorText(announce.error, t.announceFailed)}
                  </Notice>
                )}
              </div>

              {s.requiredFrom && (
                <ConfirmDialog
                  open={confirming}
                  variant="primary"
                  title={t.announceConfirmTitle}
                  // The server's own count of who the mail goes to, which is not everybody unverified.
                  description={t.announceConfirmBody(s.announcementRecipientCount, formatRuleDate(s.requiredFrom, locale))}
                  confirmLabel={t.announce}
                  onConfirm={() => {
                    setConfirming(false);
                    announce.mutate();
                  }}
                  onCancel={() => setConfirming(false)}
                />
              )}
            </div>
          )
        }
      </LoadGate>
    </AdminCard>
  );
}

type Filter = "all" | "untagged" | (typeof TAGS)[number];

/** Rows drawn at a time: each has a dozen controls, and there can be hundreds. */
const PAGE = 50;

/** The open requests for a meeting, oldest first, each with the way to sort, answer, verify or dismiss it. */
function Requests() {
  const t = useT(m);
  const filterId = useId();
  const [filter, setFilter] = useState<Filter>("all");
  const [hideAnswered, setHideAnswered] = useState(false);
  const [shown, setShown] = useState(PAGE);
  // Here and not in the row: an answered row can leave the list at once.
  const [sentTo, setSentTo] = useState<string | null>(null);
  const requests = useAdminVerificationRequests();
  const status = useAdminVerificationStatus();
  const waiting = (requests.data ?? []).filter((r) => !hideAnswered || r.replies.length === 0);
  const inFilter = (f: Filter) => waiting.filter((r) => f === "all" || (r.tag ?? "untagged") === f);
  const rows = inFilter(filter);
  return (
    <AdminCard title={t.requestsTitle}>
      <LoadGate ready={!requests.isLoading} fill={false}>
        {() =>
          requests.isError ? (
            <p role="alert" className="text-sm text-destructive">{t.requestsFailed}</p>
          ) : !requests.data?.length ? (
            <p className="text-sm text-muted-foreground">{t.requestsEmpty}</p>
          ) : (
            <div className="space-y-4">
              <div className="space-y-2">
                <label htmlFor={filterId} className="block text-xs text-muted-foreground">
                  {t.filterLabel}
                </label>
                <Select
                  id={filterId}
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value as Filter);
                    setShown(PAGE);
                  }}
                >
                  {(["all", "untagged", ...TAGS] as const).map((f) => (
                    <option key={f} value={f}>
                      {t.filterOption(f === "all" ? t.filterAll : f === "untagged" ? t.untagged : t.tagName(f), inFilter(f).length)}
                    </option>
                  ))}
                </Select>
                <Checkbox checked={hideAnswered} onChange={(e) => setHideAnswered(e.target.checked)} label={t.hideAnswered} />
              </div>
              {sentTo && <Notice tone="success" role="status">{t.replySent(sentTo)}</Notice>}
              {rows.length === 0 && <p className="text-sm text-muted-foreground">{t.filterEmpty}</p>}
              <ul className="divide-y divide-border">
                {rows.slice(0, shown).map((r) => (
                  <RequestRow
                    key={r.id}
                    request={r}
                    cprConfigured={status.data?.cprConfigured ?? true}
                    onSent={() => setSentTo(r.user.name)}
                  />
                ))}
              </ul>
              {rows.length > shown && (
                <Button type="button" variant="outline" fullWidth onClick={() => setShown(shown + PAGE)}>
                  {t.showMore(rows.length - shown)}
                </Button>
              )}
            </div>
          )
        }
      </LoadGate>
    </AdminCard>
  );
}

function RequestRow({
  request,
  cprConfigured,
  onSent,
}: {
  request: AdminVerificationRequest;
  cprConfigured: boolean;
  onSent: () => void;
}) {
  const t = useT(m);
  const locale = useLocale();
  const tag = useTagVerificationRequest();
  const dismiss = useDismissVerificationRequest();
  const [granting, setGranting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  return (
    <li className="py-3 first:pt-0 last:pb-0 space-y-2">
      <div>
        <p className="font-medium text-foreground">{request.user.name}</p>
        <p className="text-sm text-muted-foreground break-all">{request.user.email}</p>
      </div>
      <p className="text-sm text-foreground whitespace-pre-line break-words">{request.reason}</p>
      <p className="text-xs text-subtle-foreground">
        {t.requestedOn(dateTime(request.createdAt, locale))} · {t.consentOn(dateTime(request.consentAt, locale))}
      </p>
      <Select
        aria-label={t.tagLabel(request.user.name)}
        value={request.tag ?? ""}
        disabled={tag.isPending}
        onChange={(e) => tag.mutate({ id: request.id, tag: TAGS.find((v) => v === e.target.value) ?? null })}
      >
        <option value="">{t.untagged}</option>
        {TAGS.map((v) => (
          <option key={v} value={v}>{t.tagName(v)}</option>
        ))}
      </Select>
      {tag.isError && <p role="alert" className="text-sm text-destructive">{errorText(tag.error, t.actionFailed)}</p>}
      {request.replies.map((r) => (
        <details key={r.id} className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">
            {t.repliedOn(dateTime(r.sentAt, locale), r.repliedBy?.name ?? null, r.subject)}
          </summary>
          <p className="mt-1 whitespace-pre-line break-words text-sm text-foreground">{r.body}</p>
        </details>
      ))}
      <ReplyButtons request={request} onSent={onSent} />
      {granting ? (
        <GrantForm user={request.user} cprConfigured={cprConfigured} onDone={() => setGranting(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => setGranting(true)}>
            {t.verify}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={dismiss.isPending} onClick={() => setConfirming(true)}>
            {t.dismiss}
          </Button>
        </div>
      )}
      {dismiss.isError && <p role="alert" className="text-sm text-destructive">{errorText(dismiss.error, t.actionFailed)}</p>}
      <ConfirmDialog
        open={confirming}
        title={t.dismissConfirmTitle}
        description={t.dismissConfirmBody(request.user.name)}
        confirmLabel={t.dismiss}
        onConfirm={() => {
          setConfirming(false);
          dismiss.mutate(request.id);
        }}
        onCancel={() => setConfirming(false)}
      />
    </li>
  );
}

/** Somebody who sent no request: a test account, an App Store review account. */
function Lookup() {
  const t = useT(m);
  const ta = useT(admin);
  const inputId = useId();
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const lookup = useAdminVerificationLookup(query);
  const status = useAdminVerificationStatus();
  const user = lookup.data;
  return (
    <AdminCard title={t.lookupTitle} subtitle={t.lookupIntro}>
      <form
        className="flex gap-2 items-end flex-wrap"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(input.trim());
        }}
      >
        <div className="flex-1 min-w-[220px]">
          <label className="block text-xs text-muted-foreground mb-1" htmlFor={inputId}>
            {ta.userRefLabel}
          </label>
          <Input id={inputId} value={input} onChange={(e) => setInput(e.target.value)} placeholder={ta.userRefPlaceholder} />
        </div>
        <Button type="submit" disabled={input.trim().length === 0}>
          {ta.lookUp}
        </Button>
      </form>
      {query && (
        <LoadGate ready={!lookup.isLoading} fill={false}>
          {() =>
            lookup.isLoadingError ? (
              <p role="alert" className="mt-4 text-sm text-destructive">
                {isThetaError(lookup.error, "notFound") ? ta.noSuchUser : errorText(lookup.error, t.actionFailed)}
              </p>
            ) : (
              user && (
                <div className="mt-4 border-t border-border pt-4">
                  <p className="font-medium text-foreground">{user.name}</p>
                  <p className="text-sm text-muted-foreground break-all">{user.email}</p>
                  <Person
                    // A new person starts with no form open and no message from the last one.
                    key={user.id}
                    user={user}
                    verification={user.verification}
                    cprConfigured={status.data?.cprConfigured ?? true}
                  />
                </div>
              )
            )
          }
        </LoadGate>
      )}
    </AdminCard>
  );
}

function Person({
  user,
  verification,
  cprConfigured,
}: {
  user: { id: number; name: string };
  verification: AdminUserVerification;
  cprConfigured: boolean;
}) {
  const t = useT(m);
  const locale = useLocale();
  const revoke = useRevokeThetaVerification();
  const [confirming, setConfirming] = useState(false);
  const { theta, mitIdVerifiedAt } = verification;
  return (
    <div className="mt-2 space-y-2 text-sm text-foreground">
      {mitIdVerifiedAt && <p>{t.statusMitid(dateTime(mitIdVerifiedAt, locale))}</p>}
      {theta && (
        <p>
          {t.statusTheta(dateTime(theta.grantedAt, locale), theta.grantedBy?.name ?? null)}{" "}
          {theta.hasCpr && t.statusThetaCpr} {theta.note && t.statusThetaNote(theta.note)}
        </p>
      )}
      {!mitIdVerifiedAt && !theta && <p>{t.statusNone}</p>}
      {verification.verifiedName && (
        <p>{t.verifiedName(verification.verifiedName.legalName, verification.verifiedName.source)}</p>
      )}
      {verification.request && <p className="text-muted-foreground">{t.openRequest}</p>}
      <Support user={user} verification={verification} />
      {/* "Bekræft navn": only Theta's own grant. A MitID-verified person turns it on themself. */}
      {theta && !verification.verifiedName && <ConfirmNameForm user={user} />}
      {theta ? (
        <Button type="button" variant="destructive" disabled={revoke.isPending} onClick={() => setConfirming(true)}>
          {revoke.isPending ? t.revoking : t.revoke}
        </Button>
      ) : (
        <GrantForm user={user} cprConfigured={cprConfigured} />
      )}
      {revoke.isError && <p role="alert" className="text-destructive">{errorText(revoke.error, t.actionFailed)}</p>}
      <ConfirmDialog
        open={confirming}
        title={t.revokeConfirmTitle}
        description={t.revokeConfirmBody(user.name)}
        confirmLabel={t.revoke}
        onConfirm={() => {
          setConfirming(false);
          revoke.mutate(user.id);
        }}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}

/**
 * "BEKRÆFT NAVN" (tier 2) for somebody Theta verified: the full legal name,
 * typed as it stands on the ID shown in the meeting. The server shows the
 * first and the last word at once; the person picks others in their settings.
 */
function ConfirmNameForm({ user }: { user: { id: number; name: string } }) {
  const t = useT(m);
  const confirm = useConfirmVerifiedName();
  const [legalName, setLegalName] = useState("");
  const [tooShort, setTooShort] = useState(false);
  const [done, setDone] = useState(false);
  if (done) return <Notice tone="success" role="status">{t.nameConfirmed(user.name)}</Notice>;
  return (
    <form
      autoComplete="off"
      className="space-y-3 rounded-lg bg-muted p-3"
      aria-label={t.nameHeading(user.name)}
      onSubmit={(e) => {
        e.preventDefault();
        const name = legalName.trim().replace(/\s+/g, " ");
        if (name.split(" ").length < 2) return setTooShort(true);
        setTooShort(false);
        confirm.mutate({ userId: user.id, legalName: name }, { onSuccess: () => setDone(true) });
      }}
    >
      <p className="text-sm font-semibold text-foreground">{t.nameHeading(user.name)}</p>
      <Field label={t.nameLabel} error={tooShort ? t.nameNeedsTwo : undefined}>
        {(input) => (
          <>
            <Input {...input} type="text" autoComplete="off" maxLength={200} value={legalName} onChange={(e) => setLegalName(e.target.value)} />
            <p className="mt-1 text-xs text-muted-foreground">{t.nameHelp}</p>
          </>
        )}
      </Field>
      {confirm.isError && <Notice tone="destructive" role="alert">{errorText(confirm.error, t.actionFailed)}</Notice>}
      <Button type="submit" disabled={confirm.isPending}>
        {confirm.isPending ? t.nameConfirming : t.nameConfirm}
      </Button>
    </form>
  );
}

/**
 * A CPR number read off the person's ID in the meeting, or a note saying why
 * an account without one is verified. The number lives in this component's
 * state for as long as the form is open and is cleared the moment it is sent:
 * never a draft, never storage, never a URL. `autoComplete="off"` keeps the
 * browser from offering it back.
 */
function GrantForm({
  user,
  cprConfigured,
  onDone,
}: {
  user: { id: number; name: string };
  cprConfigured: boolean;
  onDone?: () => void;
}) {
  const t = useT(m);
  const grant = useGrantThetaVerification();
  const [cpr, setCpr] = useState("");
  const [note, setNote] = useState("");
  const [adult, setAdult] = useState(false);
  const [missing, setMissing] = useState(false);
  const [done, setDone] = useState(false);

  if (done) {
    return <Notice tone="success" role="status">{t.granted(user.name)}</Notice>;
  }
  return (
    <form
      autoComplete="off"
      className="space-y-3 rounded-lg bg-muted p-3"
      aria-label={t.grantHeading(user.name)}
      onSubmit={(e) => {
        e.preventDefault();
        if (!cpr.trim() && !note.trim()) return setMissing(true);
        setMissing(false);
        grant.mutate(
          { userId: user.id, cpr: cpr.trim() || undefined, note: note.trim() || undefined, confirmedAdult: adult },
          { onSuccess: () => setDone(true), onSettled: () => setCpr("") },
        );
      }}
    >
      <p className="text-sm font-semibold text-foreground">{t.grantHeading(user.name)}</p>
      {cprConfigured && (
        <Field label={t.cprLabel}>
          {(input) => (
            <>
              <Input
                {...input}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={11}
                value={cpr}
                onChange={(e) => setCpr(e.target.value)}
              />
              <p className="mt-1 text-xs text-muted-foreground">{t.cprHelp}</p>
            </>
          )}
        </Field>
      )}
      <Field label={t.noteLabel} error={missing ? t.grantNeedsOne : undefined}>
        {(input) => (
          <>
            <Textarea {...input} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
            <p className="mt-1 text-xs text-muted-foreground">{t.noteHelp}</p>
          </>
        )}
      </Field>
      {/* The server reads the age off a CPR number; without one, this is what it goes on. */}
      <Checkbox checked={adult} onChange={(e) => setAdult(e.target.checked)} label={t.adultLabel} description={t.adultHelp} />
      {/* `cprAlreadyBound` names the other account in the server's own sentence. */}
      {grant.isError && <Notice tone="destructive" role="alert">{errorText(grant.error, t.actionFailed)}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={grant.isPending}>
          {grant.isPending ? t.granting : t.grant}
        </Button>
        {onDone && (
          <Button type="button" variant="ghost" disabled={grant.isPending} onClick={onDone}>
            {t.cancel}
          </Button>
        )}
      </div>
    </form>
  );
}

/**
 * WHAT SUPPORT MAY DO (drizzle/0201): give one more free name change, and
 * free a MitID so it can verify another account (it never moves by itself).
 * Each is kept with who did it, and an optional why.
 */
function Support({ user, verification }: { user: { id: number; name: string }; verification: AdminUserVerification }) {
  const t = useT(m);
  const locale = useLocale();
  const grant = useGrantNameChange();
  const release = useReleaseMitid();
  const [granting, setGranting] = useState(false);
  const [confirmingRelease, setConfirmingRelease] = useState(false);
  const [note, setNote] = useState("");
  const failed = grant.isError ? grant.error : release.isError ? release.error : null;
  return (
    <div className="space-y-2">
      <p className="font-semibold">{t.supportTitle}</p>
      <div className="flex flex-wrap items-center gap-2">
        <span>{t.nameChangesLeft(verification.nameChangesLeft)}</span>
        {!granting && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              grant.reset();
              setGranting(true);
            }}
          >
            {t.grantNameChange}
          </Button>
        )}
      </div>
      {granting && (
        <form
          className="space-y-2 rounded-lg bg-muted p-3"
          onSubmit={(e) => {
            e.preventDefault();
            grant.mutate(
              { userId: user.id, note: note.trim() || undefined },
              {
                onSuccess: () => {
                  setGranting(false);
                  setNote("");
                },
              },
            );
          }}
        >
          <Field label={t.supportNoteLabel}>
            {(input) => <Input {...input} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={grant.isPending}>
              {grant.isPending ? t.grantingNameChange : t.grantNameChange}
            </Button>
            <Button type="button" variant="ghost" disabled={grant.isPending} onClick={() => setGranting(false)}>
              {t.cancel}
            </Button>
          </div>
        </form>
      )}
      {verification.mitidBanned ? (
        <p className="text-muted-foreground">{t.releaseMitidBanned}</p>
      ) : (
        verification.mitidReleasable && (
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={release.isPending}
            onClick={() => {
              release.reset();
              setConfirmingRelease(true);
            }}
          >
            {release.isPending ? t.releasingMitid : t.releaseMitid}
          </Button>
        )
      )}
      {failed && <p role="alert" className="text-destructive">{errorText(failed, t.actionFailed)}</p>}
      {verification.supportLog.length > 0 && (
        <ul className="text-xs text-muted-foreground">
          {verification.supportLog.map((r) => (
            <li key={`${r.kind}-${r.createdAt}`}>
              {t.supportLogEntry(r.kind, r.by?.name ?? null, dateTime(r.createdAt, locale), r.note)}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={confirmingRelease}
        title={t.releaseMitidTitle}
        description={t.releaseMitidBody}
        confirmLabel={t.releaseMitid}
        onConfirm={() => {
          setConfirmingRelease(false);
          release.mutate({ userId: user.id });
        }}
        onCancel={() => setConfirmingRelease(false)}
      />
    </div>
  );
}
