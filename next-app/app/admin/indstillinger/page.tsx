"use client";

import { useState } from "react";
import { AdminCard, SiteSettingsLoading } from "@/components/AdminSection";
import { PHONE_HIDDEN_TITLE } from "@/components/SectionPageTitle";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useSiteSettings, useSaveSiteSettings, type SearchProvider } from "@/lib/hooks/useSiteSettings";
import { useTitle } from "@/lib/hooks/useTitle";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/admin";
import common from "@/lib/i18n/messages/common";

const providers = ["legacy", "shadow", "corpus"] as const satisfies readonly SearchProvider[];

export default function SiteSettingsPage() {
  const t = useT(m);
  const tc = useT(common);
  useTitle(t.siteSettings);
  const { data: me, isLoading } = useMe();
  const allowed = !!me?.can.administerSite && !me.staffLocked;
  const settings = useSiteSettings(allowed);
  const save = useSaveSiteSettings();
  const [draft, setDraft] = useState<SearchProvider>();

  if (isLoading || settings.isLoading) return <SiteSettingsLoading />;
  if (!allowed) return <p>{t.noAccess}</p>;
  const active = settings.data?.searchProvider;
  return (
    <div className="pb-6">
      <PageHeader title={t.siteSettings} as="h2" className={PHONE_HIDDEN_TITLE} />
      {!active ? (
        <div role="alert">
          <p>{t.settingsLoadFailed}</p>
          <Button onClick={() => void settings.refetch()}>{tc.tryAgain}</Button>
        </div>
      ) : (
        <AdminCard title={t.searchProvider} subtitle={t.providerIntro}>
          <form className="space-y-4" onSubmit={(event) => {
            event.preventDefault();
            if (draft && draft !== active && !save.isPending) {
              save.mutate(draft, { onSuccess: () => setDraft(undefined) });
            }
          }}>
            <Select aria-label={t.searchProvider} aria-describedby="provider-help" disabled={save.isPending}
              value={draft ?? active} onChange={(event) => {
                save.reset();
                setDraft(event.target.value as SearchProvider);
              }}>
              {providers.map((provider) => <option key={provider} value={provider}>{provider}</option>)}
            </Select>
            <ul id="provider-help" className="list-disc pl-5 text-sm space-y-2">
              {providers.map((provider) => <li key={provider}>{t[provider]}</li>)}
            </ul>
            <Button type="submit" disabled={!draft || draft === active || save.isPending}>
              {save.isPending ? tc.saving : tc.save}
            </Button>
            <p role="status">{save.isSuccess && save.data.searchProvider === active && tc.saved}</p>
            {save.isError && <p role="alert">{t.settingsSaveFailed}</p>}
          </form>
        </AdminCard>
      )}
    </div>
  );
}
