"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError, type EntityId } from "@theta/api-client";
import { AdminCard } from "@/components/AdminSection";
import { PHONE_HIDDEN_TITLE } from "@/components/SectionPageTitle";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Loader } from "@/components/ui/Loading";
import { Notice } from "@/components/ui/Notice";
import { PageHeader } from "@/components/ui/PageHeader";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import admin from "@/lib/i18n/messages/admin";
import m from "@/lib/i18n/messages/organisations";
import vm from "@/lib/i18n/messages/organisationVouches";
import { ButtonLink } from "@/components/ui/ButtonLink";
import { VouchersSection } from "@/components/organisations/VouchersSection";
import { fetchVouching, vouchingKey, vouchingPath } from "@/lib/api/organisationVouches";
import {
  ADMIN_ORGANISATIONS_KEY,
  adminCreateOrganisation,
  adminUpdateOrganisation,
  fetchAdminOrganisations,
  type OwnedOrganisation,
} from "@/lib/api/organisations";

const reasonOf = (err: unknown, fallback: string) => (isThetaError(err) && err.message ? err.message : fallback);

/**
 * `/admin/organisationer` (backend drizzle/0210): every organisation account,
 * closing and reopening one, and creating one for an organisation without a
 * CVR number once staff have seen its statutes or minutes. Site admins only,
 * as every `/admin/*` route.
 */
export default function AdminOrganisationsPage() {
  const t = useT(m);
  const ta = useT(admin);
  useTitle(t.adminTitle);
  const { data: me, isLoading } = useMe();
  if (isLoading) return <Loader />;
  if (!me?.can.administerSite) {
    return (
      <div className="min-h-screen bg-ground flex items-center justify-center">
        <p className="text-muted-foreground">{ta.noAccess}</p>
      </div>
    );
  }
  return (
    <div className="pb-6">
      <PageHeader title={t.adminTitle} as="h2" className={PHONE_HIDDEN_TITLE} />
      <p className="mb-4 text-sm text-muted-foreground">{t.adminIntro}</p>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <List />
        <Create />
      </div>
    </div>
  );
}

function List() {
  const t = useT(m);
  const list = useQuery({ queryKey: ADMIN_ORGANISATIONS_KEY, queryFn: fetchAdminOrganisations });
  return (
    <AdminCard title={t.adminTitle}>
      {list.isLoading && <Loader />}
      {list.isError && <Notice tone="destructive">{t.loadFailed}</Notice>}
      {list.isSuccess && list.data.length === 0 && <p className="text-sm text-muted-foreground">{t.adminNone}</p>}
      <ul className="divide-y divide-border">
        {list.data?.map((org) => <Row key={org.id} org={org} />)}
      </ul>
    </AdminCard>
  );
}

function Row({ org }: { org: OwnedOrganisation }) {
  const t = useT(m);
  const tv = useT(vm);
  const [showVouchers, setShowVouchers] = useState(false);
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (body: Parameters<typeof adminUpdateOrganisation>[1]) => adminUpdateOrganisation(org.id, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ADMIN_ORGANISATIONS_KEY }),
  });
  const status = org.closedAt
    ? t.statusClosed
    : !org.activated
      ? t.statusNotActivated
      : org.verified
        ? t.statusVerified
        : t.statusNoTwoStep;
  return (
    <li className="space-y-1 py-3">
      <p className="text-sm font-semibold text-foreground">{org.account.name}</p>
      <p className="text-sm text-muted-foreground">
        {org.officialName}
        {org.cvr && ` · ${t.cvr(org.cvr)}`} · {org.verifiedBy === "mitidErhverv" ? t.viaErhverv : t.viaTheta}
      </p>
      <p className="text-sm text-muted-foreground">
        {org.email} · {status}
        {org.owner && ` · ${t.ownerLabel(org.owner.name ?? String(org.owner.id))}`}
      </p>
      {org.cvrFlaggedAt && <Notice tone="warning">{t.cvrFlagged}</Notice>}
      {update.isError && <Notice tone="destructive" role="alert">{reasonOf(update.error, t.failed)}</Notice>}
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Checkbox
          label={t.adminShared}
          checked={org.sharedCvrAllowed}
          disabled={update.isPending}
          onChange={(e) => update.mutate({ sharedCvrAllowed: e.target.checked })}
        />
        <Button variant="secondary" size="sm" disabled={update.isPending} onClick={() => update.mutate({ closed: !org.closedAt })}>
          {org.closedAt ? t.adminReopen : t.adminClose}
        </Button>
        {!org.closedAt && (
          <Button variant="secondary" size="sm" aria-expanded={showVouchers} onClick={() => setShowVouchers((v) => !v)}>
            {tv.manageVouchers}
          </Button>
        )}
      </div>
      {showVouchers && !org.closedAt && <AdminVouchers org={org} />}
    </li>
  );
}

