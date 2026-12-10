"use client";

import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isThetaError, type Group } from "@theta/api-client";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Notice } from "@/components/ui/Notice";
import { FIELD_LABEL } from "@/components/ui/Field";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/organisations";
import {
  fetchGroupOrganisationInvites,
  groupOrganisationInvitesKey,
  inviteOrganisation,
  searchOrganisations,
  withdrawOrganisationInvite,
} from "@/lib/api/organisations";

/**
 * "ORGANISATIONER SOM ADMINISTRATOR" on a group's Invitationer page (backend
 * drizzle/0202). A group admin asks a verified organisation in; it accepts
 * from its own Indstillinger → Organisationer, and the group then shows
 * "Drevet af" it. Only while organisation accounts are being tried: for an
 * admin who has the grant, or a group that already has one or asked one.
 */
export function OrganisationAdmins({ group }: { group: Group }) {
  const t = useT(m);
  const { data: me } = useMe();
  const queryClient = useQueryClient();
  const ref = String(group.id);
  const searchId = useId();
  const [term, setTerm] = useState("");
  const invites = useQuery({ queryKey: groupOrganisationInvitesKey(ref), queryFn: () => fetchGroupOrganisationInvites(ref) });
  const results = useQuery({
    queryKey: ["v1", "organisations", "search", term.trim()],
    queryFn: () => searchOrganisations(term.trim()),
    enabled: term.trim().length >= 2,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: groupOrganisationInvitesKey(ref) });
  const invite = useMutation({ mutationFn: (userId: Parameters<typeof inviteOrganisation>[1]) => inviteOrganisation(ref, userId), onSuccess: refresh });
  const withdraw = useMutation({
    mutationFn: (id: Parameters<typeof withdrawOrganisationInvite>[1]) => withdrawOrganisationInvite(ref, id),
    onSuccess: refresh,
  });

  const pending = invites.data ?? [];
  const shown =
    (me?.experiments ?? []).includes("organisations") || (group.runBy?.length ?? 0) > 0 || pending.length > 0;
  if (!shown) return null;

  const asked = new Set(pending.map((i) => i.organisation.id));
  const running = new Set((group.runBy ?? []).map((o) => o.id));
  const failure = invite.error ?? withdraw.error;

  return (
    <section className="flex flex-col gap-4 rounded-card border border-border bg-surface p-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold text-foreground">{t.groupSectionTitle}</h2>
        <p className="text-sm text-subtle-foreground">{t.groupSectionIntro}</p>
      </div>
      <div>
        <label htmlFor={searchId} className={FIELD_LABEL}>
          {t.searchLabel}
        </label>
        <Input id={searchId} type="search" value={term} onChange={(e) => setTerm(e.target.value)} autoComplete="off" />
      </div>
      {failure && (
        <Notice tone="destructive" role="alert">
          {isThetaError(failure) && failure.message ? failure.message : t.failed}
        </Notice>
      )}
      {results.isSuccess && results.data.length === 0 && <p className="text-sm text-muted-foreground">{t.searchNone}</p>}
      {results.data && results.data.length > 0 && (
        <ul className="space-y-2">
          {results.data.map((org) => (
            <li key={org.id} className="flex items-center gap-3">
              <Avatar url={org.avatar.small} name={org.name ?? ""} size="sm" />
              <span className="min-w-0 flex-1 truncate text-sm text-foreground">{org.name}</span>
              {running.has(org.id) ? null : asked.has(org.id) ? (
                <span className="text-sm text-muted-foreground">{t.invited}</span>
              ) : (
                <Button variant="secondary" size="sm" disabled={invite.isPending} onClick={() => invite.mutate(org.id)}>
                  {t.invite}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {pending.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-foreground">{t.pendingTitle}</h3>
          <ul className="space-y-2">
            {pending.map((i) => (
              <li key={i.id} className="flex items-center gap-3">
                <Avatar url={i.organisation.avatar.small} name={i.organisation.name ?? ""} size="sm" />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{i.organisation.name}</span>
                <Button variant="ghost" size="sm" disabled={withdraw.isPending} onClick={() => withdraw.mutate(i.id)}>
                  {t.withdraw}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
