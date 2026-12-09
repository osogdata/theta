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
import { EDGE } from "../ui/layout";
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

  const save = async (keep: number[]) => {
    if (busy) return;
    if (offer && Date.now() - offer.at > OFFER_MS) {
      clear();
      Alert.alert(tn.sectionTitle, tn.expired);
      return;
    }
    setBusy(true);
    try {
      await api.putVerifiedName(offer ? { token: offer.token, keep } : { keep });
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
    // An offer starts with every word kept; a re-pick on the words shown now, when they are found in order.
    const initial = (!offer && shownIndexes(words, `${shown.firstName ?? ""} ${shown.lastName ?? ""}`)) || words.map((_, i) => i);
    // Right after "Verificér med navn" the way out is "Spring over": nothing is stored, and Indstillinger offers it again.
    const cancelLabel = offer?.afterVerify ? tn.skip : tn.cancel;
    return <NamePicker key={words.join(" ")} words={words} initial={initial} busy={busy} cancelLabel={cancelLabel} onSave={(k) => void save(k)} onCancel={cancel} />;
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
 * The indexes of `shownName`'s words in `words`, each found after the one
 * before it; null when one is missing or fewer than two are found.
 */
function shownIndexes(words: string[], shownName: string): number[] | null {
  const wanted = shownName.trim().split(/\s+/).filter(Boolean);
  const out: number[] = [];
  let from = 0;
  for (const w of wanted) {
    const i = words.findIndex((x, j) => j >= from && x.toLocaleLowerCase() === w.toLocaleLowerCase());
    if (i < 0) return null;
    out.push(i);
    from = i + 1;
  }
  return out.length >= 2 ? out : null;
}

/**
 * Choose the shown name: the legal name's words as a row of chips, each one
 * button that leaves the word out or keeps it. At least two stay kept; the
 * last kept word is the last name. Under them, the name as it will read, its
 * last name, then Gem or Annuller.
 */
function NamePicker({
  words,
  initial,
  busy,
  cancelLabel,
  onSave,
  onCancel,
}: {
  words: string[];
  initial: number[];
  busy: boolean;
  cancelLabel: string;
  onSave: (keep: number[]) => void;
  onCancel: () => void;
}) {
  const tn = useT(vn);
  const t = useTheme();
  const [kept, setKept] = useState<ReadonlySet<number>>(() => new Set(initial));
  const keep = words.map((_, i) => i).filter((i) => kept.has(i));
  const atMinimum = keep.length <= 2;
  const toggle = (i: number) => {
    if (busy) return;
    if (kept.has(i) && atMinimum) return;
    setKept((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  };
  const preview = keep.map((i) => words[i]).join(" ");
  const lastName = words[keep[keep.length - 1]] ?? "";
  return (
    <>
      <Section title={tn.pickerTitle} footer={tn.pickerExplained} />
      <View style={styles.chips}>
        {words.map((w, i) => (
          <WordChip key={i} word={w} kept={kept.has(i)} locked={kept.has(i) && atMinimum} disabled={busy} onPress={() => toggle(i)} />
        ))}
      </View>
      {atMinimum ? <Text style={[styles.hint, { color: t.muted }]}>{tn.keepTwo}</Text> : null}
      <View accessibilityLiveRegion="polite">
        <Section footer={tn.lastNameIs(lastName)}>
          <ValueRow label={tn.preview} value={preview} />
        </Section>
      </View>
      <Section>
        <ButtonRow label={busy ? tn.saving : tn.save} busy={busy} onPress={() => onSave(keep)} />
        <ButtonRow label={cancelLabel} disabled={busy} onPress={onCancel} />
      </Section>
    </>
  );
}

/**
 * One word of the legal name. Kept: a solid edge, the blue ground and a ×.
 * Left out: a dashed edge, no ground, the word struck through and a +. So
 * the state is told by edge, strike-through and icon, not colour alone.
 * `locked`: one of the last two kept, which cannot be removed.
 */
function WordChip({ word, kept, locked, disabled, onPress }: { word: string; kept: boolean; locked: boolean; disabled: boolean; onPress: () => void }) {
  const t = useTheme();
  const tn = useT(vn);
  const ink = kept ? t.blue : t.muted;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={kept ? tn.removeWord(word) : tn.showWordAgain(word)}
      accessibilityState={{ disabled: locked || disabled }}
      style={({ pressed }) => [
        styles.chip,
        kept ? { borderStyle: "solid", borderColor: t.blue, backgroundColor: t.blueBg } : { borderStyle: "dashed", borderColor: t.subtle, backgroundColor: "transparent" },
        pressed && !locked && { opacity: 0.7 },
        disabled && { opacity: 0.5 },
      ]}
    >
      <Text style={[styles.word, { color: ink }, !kept && styles.struck]}>{word}</Text>
      <Ionicons name={kept ? "close" : "add"} size={18} color={ink} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: -12, marginHorizontal: EDGE + 16, marginBottom: 12 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, paddingLeft: 14, paddingRight: 10, borderRadius: 22, borderWidth: 1.5 },
  word: { fontSize: 16, fontWeight: "500" },
  struck: { textDecorationLine: "line-through" },
  hint: { fontSize: 13, lineHeight: 18, marginHorizontal: EDGE + 16, marginBottom: 12 },
});
