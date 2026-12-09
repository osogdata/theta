import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";

import { useAuthMaybe, type Me, type VerifiedName } from "../auth/AuthProvider";
import { serverMessage } from "../comments/hooks";
import { useApi } from "../dm/hooks";
import { useT } from "../i18n";
import vn from "../i18n/messages/verifiedName";
import { profileKey } from "../profile/hooks";
import { useConfirm } from "../ui/confirm";
import { Ionicons } from "../ui/icons";
import { ButtonRow, Section, ValueRow } from "../ui/List";
import { Text } from "../ui/Text";
import { useTheme } from "../ui/theme";
import { useToast } from "../ui/Toast";
import { useNameOffer, type MitidPurpose } from "./mitid";

/** The offer's token lasts ten minutes on the server. */
const OFFER_MS = 10 * 60_000;

/**
 * "BEKRÆFTET NAVN" (tier 2) on Indstillinger › Verificering, for a verified
 * person. Off and MitID-verified: "Vis bekræftet navn" runs MitID for its
 * name (./mitid.ts, purpose "name"), whose words come back as an offer the
 * picker shows. Off and verified by Theta only: Theta confirms the name from
 * an ID, so there is only the sentence saying so. On: the legal name and the
 * shown name, "Skift viste navn" (the picker over the stored legal name, no
 * token) and "Slå fra" (the 30-day name wait starts). /me is read again
 * after each change.
 */
export function ConfirmedNameSection({
  me,
  verifiedName,
  viaMitid,
  shown,
  mitid,
}: {
  me: Me;
  verifiedName: VerifiedName | null;
  /** Verified with MitID: the name can be read from it. */
  viaMitid: boolean;
  /** The profile's two halves, to start a re-pick on the words shown now. */
  shown: { firstName: string | null; lastName: string | null };
  mitid: { busy: boolean; start: (web?: undefined, purpose?: MitidPurpose) => Promise<void> };
}) {
  const tn = useT(vn);
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const { confirm } = useConfirm();
  const refreshMe = useAuthMaybe()?.refreshMe;
  const { offer, clear } = useNameOffer();
  const [repick, setRepick] = useState(false);
  const [busy, setBusy] = useState(false);

  const reread = async () => {
    await Promise.all([refreshMe?.(), qc.invalidateQueries({ queryKey: profileKey(me.id) })]);
  };
  const refused = (e: unknown) => Alert.alert(tn.sectionTitle, serverMessage(e, tn.failed));

  const save = async (first: number, last: number) => {
    if (busy) return;
    if (offer && Date.now() - offer.at > OFFER_MS) {
      clear();
      Alert.alert(tn.sectionTitle, tn.expired);
      return;
    }
    setBusy(true);
    try {
      await api.putVerifiedName(offer ? { token: offer.token, first, last } : { first, last });
      clear();
      setRepick(false);
      toast(tn.saved);
    } catch (e) {
      refused(e);
    } finally {
      await reread();
      setBusy(false);
    }
  };

  const turnOff = () =>
    confirm(tn.turnOffTitle, tn.turnOffBody, tn.turnOff, async () => {
      setBusy(true);
      try {
        await api.deleteVerifiedName();
        toast(tn.turnedOff);
      } catch (e) {
        refused(e);
      } finally {
        await reread();
        setBusy(false);
      }
    });

  // The words to pick from: MitID's offer, or the stored legal name's for a re-pick.
  const words = offer ? offer.words : repick && verifiedName ? verifiedName.legalName.trim().split(/\s+/) : null;
  if (words) {
    const cancel = () => {
      clear();
      setRepick(false);
    };
    if (words.length < 2) {
      return (
        <Section title={tn.sectionTitle} footer={tn.tooFewWords}>
          <ButtonRow label={tn.cancel} onPress={cancel} />
        </Section>
      );
    }
    // A re-pick starts on the words shown now; an offer on the first and the last word.
    const at = (w: string | null, from: "start" | "end") => (w ? (from === "start" ? words.indexOf(w) : words.lastIndexOf(w)) : -1);
    const startFirst = !offer ? at(shown.firstName, "start") : -1;
    const startLast = !offer ? at(shown.lastName, "end") : -1;
    const initial = startFirst >= 0 && startLast > startFirst ? { first: startFirst, last: startLast } : { first: 0, last: words.length - 1 };
    return <NamePicker key={words.join(" ")} words={words} initial={initial} busy={busy} onSave={(f, l) => void save(f, l)} onCancel={cancel} />;
  }

  if (verifiedName) {
    return (
      <>
        <Section title={tn.sectionTitle} footer={tn.onExplained}>
          <ValueRow icon="id-card-outline" label={tn.legalName} value={verifiedName.legalName} />
          <ValueRow label={tn.shownName} value={me.name ?? ""} />
        </Section>
        <Section>
          <ButtonRow label={tn.change} disabled={busy} onPress={() => setRepick(true)} />
          <ButtonRow label={tn.turnOff} destructive busy={busy} onPress={turnOff} />
        </Section>
      </>
    );
  }

  if (!viaMitid) return <Section title={tn.sectionTitle} footer={tn.offTheta} />;
  return (
    <Section title={tn.sectionTitle} footer={tn.offExplained}>
      <ButtonRow label={tn.turnOn} icon="id-card-outline" busy={mitid.busy} onPress={() => void mitid.start(undefined, "name")} />
    </Section>
  );
}

