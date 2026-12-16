"use client";

import { use, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError, type EntityId } from "@theta/api-client";
import { SettingsPage } from "@/components/SettingsSidebar";
import { VouchersSection } from "@/components/organisations/VouchersSection";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Notice } from "@/components/ui/Notice";
import { formatDate } from "@/lib/dates";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/organisationVouches";
import {
  createVouch,
  fetchVouching,
  removeVouch,
  resendVouch,
  vouchingKey,
  vouchingPath,
  type OrganisationVouch,
  type OrganisationVouching,
} from "@/lib/api/organisationVouches";

const CARD = "bg-surface rounded-2xl border border-border p-6 shadow-sm space-y-3";
const reasonOf = (err: unknown, fallback: string) => (isThetaError(err) && err.message ? err.message : fallback);

/**
 * INDSTILLINGER → ORGANISATIONER → <organisation> (backend drizzle/0216,
 * OSO-2344): who may verify for it, the invitation form, and every vouch the
 * organisation made, whoever made it. For its owner, its role holders and staff.
 */
export default function OrganisationVouchingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = use(params);
  const id = Number(raw) as EntityId<"organisation">;
  const t = useT(m);
  const page = useQuery({ queryKey: vouchingKey(id), queryFn: () => fetchVouching(id), enabled: Number.isSafeInteger(id) });
  useTitle(page.data ? t.pageTitle(page.data.organisation.name) : t.sectionTitle);

  return (
    <SettingsPage path={vouchingPath(id)} ready={!page.isLoading}>
      {page.isError && <Notice tone="destructive">{reasonOf(page.error, t.loadFailed)}</Notice>}
      {page.data && (
        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-foreground">{t.pageTitle(page.data.organisation.name)}</h2>
          {page.data.can.vouch && <InviteForm page={page.data} />}
          <VouchList page={page.data} />
          <VouchersSection organisationId={id} vouchers={page.data.vouchers} />
        </div>
      )}
    </SettingsPage>
  );
}

function InviteForm({ page }: { page: OrganisationVouching }) {
  const t = useT(m);
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [groupIds, setGroupIds] = useState<number[]>(() => (page.groups.length === 1 ? [page.groups[0]!.id] : []));
  const [adult, setAdult] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      createVouch(page.organisation.id, {
        name: name.trim(),
        email: email.trim(),
        groupIds: groupIds as EntityId<"group">[],
        adult,
      }),
    onSuccess: (vouch) => {
      setSent(t.inviteSent(vouch.email));
      setName("");
      setEmail("");
      setAdult(false);
      void queryClient.invalidateQueries({ queryKey: vouchingKey(page.organisation.id) });
    },
    onError: (err) => setProblem(reasonOf(err, t.failed)),
  });

  if (page.groups.length === 0) {
    return (
      <div className={CARD}>
        <h3 className="text-base font-semibold text-foreground">{t.inviteTitle}</h3>
        <p className="text-sm text-muted-foreground">{t.noGroups}</p>
      </div>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSent(null);
    if (groupIds.length === 0) return setProblem(t.groupsRequired);
    if (!adult) return setProblem(t.adultRequired);
    setProblem(null);
    if (!create.isPending) create.mutate();
  };
  const toggle = (groupId: number, on: boolean) =>
    setGroupIds((ids) => (on ? [...ids, groupId] : ids.filter((g) => g !== groupId)));

  return (
    <form className={CARD} onSubmit={submit} noValidate={false}>
      <h3 className="text-base font-semibold text-foreground">{t.inviteTitle}</h3>
      <p className="text-sm text-muted-foreground">{t.inviteIntro}</p>
      <Field label={t.nameLabel}>
        {(input) => (
          <Input {...input} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={200} autoComplete="off" />
        )}
      </Field>
      <Field label={t.emailLabel}>
        {(input) => (
          <Input {...input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} autoComplete="off" />
        )}
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-foreground">{t.groupsLegend}</legend>
        {page.groups.map((g) => (
          <Checkbox
            key={g.id}
            label={g.name}
            checked={groupIds.includes(g.id)}
            onChange={(e) => toggle(g.id, e.target.checked)}
          />
        ))}
      </fieldset>
      {/* Apart from the groups above, so it does not read as one more group. */}
      <div className="border-t border-border pt-3">
        <Checkbox label={t.adultLabel} description={t.adultHelp} checked={adult} onChange={(e) => setAdult(e.target.checked)} />
      </div>
      {problem && <Notice tone="destructive" role="alert">{problem}</Notice>}
      {sent && <Notice tone="success" role="status">{sent}</Notice>}
      <Button type="submit" variant="primary" disabled={create.isPending}>
        {create.isPending ? t.inviteSending : t.inviteSubmit}
      </Button>
    </form>
  );
}

function VouchList({ page }: { page: OrganisationVouching }) {
  const t = useT(m);
  const locale = useLocale();
  const queryClient = useQueryClient();
  const { data: me } = useMe();
  // Role holders manage every vouch the organisation made; staff too. The owner only sees them.
  const mayManage = page.can.vouch || !!me?.can.administerSite;
  const orgId = page.organisation.id;
  const [removing, setRemoving] = useState<OrganisationVouch | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: vouchingKey(orgId) });

  const resend = useMutation({
    mutationFn: (vouch: OrganisationVouch) => resendVouch(orgId, vouch.id),
    onSuccess: () => {
      setNote(t.resent);
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (vouch: OrganisationVouch) => removeVouch(orgId, vouch.id),
    onSuccess: () => {
      setRemoving(null);
      void refresh();
    },
  });
  const status = {
    invited: t.statusInvited,
    accepted: t.statusAccepted,
    expired: t.statusExpired,
    removed: t.statusRemoved,
  } as const;
  const failure = resend.error ?? remove.error;

  return (
    <section className={CARD} aria-labelledby="vouch-list-title">
      <h3 id="vouch-list-title" className="text-base font-semibold text-foreground">{t.listTitle}</h3>
      {note && <Notice tone="success" role="status">{note}</Notice>}
      {failure && <Notice tone="destructive" role="alert">{reasonOf(failure, t.failed)}</Notice>}
      {page.vouches.length === 0 && <p className="text-sm text-muted-foreground">{t.listEmpty}</p>}
      <ul className="divide-y divide-border">
        {page.vouches.map((v) => (
          <li key={v.id} className="py-3 space-y-1">
            <p className="text-sm font-medium text-foreground">
              {v.name} <span className="font-normal text-muted-foreground">· {v.email}</span>
            </p>
            <p className="text-sm text-muted-foreground">
              {status[v.status]} · {formatDate(v.createdAt, locale)}
              {v.groups.length > 0 && ` · ${v.groups.map((g) => g.name).join(", ")}`}
            </p>
            {v.vouchedBy?.name && <p className="text-xs text-muted-foreground">{t.vouchedByLine(v.vouchedBy.name)}</p>}
            {mayManage && v.status !== "removed" && (
              <div className="flex flex-wrap gap-2 pt-1">
                {page.can.vouch && v.status !== "accepted" && (
                  <Button size="sm" variant="secondary" disabled={resend.isPending} onClick={() => resend.mutate(v)}>
                    {t.resend}
                  </Button>
                )}
                <Button size="sm" variant="secondary" onClick={() => setRemoving(v)}>
                  {t.remove}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={removing != null}
        title={removing ? t.removeTitle(removing.name) : ""}
        description={t.removeBody}
        confirmLabel={t.removeConfirm}
        cancelLabel={t.cancel}
        pending={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing)}
        onCancel={() => setRemoving(null)}
      />
    </section>
  );
}
