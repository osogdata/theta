import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import type { VerifiedName } from "../auth/AuthProvider";
import { useTheme } from "../ui/theme";
import { useT } from "../i18n";
import common from "../i18n/messages/common";
import vn from "../i18n/messages/verifiedName";
import vouches from "../../../next-app/lib/i18n/messages/organisationVouches";
import { useShell } from "../shell/Shell";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { SHEET_TEXT, SheetBody } from "../ui/SheetRow";
import { Text } from "../ui/Text";
import { BadgeCheckIcon, Ionicons } from "../ui/icons";

/** Where "Læs mere" goes: the user guide's step on verification (`/om/brugervejledning`). */
const GUIDE_PATH = "/om/brugervejledning#verificering";

/**
 * THE PROFILE'S BADGES (the profile, the feed's profile card, an event
 * requester's row). Tier 1, "Bekræftet person": one green check pill however
 * the person is verified (OSO-1577); pressed, a drawer says what it does and
 * does not mean, and how (MitID, or Theta in a video meeting). Tier 2, "Navn
 * bekræftet": a blue pill with the badge check (BadgeCheckIcon) when
 * `verifiedName` is set; pressed, the promise and the source (never the legal
 * name, which is the owner's alone). Nothing for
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
  verifiedName?: { source: VerifiedName["source"] } | null;
}) {
  const t = useTheme();
  const tn = useT(vn);
  const [open, setOpen] = useState<"person" | "name" | null>(null);
  const source: "mitid" | "theta" | null = mitIdVerifiedAt ? "mitid" : thetaVerifiedAt ? "theta" : null;
  if (!source) return null;
  const close = () => setOpen(null);
  return (
    <View style={styles.pills}>
      <Pill icon={<Ionicons name="checkmark-circle" size={13} color={t.green} />} label={tn.confirmedPerson} ink={t.green} ground={t.greenBg} edge={t.greenBorder} onPress={() => setOpen("person")} />
      {verifiedName ? <Pill icon={<BadgeCheckIcon size={13} color={t.blue} />} label={tn.badge} ink={t.blue} ground={t.blueBg} edge={t.blueBorder} onPress={() => setOpen("name")} /> : null}
      <Sheet open={open !== null} onClose={close}>
        {open === "person" ? <PersonSheet source={source} onClose={close} /> : open === "name" && verifiedName ? <NameSheet name={verifiedName} onClose={close} /> : null}
      </Sheet>
    </View>
  );
}

/**
 * "Navn bekræftet" beside a name (a post's or comment's byline, a member row,
 * a search hit): the small blue check. Pressed, the promise in a drawer.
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
        <BadgeCheckIcon size={size} color={t.blue} />
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)}>
        {open ? <NameSheet onClose={() => setOpen(false)} /> : null}
      </Sheet>
    </>
  );
}

/**
 * "VERIFICERET AF <ORGANISATION>" (backend drizzle/0216): the organisations
 * that vouch for the person, a grey chip each, beside the green and blue
 * pills. The web's chip (OrganisationBadge.tsx) in the app. Not a button: it
 * says all it has to say. Nothing when nobody vouches (and from an older
 * server, which does not send the field).
 */
export function VouchedByBadges({ vouchedBy }: { vouchedBy?: readonly { id: number; name: string }[] }) {
  const t = useTheme();
  const tv = useT(vouches);
  if (!vouchedBy?.length) return null;
  return (
    <View style={styles.pills}>
      {vouchedBy.map((o) => (
        <View key={o.id} style={[styles.pill, styles.chip, { backgroundColor: t.fill, borderColor: t.border }]}>
          {/* Its full size beside a name that wraps. */}
          <View style={styles.chipIcon}>
            <BadgeCheckIcon size={13} color={t.muted} />
          </View>
          <Text style={{ color: t.muted, fontSize: 13, fontWeight: "500", flexShrink: 1 }}>{tv.vouchedBy(o.name)}</Text>
        </View>
      ))}
    </View>
  );
}

/** A pill to press: its colour pair, and an edge in its own colour so it reads as a control in every look. */
function Pill({ icon, label, ink, ground, edge, onPress }: { icon: ReactNode; label: string; ink: string; ground: string; edge: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} hitSlop={10} accessibilityRole="button" accessibilityLabel={label} style={[styles.pill, { backgroundColor: ground, borderColor: edge }]}>
      {icon}
      <Text style={{ color: ink, fontSize: 13, fontWeight: "500" }}>{label}</Text>
    </Pressable>
  );
}

/** Tier 1's drawer: what the green pill does and does not promise, and how this person was confirmed. */
function PersonSheet({ source, onClose }: { source: "mitid" | "theta"; onClose: () => void }) {
  const t = useTheme();
  const tn = useT(vn);
  return (
    <BadgeSheet title={tn.confirmedPerson} onClose={onClose}>
      <Text style={[styles.text, { color: t.text }]}>{tn.personPromise}</Text>
      <SourceLine icon={source === "mitid" ? "checkmark" : "shield-checkmark"} text={source === "mitid" ? tn.withMitid : tn.byThetaMeeting} />
    </BadgeSheet>
  );
}

/** Tier 2's drawer: the promise; on the profile also the source. Never the legal name (2026-12-10). */
function NameSheet({ name, onClose }: { name?: { source: VerifiedName["source"] }; onClose: () => void }) {
  const t = useTheme();
  const tn = useT(vn);
  return (
    <BadgeSheet title={tn.badge} onClose={onClose}>
      <Text style={[styles.text, { color: t.text }]}>{tn.namePromise}</Text>
      {name ? (
        <SourceLine icon={name.source === "mitid" ? "checkmark" : "shield-checkmark"} text={name.source === "mitid" ? tn.sourceMitid : tn.sourceTheta} />
      ) : null}
    </BadgeSheet>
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

/** The drawer's words, then "Læs mere" (the user guide) and Luk. Drawn at the app's top, where the shell reaches. */
function BadgeSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const tn = useT(vn);
  const tc = useT(common);
  const { openPath } = useShell();
  return (
    <SheetBody title={title}>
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
    </SheetBody>
  );
}

const styles = StyleSheet.create({
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignSelf: "flex-start" },
  pill: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 12, borderWidth: 1 },
  // A long organisation name wraps inside its chip.
  chip: { maxWidth: "100%" },
  chipIcon: { flexShrink: 0 },
  text: SHEET_TEXT,
  source: { flexDirection: "row", alignItems: "center", gap: 8 },
});