/** "Kan verificere" (drizzle/0211): staff offer and remove the role here; the organisation's page has the rest. */
function AdminVouchers({ org }: { org: OwnedOrganisation }) {
  const tv = useT(vm);
  const page = useQuery({ queryKey: vouchingKey(org.id), queryFn: () => fetchVouching(org.id) });
  if (page.isLoading) return <Loader />;
  if (page.isError) return <Notice tone="destructive">{tv.loadFailed}</Notice>;
  if (!page.data) return null;
  return (
    <div className="space-y-2 pt-2">
      <VouchersSection organisationId={org.id} vouchers={page.data.vouchers} />
      <ButtonLink href={vouchingPath(org.id)} variant="secondary">
        {tv.open}
      </ButtonLink>
    </div>
  );
}

function Create() {
  const t = useT(m);
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: "", email: "", officialName: "", cvr: "", ownerId: "", shared: false });
  const [done, setDone] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  const create = useMutation({
    mutationFn: () =>
      adminCreateOrganisation({
        name: form.name.trim(),
        email: form.email.trim(),
        officialName: form.officialName.trim(),
        cvr: form.cvr.trim() === "" ? null : form.cvr.trim(),
        ownerId: Number(form.ownerId) as EntityId<"user">,
        ...(form.shared ? { sharedCvrAllowed: true } : {}),
      }),
    onSuccess: () => {
      setDone(true);
      setForm({ name: "", email: "", officialName: "", cvr: "", ownerId: "", shared: false });
      void queryClient.invalidateQueries({ queryKey: ADMIN_ORGANISATIONS_KEY });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setDone(false);
    if (!create.isPending) create.mutate();
  };
  return (
    <AdminCard title={t.adminCreate}>
      <form className="space-y-3" onSubmit={submit}>
        <Field label={t.adminOfficialName}>
          {(input) => <Input {...input} value={form.officialName} onChange={set("officialName")} required minLength={2} maxLength={200} />}
        </Field>
        <Field label={t.adminCvr}>
          {(input) => <Input {...input} value={form.cvr} onChange={set("cvr")} inputMode="numeric" pattern="[0-9]{8}" />}
        </Field>
        <Field label={t.nameLabel}>
          {(input) => <Input {...input} value={form.name} onChange={set("name")} required minLength={2} maxLength={80} />}
        </Field>
        <Field label={t.emailLabel}>
          {(input) => <Input {...input} type="email" value={form.email} onChange={set("email")} required maxLength={254} />}
        </Field>
        <Field label={t.adminOwnerId}>
          {(input) => <Input {...input} value={form.ownerId} onChange={set("ownerId")} inputMode="numeric" pattern="[0-9]+" required />}
        </Field>
        <Checkbox label={t.adminShared} checked={form.shared} onChange={(e) => setForm({ ...form, shared: e.target.checked })} />
        {done && <Notice tone="success" role="status">{t.adminCreated}</Notice>}
        {create.isError && <Notice tone="destructive" role="alert">{reasonOf(create.error, t.failed)}</Notice>}
        <Button type="submit" variant="primary" disabled={create.isPending}>
          {create.isPending ? t.creating : t.submit}
        </Button>
      </form>
    </AdminCard>
  );
}
