import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

import { serverMessage } from "../comments/hooks";
import { useApi } from "../dm/hooks";
import { useTheme } from "../ui/theme";
import { FieldRow, ListScreen, Section } from "../ui/List";
import { LiveText } from "../ui/LiveText";
import { useSaveHeader } from "../ui/useSaveHeader";
import { useAdminGroup, useAfterAction } from "./hooks";
import { banDays, sanctionCopy, type Sanction } from "./logic";
import { memberWait, useMember } from "./MemberScreen";
import { Waiting } from "./settings/parts";
import { useShell } from "../shell/Shell";
import { useT } from "../i18n";
import m from "../i18n/messages/adminMembers";
import tree from "../i18n/messages/subgroups";

/**
 * Suspender midlertidigt / Bortvis / Udeluk permanent — the web's
 * MemberActionDialog (next-app/app/grupper/[slug]/admin/medlemmer/page.tsx) as
 * a pushed form: its explanation, "Antal dage" for a suspension, and the
 * reason the wire requires (§2.4). The header button is the web dialog's.
 */
export function SanctionScreen({ slug: route, userId, action }: { slug: string; userId: number; action: Sanction }) {
  const t = useTheme();
  const api = useApi();
  const tm = useT(m);
  const { group, ref: slug, wait } = useAdminGroup(route, (g) => g.can.moderate, sanctionCopy(action, "", tm).title);
  const after = useAfterAction(slug);
  const { dockSpace } = useShell();
  const member = useMember(slug, userId, !!group);
  const row = member.data;
  const copy = sanctionCopy(action, row?.user.name ?? "", tm);
  const [days, setDays] = useState("14");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const untilDays = banDays(days);
  // D8/D15 (OSO-1452): Bortvis and Udeluk also remove the person from the
  // members-only sub-groups below, and this screen is the only place that is
  // told, as the web's dialog. Save waits for the server's dry run, and a
  // failed read says so. A suspension keeps the membership: nothing below.
  const tt = useT(tree);
  const removes = action !== "suspender";
  // Kept out of adminKey: after() re-reads that after the sanction, and this
  // dry run must not run again (and delay close) once it has committed.
  const below = useQuery({
    queryKey: ["removal-preview", slug, userId],
    queryFn: async () => (await api.removalPreview(slug, userId)).data?.alsoLeaves.map((g) => g.name) ?? [],
    enabled: !!group && removes,
    retry: false,
    staleTime: 0,
  });
  const who = row?.user.name ?? "";
  const belowLine = below.data?.length ? tt.removalAlso(who, below.data) : below.isError ? tt.removalUnknown(who) : null;
  // It lands after the screen was read out (CONVENTIONS.md "Accessibility").
  useEffect(() => {
    if (belowLine) AccessibilityInfo.announceForAccessibility(belowLine);
  }, [belowLine]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const r = reason.trim();
      if (action === "bortvis") await api.expel(slug, userId, r);
      else await api.ban(slug, userId, r, action === "suspender" ? untilDays : null);
      // Re-reads everything under adminKey — this member's row included.
      await after();
      close();
    } catch (e) {
      setError(serverMessage(e, tm.actionFailed));
      setSaving(false);
    }
  };
  const { close } = useSaveHeader({
    dirty: reason.trim() !== "" || days !== "14",
    valid: reason.trim() !== "" && (action !== "suspender" || untilDays !== null) && !(removes && below.isLoading),
    saving,
    onSave: save,
    label: copy.confirm,
  });

  if (!group || !row) return <Waiting title={copy.title} {...memberWait(group, member, wait)} />;
  return (
    <ListScreen dockSpace={dockSpace}>
      <Section footer={belowLine ? `${copy.text}\n\n${belowLine}` : copy.text}>
        {action === "suspender" && (
          <FieldRow
            label={tm.numberOfDays}
            value={days}
            onChangeText={setDays}
            keyboardType="number-pad"
            error={untilDays === null ? tm.daysRange : null}
            errorQuietOnIos
          />
        )}
        <FieldRow label={tm.reason} value={reason} onChangeText={setReason} placeholder={tm.reasonPlaceholder} autoFocus={action !== "suspender"} />
      </Section>
      {error && (
        <LiveText style={{ color: t.danger, fontSize: 14, marginHorizontal: 32 }}>
          {error}
        </LiveText>
      )}
    </ListScreen>
  );
}
