"use client";

import { useState } from "react";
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

type WhoCanMessage = "everyone" | "sharedGroups";

/**
 * "Hvem kan skrive til dig" (OSO-1341): `Me.dmSharedGroupsOnly`, written by
 * `PATCH /me`. Since OSO-1341 anybody may start a 1:1 with anybody, as a
 * request; this is the recipient's way back to the old rule. The chosen option
 * follows the write while it is in flight, and falls back to the account (with
 * a message) if the write fails.
 */
function WhoCanMessageCard() {
  const t = useT(sm);
  const tc = useT(common);
  const { data: me } = useMe();
  const updateMe = useUpdateMe();
  const [failed, setFailed] = useState(false);
  if (!me) return null;

  const pending = updateMe.isPending ? updateMe.variables?.dmSharedGroupsOnly : undefined;
  const value: WhoCanMessage = (pending ?? me.dmSharedGroupsOnly) ? "sharedGroups" : "everyone";

  async function choose(next: WhoCanMessage) {
    setFailed(false);
    try {
      await updateMe.mutateAsync({ dmSharedGroupsOnly: next === "sharedGroups" });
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
          { value: "sharedGroups", label: t.whoCanMessageSharedGroups },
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