/**
 * Choose the shown name: "Fornavn" from any word but the last, "Efternavn"
 * from the words after it, the name as it will read, then Gem or Annuller.
 * A chosen word has a filled tick as well as its tint, and says "selected".
 */
function NamePicker({
  words,
  initial,
  busy,
  onSave,
  onCancel,
}: {
  words: string[];
  initial: { first: number; last: number };
  busy: boolean;
  onSave: (first: number, last: number) => void;
  onCancel: () => void;
}) {
  const tn = useT(vn);
  const [first, setFirst] = useState(initial.first);
  const [last, setLast] = useState(initial.last);
  const pickFirst = (i: number) => {
    setFirst(i);
    // The last name must come after the first: moved on to the last word when it no longer does.
    if (last <= i) setLast(words.length - 1);
  };
  const preview = `${words[first]} ${words[last]}`;
  return (
    <>
      <Section title={tn.pickerTitle} footer={tn.pickerExplained} />
      <Section title={tn.firstHeading}>
        {words.slice(0, -1).map((w, i) => (
          <WordRow key={`f${i}`} word={w} selected={i === first} disabled={busy} onPress={() => pickFirst(i)} />
        ))}
      </Section>
      <Section title={tn.lastHeading}>
        {words.map((w, i) => (i > first ? <WordRow key={`l${i}`} word={w} selected={i === last} disabled={busy} onPress={() => setLast(i)} /> : null))}
      </Section>
      <View accessibilityLiveRegion="polite">
        <Section>
          <ValueRow label={tn.preview} value={preview} />
        </Section>
      </View>
      <Section>
        <ButtonRow label={busy ? tn.saving : tn.save} busy={busy} onPress={() => onSave(first, last)} />
        <ButtonRow label={tn.cancel} disabled={busy} onPress={onCancel} />
      </Section>
    </>
  );
}

/** One word to choose. Chosen: tinted, bold and ticked, so it is not told by colour alone. */
function WordRow({ word, selected, disabled, onPress }: { word: string; selected: boolean; disabled: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={word}
      accessibilityState={{ selected, disabled }}
      style={({ pressed }) => [styles.row, selected && { backgroundColor: t.primaryMuted }, pressed && { backgroundColor: t.surface2 }, disabled && { opacity: 0.5 }]}
    >
      <Text style={[styles.word, { color: selected ? t.primary : t.text, fontWeight: selected ? "600" : "400" }]}>{word}</Text>
      <Ionicons name={selected ? "checkmark-circle" : "ellipse-outline"} size={22} color={selected ? t.primary : t.subtle} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: 16, paddingVertical: 10 },
  word: { flex: 1, fontSize: 16 },
});
