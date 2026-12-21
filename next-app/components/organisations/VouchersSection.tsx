"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { isThetaError, type EntityId } from "@theta/api-client";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Notice } from "@/components/ui/Notice";
import { formatDate } from "@/lib/dates";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useLocale, useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/organisationVouches";
import { offerVoucher, removeVoucher, vouchingKey, type OrganisationVoucher } from "@/lib/api/organisationVouches";

const reasonOf = (err: unknown, fallback: string) => (isThetaError(err) && err.message ? err.message : fallback);

/** `123`, `/profil/123` or a whole profile link: the profile number in it. */
export function profileIdOf(text: string): EntityId<"user"> | null {
  const match = /(?:profil\/)?(\d{1,15})\/?$/.exec(text.trim());
  const id = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? (id as EntityId<"user">) : null;
}

/**
 * "KAN VERIFICERE" (backend drizzle/0217): who holds it or has been offered
 * it, who added them and when, and the form to offer it to a colleague. For
 * the organisation's owner, its role holders and staff; the server decides.
 * A holder may remove themselves; the last one too. Only a live holder or
 * staff see the form: staff give the first role, the owner alone never does.
 */
export function VouchersSection({
  organisationId,
  vouchers,
}: {
  organisationId: EntityId<"organisation">;
  vouchers: readonly OrganisationVoucher[];
}) {
  const t = useT(m);
  const locale = useLocale();
  const { data: me } = useMe();
  const queryClient = useQueryClient();
  const [colleague, setColleague] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: vouchingKey(organisationId) });

  const offer = useMutation({
    mutationFn: (userId: EntityId<"user">) => offerVoucher(organisationId, userId),
    onSuccess: () => {
      setColleague("");
      setNote(t.voucherAdded);
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (userId: EntityId<"user">) => removeVoucher(organisationId, userId),
    onSuccess: () => {
      void refresh();
      void queryClient.invalidateQueries({ queryKey: ["v1", "me"] });
    },
  });
  const failure = offer.error ?? remove.error;
  const mayOffer = !!me?.can.administerSite || vouchers.some((v) => v.user.id === me?.id && v.status === "active");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setNote(null);
    const userId = profileIdOf(colleague);
    if (!userId) return setInputError(t.voucherAddInvalid);
    setInputError(null);
    offer.mutate(userId);
  };

  return (
    <section className="bg-surface rounded-2xl border border-border p-6 shadow-sm space-y-3" aria-labelledby={`vouchers-${organisationId}`}>
      <h3 id={`vouchers-${organisationId}`} className="text-base font-semibold text-foreground">{t.vouchersTitle}</h3>
      <p className="text-sm text-muted-foreground">{t.vouchersIntro}</p>
      {failure && <Notice tone="destructive" role="alert">{reasonOf(failure, t.failed)}</Notice>}
      {vouchers.length === 0 && <p className="text-sm text-muted-foreground">{t.noVouchers}</p>}
      <ul className="divide-y divide-border">
        {vouchers.map((v) => (
          <li key={v.user.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div>
              <p className="text-sm font-medium text-foreground">{v.user.name}</p>
              <p className="text-xs text-muted-foreground">
                {v.status === "offered" && `${t.voucherOffered} · `}
                {t.voucherGrantedBy(v.grantedBy?.name ?? "Theta", formatDate(v.grantedAt, locale))}
              </p>
            </div>
            <Button size="sm" variant="secondary" disabled={remove.isPending} onClick={() => remove.mutate(v.user.id)}>
              {v.user.id === me?.id ? t.voucherStepDown : t.voucherRemove}
            </Button>
          </li>
        ))}
      </ul>
      {mayOffer && (
        <form className="space-y-2" onSubmit={submit}>
          <h4 className="text-sm font-semibold text-foreground">{t.voucherAdd}</h4>
          <Field label={t.voucherAddLabel} error={inputError}>
            {(input) => <Input {...input} value={colleague} onChange={(e) => setColleague(e.target.value)} />}
          </Field>
          <p className="text-xs text-muted-foreground">{t.voucherAddHint}</p>
          {note && <Notice tone="success" role="status">{note}</Notice>}
          <Button type="submit" variant="secondary" disabled={offer.isPending || colleague.trim() === ""}>
            {t.voucherAddSubmit}
          </Button>
        </form>
      )}
    </section>
  );
}
