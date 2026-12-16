"use client";

import { Checkbox } from "@/components/ui";
import { useTitle } from "@/lib/hooks/useTitle";
import { useMe } from "@/lib/hooks/useCurrentUser";
import { useExperiment, useSetExperiment } from "@/experiments/core";
import { useT } from "@/lib/i18n/client";
import m from "@/lib/i18n/messages/settings";
import common from "@/lib/i18n/messages/common";
import channelMessages from "@/experiments/channels/messages";
import callMessages from "@/experiments/calls/messages";
import { SettingsPage } from "@/components/SettingsSidebar";

export default function EksperimenteltPage() {
  const t = useT(m);
  const tc = useT(channelMessages);
  const tCalls = useT(callMessages);
  const tCommon = useT(common);
  useTitle(t.experimentalTitle);
  const { data: me, isLoading: meLoading } = useMe();
  // A card only for an experiment a site admin has granted this person
  // (OSO-856); the settings nav hides this page from everybody else. The
  // switch is the person's own and lives on the server (OSO-1077), so it
  // holds on every device they use.
  const news = useExperiment("news");
  const setNews = useSetExperiment("news");
  const channels = useExperiment("channels");
  const setChannels = useSetExperiment("channels");
  const calls = useExperiment("calls");
  const setCalls = useSetExperiment("calls");

  return (
    <SettingsPage path="/indstillinger/eksperimentelt" ready={!meLoading}>
      <p className="text-sm text-muted-foreground">
        {t.experimentalIntro}
      </p>

      {news.granted && (
        <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm space-y-3">
          <h3 className="text-base font-semibold text-foreground">{t.newsExperimentHeading}</h3>
          <p className="text-sm text-muted-foreground">{t.newsExperimentIntro}</p>
          <Checkbox
            label={t.newsExperimentToggle}
            description={t.newsExperimentScope}
            checked={news.active}
            // Shows the server's answer: it flips once `/me` has been read again.
            disabled={setNews.isPending}
            onChange={(e) => setNews.mutate(e.target.checked)}
          />
          {/* A switch that did not save snaps back to the server's answer; this says why. */}
          {setNews.isError && <p role="alert" className="text-sm text-destructive">{tCommon.somethingWentWrongTryAgain}</p>}
        </div>
      )}

      {/* Channel mode (OSO-855), granted like any experiment. Not in the app:
          its feed, groups and messages are native screens that would not
          follow the switch, so there it would be a box that does nothing. */}
      {channels.granted && (
        <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm space-y-3 native:hidden">
          <h3 className="text-base font-semibold text-foreground">{tc.toggleHeading}</h3>
          <p className="text-sm text-muted-foreground">{tc.toggleIntro}</p>
          <Checkbox
            label={tc.toggle}
            description={tc.toggleScope}
            checked={channels.active}
            disabled={setChannels.isPending}
            onChange={(e) => setChannels.mutate(e.target.checked)}
          />
          {setChannels.isError && <p role="alert" className="text-sm text-destructive">{tCommon.somethingWentWrongTryAgain}</p>}
        </div>
      )}

      {calls.granted && (
        <div className="bg-surface rounded-2xl border border-border p-6 shadow-sm space-y-3">
          <h3 className="text-base font-semibold text-foreground">{tCalls.cardTitle}</h3>
          <p className="text-sm text-muted-foreground">{tCalls.cardIntro}</p>
          <Checkbox
            label={tCalls.cardTitle}
            checked={calls.active}
            disabled={setCalls.isPending}
            onChange={(e) => setCalls.mutate(e.target.checked)}
          />
          {setCalls.isError && <p role="alert" className="text-sm text-destructive">{tCommon.somethingWentWrongTryAgain}</p>}
        </div>
      )}

      {/* Nothing while `/me` is loading, so a granted person never sees this
          flash. In the app a channel-mode grant alone leaves nothing to show. */}
      {me && !news.granted && !calls.granted && (
        <p className={`text-sm text-muted-foreground${channels.granted ? " hidden native:block" : ""}`}>
          {t.experimentalNone}
        </p>
      )}
    </SettingsPage>
  );
}
