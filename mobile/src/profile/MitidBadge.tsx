import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import type { VerifiedName } from "../auth/AuthProvider";
import { useTheme } from "../ui/theme";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import verification from "../i18n/messages/verification";
import vn from "../i18n/messages/verifiedName";
import { useShell } from "../shell/Shell";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { SheetTitle } from "../ui/SheetRow";
import { Text } from "../ui/Text";
import { Ionicons } from "../ui/icons";

/** Where "Læs mere" goes: the user guide's step on verification (`/om/brugervejledning`). */
const GUIDE_PATH = "/om/brugervejledning#verificering";

/**
 * THE PROFILE'S BADGES (the profile, the feed's profile card, an event
 * requester's row). Tier 1, "Verificeret person": one green pill however the
 * person is verified (OSO-1577); pressed, a drawer says how (MitID, or Theta
 * in a meeting). Tier 2, "Navn bekræftet": a blue id-card pill when
 * `verifiedName` is set; pressed, the promise, the source and the full legal
 * name, which is shown nowhere but here and on the profile card. Nothing for
 * somebody not verified. `thetaVerifiedAt` is optional: a server from before
 * the rule does not send it.
 */
export function VerifiedBadge({
  mitIdVerifiedAt,
  thetaVerifiedAt,
  verifiedName,
}: {
  mitIdVerifiedAt?: string | null;
  thetaVerifiedAt?: string | null;
  /** Only the profile and its card have it (optional: older servers omit it). */
  verifiedName?: VerifiedName | null;
}) {
  const t = useTheme();
  const tn = useT(vn);
  const [open, setOpen] = useState<"person" | "name" | null>(null);
  const source: "mitid" | "theta" | null = mitIdVerifiedAt ? "mitid" : thetaVerifiedAt ? "theta" : null;
  if (!source) return null;
  const close = () => setOpen(null);
  return (
    <View style={styles.pills}>
      <Pill icon={source === "mitid" ? "checkmark" : "shield-checkmark"} label={tn.verifiedPerson} ink={t.green} ground={t.greenBg} edge={t.greenBorder} onPress={() => setOpen("person")} />
      {verifiedName ? <Pill icon="id-card" label={tn.badge} ink={t.blue} ground={t.blueBg} edge={t.blueBorder} onPress={() => setOpen("name")} /> : null}
      <Sheet open={open !== null} onClose={close}>
        {open === "person" ? <PersonSheet source={source} onClose={close} /> : open === "name" && verifiedName ? <NameSheet name={verifiedName} onClose={close} /> : null}
      </Sheet>
    </View>
  );
}

/**
 * "Navn bekræftet" beside a name (a post's or comment's byline, a member row,
 * a search hit): the small blue id-card. Pressed, the promise in a drawer.
 * Its full legal name is the profile's alone, so it is not said here. In a
 * row that is a button of its own, the row's label says "Navn bekræftet" too
 * (a screen reader reads the row as one).
 */
export function NameBadge({ size = 14 }: { size?: number }) {
  const t = useTheme();
  const tn = useT(vn);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable onPress={() => setOpen(true)} hitSlop={Math.max(8, (44 - size) / 2)} accessibilityRole="button" accessibilityLabel={tn.badge}>
        <Ionicons name="id-card" size={size} color={t.blue} />
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)}>
        {open ? <NameSheet onClose={() => setOpen(false)} /> : null}
      </Sheet>
    </>
  );
}

/** A pill to press: its colour pair, and an edge in its own colour so it reads as a control in every look. */
function Pill({ icon, label, ink, ground, edge, onPress }: { icon: "checkmark" | "shield-checkmark" | "id-card"; label: string; ink: string; ground: string; edge: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} hitSlop={10} accessibilityRole="button" accessibilityLabel={label} style={[styles.pill, { backgroundColor: ground, borderColor: edge }]}>
      <Ionicons name={icon} size={13} color={ink} />
      <Text style={{ color: ink, fontSize: 13, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

/** Tier 1's drawer: what the green pill promises, and how this person was verified. */
function PersonSheet({ source, onClose }: { source: "mitid" | "theta"; onClose: () => void }) {
  const t = useTheme();
  const tn = useT(vn);
  const tv = useT(verification);
  return (
    <SheetBody title={tn.verifiedPerson} onClose={onClose}>
      <Text style={[styles.text, { color: t.text }]}>{tn.personPromise}</Text>
      <SourceLine icon={source === "mitid" ? "checkmark" : "shield-checkmark"} text={source === "mitid" ? tn.withMitid : tv.verifiedByTheta} />
    </SheetBody>
  );
}

/** Tier 2's drawer: the promise; on the profile also the source and the full name. */
function NameSheet({ name, onClose }: { name?: VerifiedName; onClose: () => void }) {
  const t = useTheme();
  const tn = useT(vn);
  return (
    <SheetBody title={tn.badge} onClose={onClose}>
      <Text style={[styles.text, { color: t.text }]}>{tn.namePromise}</Text>
      {name ? (
        <>
          <SourceLine icon={name.source === "mitid" ? "checkmark" : "shield-checkmark"} text={name.source === "mitid" ? tn.sourceMitid : tn.sourceTheta} />
          <Text selectable style={[styles.text, { color: t.text, fontWeight: "600" }]}>
            {tn.fullName(name.legalName)}
          </Text>
        </>
      ) : null}
    </SheetBody>
  );
}

function SourceLine({ icon, text }: { icon: "checkmark" | "shield-checkmark"; text: string }) {
  const t = useTheme();
  return (
    <View style={styles.source}>
      <Ionicons name={icon} size={16} color={t.green} />
      <Text style={[styles.text, { color: t.text, flexShrink: 1 }]}>{text}</Text>
    </View>
  );
}

/** The drawer's frame: title, the words, "Læs mere" (the user guide) and Luk. Drawn at the app's top, where the shell reaches. */
function SheetBody({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const tn = useT(vn);
  const tc = useT(common);
  const { openPath } = useShell();
  return (
    <View style={styles.sheet}>
      <SheetTitle>{title}</SheetTitle>
      <View style={styles.body}>
        {children}
        <Button
          label={tn.readMore}
          variant="secondary"
          onPress={() => {
            onClose();
            openPath(GUIDE_PATH);
          }}
        />
        <Button label={tc.close} variant="outline" onPress={onClose} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignSelf: "flex-start" },
  pill: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12, borderWidth: 1 },
  sheet: { paddingBottom: 12 },
  body: { paddingHorizontal: 32, gap: 12 },
  text: { fontSize: 15, lineHeight: 21 },
  source: { flexDirection: "row", alignItems: "center", gap: 8 },
});
