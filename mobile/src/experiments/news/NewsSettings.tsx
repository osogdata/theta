import type { NewsSource } from "@theta/api-client";
import { Stack } from "expo-router";
import { useState } from "react";

import ThetaCalls from "../../../modules/theta-calls";
import data from "../../../../next-app/lib/data/locations.json";
import { useAuthMaybe } from "../../auth/AuthProvider";
import { useApi } from "../../dm/hooks";
import { useT } from "../../i18n";
import m from "../../i18n/messages/news";
import { useShell } from "../../shell/Shell";
import { CheckRow, FieldRow, ListScreen, Section, SwitchRow } from "../../ui/List";
import { Loader } from "../../ui/Loading";
import { CallsSwitch } from "../calls/CallsSwitch";
import { useKommuneName, useNewsPrefs, useNewsSources, useSaveNewsPrefs } from "./hooks";

/** Every kommune token in the place list (99, Christiansø too), and Grønland, which is not in it. */
const KOMMUNER = [...Object.keys(data).filter((token) => token.startsWith("kommune:")), "land:gl"];

/**
 * NYHEDER'S SETTINGS (OSO-1075), pushed from the tab's settings button and its
 * "Vælg din kommune" card: Mine kommuner (several; a search adds one, a tap
 * on a chosen one takes it off again, as the profile's place picker searches)
 * and every outlet on or off, by kind. Each change is saved at once
 * (useSaveNewsPrefs), and the tab's chips follow from the answer.
 */
export function NewsSettingsScreen() {
  const { dockSpace } = useShell();
  const tm = useT(m);
  const prefs = useNewsPrefs();
  const sources = useNewsSources();
  const save = useSaveNewsPrefs();
  const kommuneName = useKommuneName();
  const [term, setTerm] = useState("");
  const p = prefs.data;
  const needle = term.trim().toLowerCase();
  const matches = needle
    ? KOMMUNER.filter((k) => !p?.kommuner.includes(k) && kommuneName(k).toLowerCase().includes(needle)).sort((a, b) => kommuneName(a).localeCompare(kommuneName(b), "da"))
    : [];
  const toggle = (token: string) => save((p) => ({ kommuner: p.kommuner.includes(token) ? p.kommuner.filter((k) => k !== token) : [...p.kommuner, token] }));
  const setOn = (id: string, on: boolean) => save((p) => ({ mutedSourceIds: on ? p.mutedSourceIds.filter((s) => s !== id) : [...p.mutedSourceIds, id] }));
  const groups: [string, (s: NewsSource) => boolean][] = [
    [tm.nationalPress, (s) => s.kind === "press" && s.coverage === "national"],
    [tm.localPress, (s) => s.kind === "press" && s.coverage === "local"],
    [tm.police, (s) => s.kind === "police"],
  ];
  return (
    <ListScreen dockSpace={dockSpace}>
      <Stack.Screen options={{ title: tm.tabNews }} />
      {!p ? (
        prefs.isError ? <Section footer={tm.failed} /> : <Loader label={tm.loading} />
      ) : (
        <>
          <Section title={tm.myKommuner} footer={p.kommuner.length ? tm.myKommunerFooter : tm.noKommuner}>
            {p.kommuner.map((k) => (
              <CheckRow key={k} label={kommuneName(k)} checked onPress={() => toggle(k)} />
            ))}
          </Section>
          <Section title={tm.addKommune}>
            <FieldRow label={tm.search} value={term} onChangeText={setTerm} placeholder={tm.searchPlaceholder} autoCorrect={false} returnKeyType="search" />
            {matches.map((k) => (
              <CheckRow
                key={k}
                label={kommuneName(k)}
                checked={false}
                onPress={() => {
                  toggle(k);
                  setTerm("");
                }}
              />
            ))}
          </Section>
          {groups.map(([title, test], i) => (
            <Section key={title} title={title} footer={i === groups.length - 1 ? (sources.isError ? tm.failed : tm.outletsFooter) : undefined}>
              {(sources.data ?? []).filter(test).map((s) => (
                <SwitchRow key={s.id} label={s.name} value={!p.mutedSourceIds.includes(s.id)} onChange={(on) => setOn(s.id, on)} />
              ))}
            </Section>
          ))}
        </>
      )}
    </ListScreen>
  );
}

/**
 * INDSTILLINGER → KONTO'S "EKSPERIMENTELT" (OSO-1075): the person's own switch
 * for an experiment granted to them, saved on the server so it holds on every
 * device (`PUT /me/experiments/news`), then /me read again, which is what
 * puts the Nyheder tab over the feed. Only experiments the app has are
 * offered: Kanal-visning is the web's alone.
 */
export function ExperimentsSection() {
  const { me } = useShell();
  const auth = useAuthMaybe();
  const api = useApi();
  const tm = useT(m);
  const news = !!me?.experiments?.includes("news");
  // Calls (OSO-1657): granted, and this build can ring.
  const calls = !!me?.experiments?.includes("calls") && ThetaCalls != null;
  if (!news && !calls) return null;
  return (
    <Section title={tm.experimental} footer={tm.experimentalFooter}>
      {news && (
        <SwitchRow
          label={tm.tabNews}
          hint={tm.newsSwitchHint}
          value={!!me?.enabledExperiments?.includes("news")}
          onChange={async (on) => {
            await api.setExperiment("news", on);
            await auth?.refreshMe();
          }}
        />
      )}
      {calls && <CallsSwitch />}
    </Section>
  );
}
