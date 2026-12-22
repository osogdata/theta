import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { File, Paths } from "expo-file-system";
import { Stack } from "expo-router";
import * as Sharing from "expo-sharing";
import { useMemo, useState } from "react";

import { useAuthMaybe, type Me } from "../auth/AuthProvider";
import { API_BASE } from "../auth/http";
import { useApi } from "../dm/hooks";
import { ApiError } from "../dm/transport";
import { useIntlTag, useT } from "../i18n";
import m from "../i18n/messages/settings2";
import settings from "../i18n/messages/settings";
import ui from "../i18n/messages/ui";
import strangerMessages from "../../../next-app/lib/i18n/messages/strangerDms";
import { useUpdateMe } from "../profile/hooks";
import { SettingsTabs } from "./SettingsTabs";
import { useShell } from "../shell/Shell";
import { ButtonRow, ChoiceRow, ListScreen, NavRow, Section, SwitchRow } from "../ui/List";
import { useToast } from "../ui/Toast";
import type { DataExportInclude } from "./api";
import { exportSize, exportState } from "./logic";

const exportsKey = ["me", "dataExports"] as const;

/**
 * A shared zip may be gigabytes, but it cannot go right after its share sheet:
 * Android resolves `shareAsync` before Drive or Files has read the file. So
 * the old ones go before the next download.
 */
function clearExportFiles() {
  try {
    for (const f of Paths.cache.list()) if (f instanceof File && f.name.startsWith("theta-eksport-")) f.delete();
  } catch {}
}

/**
 * Privatliv (next-app/app/indstillinger/privatliv/page.tsx): "Hvem kan skrive
 * til dig" (OSO-1341), "Download dine data"
 * (next-app/components/DataExportRow.tsx, OSO-693/814) and the privacy
 * policy. The zip is fetched with the app's bearer and handed to
 * the share sheet ("Gem i Filer" lives there) — a WebView cannot save it, and
 * the system browser has no session.
 */
export function PrivacyScreen() {
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const auth = useAuthMaybe();
  const { openWeb, dockSpace } = useShell();
  const tm = useT(m);
  const ts = useT(settings);
  const intlTag = useIntlTag();
  const dateTime = useMemo(() => new Intl.DateTimeFormat(intlTag, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }), [intlTag]);
  const [include, setInclude] = useState<DataExportInclude>({ images: true, videos: true, files: true, videoOriginals: false });
  const [downloading, setDownloading] = useState(false);
  const exports = useQuery({
    queryKey: exportsKey,
    queryFn: async () => (await api.dataExports()).data,
    // Re-read while one is being built, so the row turns into "Hent zip-fil" without a pull.
    refetchInterval: (q) => (q.state.data?.[0]?.status === "pending" ? 5000 : false),
  });
  const request = useMutation({
    mutationFn: () => api.requestDataExport(include),
    onSettled: () => qc.invalidateQueries({ queryKey: exportsKey }),
  });
  const { pending, failed, ready } = exportState(exports.data, new Date());
  // Unticking videos clears originals too, so ticking videos again never brings back the costly choice unseen.
  const toggle = (key: keyof DataExportInclude) => (v: boolean) =>
    setInclude((c) => ({ ...c, [key]: v, ...(key === "videos" && !v ? { videoOriginals: false } : {}) }));

  const download = async (id: number) => {
    const token = auth?.state.status === "signedIn" ? auth.state.token : null;
    clearExportFiles();
    const file = new File(Paths.cache, `theta-eksport-${id}.zip`);
    setDownloading(true);
    try {
      await File.downloadFileAsync(`${API_BASE}/me/data-exports/${id}/download`, file, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        idempotent: true,
      });
      await Sharing.shareAsync(file.uri, { mimeType: "application/zip", UTI: "public.zip-archive" });
    } catch (e) {
      clearExportFiles(); // a partial file
      // The native download rejects with the status in its message; 410 is the server's "expired or replaced".
      toast(/\b410\b/.test(String(e)) ? tm.expired : tm.downloadFailed);
      qc.invalidateQueries({ queryKey: exportsKey });
    } finally {
      setDownloading(false);
    }
  };

  const requestError = !request.error
    ? null
    : request.error instanceof ApiError && request.error.status === 409
      ? tm.conflict
      : tm.requestFailed;
  const status = pending
    ? tm.pending
    : failed && !request.isPending
      ? tm.failed
      : null;

  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: ts.title }} />
      <SettingsTabs active="privatliv" />
      <WhoCanMessage />
      <Section title={tm.downloadHeading} footer={tm.downloadIntro}>
        {!pending && <SwitchRow label={tm.images} value={include.images} onChange={toggle("images")} />}
        {!pending && <SwitchRow label={tm.videos} value={include.videos} onChange={toggle("videos")} />}
        {!pending && (
          <SwitchRow
            label={tm.videoOriginals}
            hint={tm.videoOriginalsHint}
            value={include.videoOriginals}
            disabled={!include.videos}
            onChange={toggle("videoOriginals")}
          />
        )}
        {!pending && <SwitchRow label={tm.otherFiles} hint={tm.otherFilesHint} value={include.files} onChange={toggle("files")} />}
      </Section>
      <Section footer={[status, requestError].filter(Boolean).join("\n\n") || undefined}>
        {!pending && (
          <ButtonRow
            label={request.isPending ? tm.requesting : ready ? tm.requestNew : tm.requestExport}
            busy={request.isPending}
            disabled={exports.isLoading}
            onPress={() => request.mutate()}
          />
        )}
      </Section>
      {ready && (
        <Section footer={tm.ready(exportSize(ready.filesize, intlTag), dateTime.format(new Date(ready.expiresAt!)))}>
          <ButtonRow label={tm.download} icon="download-outline" busy={downloading} onPress={() => void download(ready.id)} />
        </Section>
      )}
      <Section>
        <NavRow label={ts.privacyPolicy} external onPress={() => openWeb("/privatlivspolitik")} />
      </Section>
    </ListScreen>
  );
}

type Level = NonNullable<Me["whoCanMessage"]>;

/**
 * "Hvem kan skrive til dig" (OSO-1341; three levels since Kontakter R13):
 * `Me.whoCanMessage`, saved with `PATCH /me` as the web's privacy page does.
 * The choice shows at once and stays while the account catches up; a failed
 * save puts it back and says so. Left out against a server older than the
 * field, which would refuse it.
 */
function WhoCanMessage() {
  const { me } = useShell();
  const tm = useT(strangerMessages);
  const tu = useT(ui);
  const toast = useToast();
  const updateMe = useUpdateMe(me?.id ?? 0);
  const [chosen, setChosen] = useState<Level | null>(null);
  if (!me?.whoCanMessage) return null;
  const level = chosen ?? me.whoCanMessage;
  const pick = async (next: Level) => {
    // The option already chosen (or a second tap while the first saves): nothing to send.
    if (next === level) return;
    setChosen(next);
    try {
      await updateMe({ whoCanMessage: next });
    } catch {
      setChosen(null);
      toast(tu.changeNotSaved);
    }
  };
  const options: [Level, string][] = [
    ["everyone", tm.whoCanMessageEveryone],
    ["contacts_and_groups", tm.whoCanMessageContactsAndGroups],
    ["contacts", tm.whoCanMessageContacts],
  ];
  return (
    <Section title={tm.whoCanMessageHeading} footer={tm.whoCanMessageHelp}>
      {options.map(([value, label]) => (
        <ChoiceRow key={value} label={label} selected={level === value} onPress={() => void pick(value)} />
      ))}
    </Section>
  );
}
