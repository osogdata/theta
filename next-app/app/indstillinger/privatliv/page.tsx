"use client";

import { useState } from "react";
import type { components } from "@theta/api-client";
import Link from "next/link";
import { DataExportRow } from "@/components/DataExportRow";
import { Segmented } from "@/components/ui/Segmented";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useUpdateMe } from "@/lib/hooks/useProfile";
import { useTitle } from "@/lib/hooks/useTitle";
import { PRIVACY_POLICY_PATH } from "@/lib/privacy";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/settingsPrivacy";
import common from "@/lib/i18n/messages/common";
import sm from "@/lib/i18n/messages/strangerDms";
import { SettingsPage } from "@/components/SettingsSidebar";

type WhoCanMessage = components["schemas"]["WhoCanMessage"];

/**
 * "Hvem kan skrive til dig" (OSO-1341): `Me.whoCanMessage`, written by
 * `PATCH /me`. Since OSO-1341 anybody may start a 1:1 with anybody, as a
 * request; this is the recipient's way to narrow that, in three levels since
 * Kontakter R13. The chosen option follows the write while it is in flight,
 * and falls back to the account (with a message) if the write fails.
 */
function WhoCanMessageCard() {
  const t = useT(sm);
  const tc = useT(common);
  const { data: me } = useMe();
  const updateMe = useUpdateMe();
  const [failed, setFailed] = useState(false);
  if (!me) return null;

  const pending = updateMe.isPending ? updateMe.variables?.whoCanMessage : undefined;
  // An older backend sends only the boolean: a radio is chosen all the same.
  const stored: WhoCanMessage =
    me.whoCanMessage ?? (me.dmSharedGroupsOnly ? "contacts_and_groups" : "everyone");
  const value: WhoCanMessage = pending ?? stored;

  async function choose(next: WhoCanMessage) {
    setFailed(false);
    try {
      await updateMe.mutateAsync({ whoCanMessage: next });
    } catch {
      setFailed(true);
    }
  }

  return (
    <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
      <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-4">
        {t.whoCanMessageHeading}
      </h3>
      <Segmented
        radio
        // Each choice is saved: an arrow only moves, Enter or Space chooses.
        arrowsSelect={false}
        wrap
        label={t.whoCanMessageHeading}
        options={[
          { value: "everyone", label: t.whoCanMessageEveryone },
          { value: "contacts_and_groups", label: t.whoCanMessageContactsAndGroups },
          { value: "contacts", label: t.whoCanMessageContacts },
        ]}
        value={value}
        onChange={(next) => void choose(next)}
      />
      <p className="text-sm text-muted-foreground mt-4">{t.whoCanMessageHelp}</p>
      {failed && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {tc.somethingWentWrongTryAgain}
        </p>
      )}
    </div>
  );
}

export default function PrivatlivPage() {
  const t = useT(m);
  useTitle(t.title);

  return (
    <SettingsPage path="/indstillinger/privatliv">
      <p className="text-sm text-muted-foreground">
        {t.intro((text) => (
          <Link href={PRIVACY_POLICY_PATH} className="text-primary hover:underline">
            {text}
          </Link>
        ))}
      </p>

      <WhoCanMessageCard />

      <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-4">
          {t.dataHeading}
        </h3>
        {/* No "Personaliserede anbefalinger" row: the policy discloses no
            profiling, so a toggle for it would announce processing that does
            not exist. */}
        <div className="divide-y divide-muted">
          <DataExportRow />
        </div>
      </div>
    </SettingsPage>
  );
}
