import { Children, createContext, Fragment, isValidElement, useContext, useEffect, useState, type ReactNode, type Ref } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
  type Text as RNText,
  type TextInput as RNTextInput,
  type TextInputProps,
} from "react-native";

import { useTheme } from "./theme";
import { useT } from "../i18n";
import m from "../i18n/messages/ui";
import { PasswordInput } from "./PasswordInput";
import { DrawerPressable } from "./SheetRow";
import { Text, TextInput } from "./Text";
import { Switch, rowSwitchState } from "./Switch";
import { useToast } from "./Toast";
import { Ionicons } from "./icons";
import { LiveText } from "./LiveText";
import { EDGE } from "./layout";
import { useLook } from "../settings/appearance";

/**
 * THE SETTINGS LIST (spec 2026-09-25 §0.2): iOS Settings' grouped inset
 * sections, the shape of every settings-like screen in the app — personal
 * settings, group admin, forms. One row, one thing; help text in the section
 * footer. Extend these rather than styling a row by hand.
 */

/** The grouped background, scrolling. Pads for the dock unless told the screen has none. `ref`: to scroll it (a wizard's next step starts at the top). */
export function ListScreen({ children, dockSpace = 0, contentContainerStyle, ...rest }: ScrollViewProps & { dockSpace?: number; ref?: Ref<ScrollView> }) {
  const t = useTheme();
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      // The web's page ground (gray-100 / gray-950), with its cards on it.
      style={{ backgroundColor: t.ground }}
      contentContainerStyle={[{ paddingVertical: 12, paddingBottom: 24 + dockSpace }, contentContainerStyle]}
      {...rest}
    >
      {children}
    </ScrollView>
  );
}

/**
 * Set by the drawer (src/ui/Sheet.tsx) around what it shows. There a card is
 * white on white — on a page it lies on the grey ground — so only its edge
 * shows where it is, and a faint one left the rows' insets to catch the eye
 * (Thea, 2026-11-18): it is drawn as clearly as a field's.
 */
export const OnDrawer = createContext(false);

/** A row's press: in a drawer its pressed look ends as the finger lifts (`DrawerPressable`). */
function useRowPressable() {
  return useContext(OnDrawer) ? DrawerPressable : Pressable;
}

/**
 * One inset card of rows, hairlines between them; `footer` is the help text
 * under it. Without rows it is just its text — a screen's explanatory paragraph
 * or a loading/error line, set like the rest.
 */
/**
 * `titleRef`: for a screen reader's focus, when a section appears under it.
 * `titleLabel`: the title as a screen reader says it, where the shown one has a sign it would misread ("Arrangør *").
 */
export function Section({ title, titleLabel, footer, titleRef, children }: { title?: string; titleLabel?: string; footer?: ReactNode; titleRef?: Ref<RNText>; children?: ReactNode }) {
  const t = useTheme();
  const onDrawer = useContext(OnDrawer);
  // Falsy children (`{can && <Row/>}`) leave no separator behind.
  const rows = Children.toArray(children).filter(isValidElement);
  if (rows.length === 0 && !footer) return null;
  return (
    <View style={styles.section}>
      {title ? (
        <Text ref={titleRef} accessibilityRole="header" accessibilityLabel={titleLabel} style={[styles.sectionTitle, { color: t.muted }]}>
          {title}
        </Text>
      ) : null}
      {rows.length > 0 && (
        <View style={[styles.card, { backgroundColor: t.card, borderColor: onDrawer ? t.inputBorder : t.cardBorder }, onDrawer && styles.cardOnDrawer]}>
          {rows.map((row, i) => (
            <Fragment key={row.key ?? i}>
              {i > 0 && <View style={[styles.separator, { backgroundColor: onDrawer ? t.fieldBorder : t.border }]} />}
              {row}
            </Fragment>
          ))}
        </View>
      )}
      {footer ? typeof footer === "string" ? <Text style={[styles.footer, { color: t.muted }]}>{footer}</Text> : footer : null}
    </View>
  );
}

/** A section's heading with nothing under it in a card: a list of cards of its own follows (the moderation queue). */
export function SectionHeading({ title, asTyped }: { title: string; asTyped?: boolean }) {
  const t = useTheme();
  return (
    // `asTyped`: not in capitals, for a title holding the reader's own words (a search).
    <Text accessibilityRole="header" style={[styles.sectionTitle, styles.headingAlone, asTyped && { textTransform: "none" }, { color: t.muted }]}>
      {title}
    </Text>
  );
}

type RowBase = {
  label: string;
  /** A second line under the label (for a row whose meaning needs it; prefer the section footer). */
  hint?: string;
  icon?: keyof typeof Ionicons.glyphMap;
  disabled?: boolean;
  accessibilityHint?: string;
};

/** A row that opens something: label, an optional value and badge, a chevron. */
export function NavRow({ label, hint, icon, value, valueLines, badge, onPress, disabled, accessibilityHint, accessibilityLabel, external, leading }: RowBase & {
  value?: string;
  /** Only for a summary of longer text (a description): the value stops after this many lines. A setting's value is never cut. */
  valueLines?: number;
  badge?: number;
  onPress: () => void;
  /** Opens the web: an arrow out instead of the chevron. */
  external?: boolean;
  /** Drawn before the label in place of an icon — a person's avatar. */
  leading?: ReactNode;
  /** What the row is called to a screen reader, where the hint already says what the badge counts. */
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const RowPressable = useRowPressable();
  const tm = useT(m);
  const count = badge && badge > 0 ? badge : 0;
  return (
    <RowPressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      // The hint too, last (what is waiting is said before it): the label replaces the row's text, so a line left out of it is never read.
      accessibilityLabel={accessibilityLabel ?? [label, value, count ? tm.waiting(count) : "", hint].filter(Boolean).join(", ")}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface2 }, disabled && { opacity: 0.5 }]}
    >
      {leading}
      <LabelValue label={label} hint={hint} icon={icon} value={value} valueLines={valueLines} />
      {count > 0 && (
        <View style={[styles.badge, { backgroundColor: t.primary }]}>
          <Text style={[styles.badgeText, { color: t.primaryText }]}>{count > 99 ? "99+" : count}</Text>
        </View>
      )}
      <Ionicons name={external ? "open-outline" : "chevron-forward"} size={external ? 16 : 18} color={t.subtle} />
    </RowPressable>
  );
}

/**
 * A switch that saves the moment it changes (§0.3): it shows the new value at
 * once, and if `onChange` rejects it snaps back and a toast says so. The caller
 * writes the saved document into its cache before resolving; `value` arriving
 * is what ends the optimistic state.
 */
export function SwitchRow({ label, hint, icon, value, onChange, disabled, accessibilityHint, accessibilityLabel, failure, locked }: RowBase & {
  value: boolean;
  onChange: (next: boolean) => Promise<unknown> | void;
  /** What the switch is called to a screen reader, where the visible label repeats (one per list row). */
  accessibilityLabel?: string;
  /** The web's own error text, where it has one. */
  failure?: string;
  /**
   * Set elsewhere and not changeable here (the phone's own Fed tekst or
   * contrast setting, Udseende): disabled, but drawn at full strength, since
   * whoever has it on is the reader who most needs to read it.
   */
  locked?: boolean;
}) {
  const tm = useT(m);
  const toast = useToast();
  const [pending, setPending] = useState<boolean | null>(null);
  // The saved value came in (or changed underneath): nothing is pending any more.
  useEffect(() => setPending(null), [value]);
  const shown = pending ?? value;
  const change = async (next: boolean) => {
    setPending(next);
    try {
      await onChange(next);
    } catch {
      setPending(null);
      toast(failure ?? tm.changeNotSaved);
    }
  };
  return (
    <View style={[styles.row, disabled && { opacity: 0.5 }]}>
      {/* The switch carries the label and hint: VoiceOver reads the row once, as one control. */}
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.labelWrap}>
        <Label label={label} hint={hint} icon={icon} />
      </View>
      <Switch
        value={shown}
        onValueChange={change}
        {...rowSwitchState(disabled, locked)}
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityHint={accessibilityHint ?? hint}
      />
    </View>
  );
}

/**
 * One of a set (a radio group's option): a checkmark on the chosen one. Wrap
 * the set in a `Section`. `tag`: a small pill after the text, marking one
 * option ("Forslag", Opret gruppe's wizard).
 */
export function ChoiceRow({ label, hint, icon, selected, onPress, disabled, accessibilityHint, tag, spoken, lang, leading }: RowBase & {
  selected: boolean;
  onPress: () => void;
  tag?: string;
  /** Drawn before the label in place of an icon — a person's avatar, as NavRow's. */
  leading?: ReactNode;
  /** What a screen reader hears instead of the label and hint (a path is read with commas, not "›"). */
  spoken?: string;
  /** When the label is in another language than the app ("English" in Danish): VoiceOver reads it in that voice. */
  lang?: string;
}) {
  const t = useTheme();
  const RowPressable = useRowPressable();
  return (
    <RowPressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityLabel={spoken}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLanguage={lang}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface2 }, disabled && { opacity: 0.5 }]}
    >
      {leading}
      <Label label={label} hint={hint} icon={icon} />
      {tag ? <Text style={[styles.tag, { color: t.primary, backgroundColor: t.primaryMuted }]}>{tag}</Text> : null}
      {selected && <Ionicons name="checkmark" size={20} color={t.primary} />}
    </RowPressable>
  );
}

/**
 * One item of a checklist — any number ticked, unlike `ChoiceRow`'s one: a
 * filled tick when on, an empty ring when off, so an unticked item still reads
 * as something to tick. `"mixed"`: an item standing for several, some of them
 * ticked (a notification type whose channels are partly off, OSO-1640).
 */
export function CheckRow({ label, hint, icon, checked, onPress, disabled, accessibilityHint }: RowBase & { checked: boolean | "mixed"; onPress: () => void }) {
  const t = useTheme();
  const RowPressable = useRowPressable();
  return (
    <RowPressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="checkbox"
      // The name is the words, always: left to Android, a row once "mixed" was read out as "mixed" for good.
      accessibilityLabel={[label, hint].filter(Boolean).join(", ")}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ checked, disabled }}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface2 }, disabled && { opacity: 0.5 }]}
    >
      <Label label={label} hint={hint} icon={icon} />
      <Ionicons name={checked === "mixed" ? "remove-circle" : checked ? "checkmark-circle" : "ellipse-outline"} size={24} color={checked ? t.primary : t.subtle} />
    </RowPressable>
  );
}

/** A value to read (and copy), not to change — or, with only a `hint`, a status line. Never cut (`LabelValue`). */
export function ValueRow({ label, value, hint, icon }: { label: string; value?: string; hint?: string; icon?: RowBase["icon"] }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={[label, value, hint].filter(Boolean).join(", ")}>
      <LabelValue label={label} hint={hint} icon={icon} value={value} selectable />
    </View>
  );
}

/** An action: centred-left text in the brand colour, red when destructive; a spinner while `busy`. */
export function ButtonRow({ label, onPress, destructive, disabled, busy, icon, accessibilityHint, expanded }: {
  label: string;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  busy?: boolean;
  icon?: RowBase["icon"];
  accessibilityHint?: string;
  /** A row that shows or hides what follows it: said as expanded or collapsed. */
  expanded?: boolean;
}) {
  const t = useTheme();
  const RowPressable = useRowPressable();
  const color = destructive ? t.danger : t.primary;
  return (
    <RowPressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      // Its words, not its children: the icon's glyph read first (", Del"), and Android's stale "busy" after the spinner (Button's).
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: disabled || busy, busy, expanded }}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.surface2 }, (disabled || busy) && { opacity: 0.5 }]}
    >
      {icon && <Ionicons name={icon} size={20} color={color} />}
      <Text style={[styles.label, { color, fontWeight: "500", flex: 1 }]}>{label}</Text>
      {busy && <ActivityIndicator color={color} />}
    </RowPressable>
  );
}

/**
 * A labelled text field inside a section (forms: Redigér profil, Skift
 * adgangskode). A `secureTextEntry` field is a PasswordInput, with its eye;
 * `sending` hides the password again. `ref` reaches the input (to focus the
 * field an error is about). `hint` is a line under the field, as a SwitchRow's
 * (pass it as `accessibilityHint` too for it to be read with the field).
 */
export function FieldRow({
  label,
  hint,
  error,
  errorQuietOnIos,
  multiline,
  style,
  secureTextEntry,
  sending,
  labelHidden,
  ...input
}: TextInputProps & {
  label: string;
  hint?: string;
  error?: string | null;
  /**
   * Not said by the row on iOS (`LiveText`'s `quietOnIos`): the screen says it at
   * the press that showed it, or it comes and goes as you type, where
   * VoiceOver would cut into the letters typed.
   */
  errorQuietOnIos?: boolean;
  sending?: boolean;
  /**
   * Said, not shown: a search box whose placeholder says what it is for. That
   * placeholder is drawn here, on one line ending in "…": Android wraps a long
   * one onto a second line, even in a one-line field, and the box cuts it off.
   */
  labelHidden?: boolean;
  ref?: Ref<RNTextInput>;
}) {
  const t = useTheme();
  return (
    <View style={[styles.field, multiline && { alignItems: "stretch" }]}>
      {labelHidden ? null : <Text style={[styles.fieldLabel, { color: t.muted }]}>{label}</Text>}
      {secureTextEntry ? (
        <PasswordInput accessibilityLabel={label} sending={sending} style={[styles.input, { color: t.text }, style]} {...input} />
      ) : (
        <View>
          <TextInput
            accessibilityLabel={label}
            accessibilityHint={labelHidden ? input.placeholder : undefined}
            multiline={multiline}
            style={[styles.input, { color: t.text }, multiline && styles.multiline, labelHidden && styles.flush, style]}
            {...input}
            placeholder={labelHidden ? undefined : input.placeholder}
          />
          {labelHidden && !input.value ? (
            <View pointerEvents="none" style={styles.placeholder}>
              <Text numberOfLines={1} style={[styles.placeholderText, { color: t.placeholder }]}>
                {input.placeholder}
              </Text>
            </View>
          ) : null}
        </View>
      )}
      {hint ? (
        <Text importantForAccessibility="no" accessibilityElementsHidden style={[styles.hint, { color: t.muted }]}>
          {hint}
        </Text>
      ) : null}
      {error ? (
        <LiveText quietOnIos={errorQuietOnIos} style={[styles.fieldError, { color: t.danger }]}>
          {error}
        </LiveText>
      ) : null}
    </View>
  );
}

/** `style`: the words' box, a share of the row unless told otherwise. */
function Label({ label, hint, icon, style }: { label: string; hint?: string; icon?: RowBase["icon"]; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return (
    <>
      {icon && <Ionicons name={icon} size={20} color={t.muted} />}
      <View style={style ?? { flex: 1 }}>
        <Text style={[styles.label, { color: t.text }]}>{label}</Text>
        {hint ? <Text style={[styles.hint, { color: t.muted }]}>{hint}</Text> : null}
      </View>
    </>
  );
}

/**
 * A LABEL AND ITS VALUE, NEVER CUT (OSO-1339; NavRow, ValueRow). At the usual
 * text sizes the value sits beside the label in at most half the row, as iOS
 * Settings', wrapping there rather than cut. Enlarged (the phone's × Udseende's
 * past 1.3), half a row is a few letters: the value goes beside the label
 * while both fit on one line, else to its own line under the label, in full.
 * The icon stays outside the wrap, so the dropped value lines up under the label.
 * `valueLines`: only for a summary of longer text (a description).
 */
function LabelValue({ label, hint, icon, value, selectable, valueLines }: { label: string; hint?: string; icon?: RowBase["icon"]; value?: string; selectable?: boolean; valueLines?: number }) {
  const t = useTheme();
  const enlarged = useWindowDimensions().fontScale * useLook().scale > 1.3;
  if (!value) return <Label label={label} hint={hint} icon={icon} />;
  const shown = (
    <Text selectable={selectable} numberOfLines={valueLines} style={[styles.value, enlarged ? styles.valueStacked : styles.valueBeside, { color: t.muted }]}>
      {value}
    </Text>
  );
  if (!enlarged) {
    return (
      <>
        <Label label={label} hint={hint} icon={icon} />
        {shown}
      </>
    );
  }
  return (
    <>
      {icon && <Ionicons name={icon} size={20} color={t.muted} />}
      <View style={styles.labelValue}>
        <Label label={label} hint={hint} style={styles.labelGrows} />
        {shown}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  // The page's EDGE, as its cards and header (Thea, 2026-10-27).
  section: { marginHorizontal: EDGE, marginBottom: 24 },
  // marginLeft, not marginHorizontal: sectionTitle's own marginLeft would win over it.
  headingAlone: { marginLeft: EDGE + 16, marginRight: EDGE },
  sectionTitle: { fontSize: 13, fontWeight: "500", textTransform: "uppercase", letterSpacing: 0.4, marginLeft: 16, marginBottom: 6 },
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  cardOnDrawer: { borderWidth: 1 },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  footer: { fontSize: 13, fontWeight: "400", lineHeight: 18, marginHorizontal: 16, marginTop: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: 16, paddingVertical: 10 },
  label: { fontSize: 16, fontWeight: "400" },
  hint: { fontSize: 13, fontWeight: "400", lineHeight: 18, marginTop: 2 },
  value: { fontSize: 16, fontWeight: "400", maxWidth: "50%" },
  // Enlarged: beside the label, or under it when both do not fit (`labelValue`); never wider than the row.
  valueStacked: { flexShrink: 1, maxWidth: "100%" },
  // Beside the label in half the row: a value of more lines stays flush right.
  valueBeside: { textAlign: "right" },
  // LabelValue: the value beside the label, or on the line under it when both do not fit.
  labelValue: { flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 2 },
  labelGrows: { flexGrow: 1, flexShrink: 1 },
  badge: { minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" },
  badgeText: { fontSize: 13, fontWeight: "600" },
  field: { paddingHorizontal: 16, paddingVertical: 10, gap: 4 },
  fieldLabel: { fontSize: 13, fontWeight: "500" },
  input: { fontSize: 16, fontWeight: "400", minHeight: 28, paddingVertical: 4 },
  multiline: { minHeight: 96, textAlignVertical: "top" },
  // The drawn placeholder over its field (`labelHidden`), where the field's own would be.
  flush: { paddingHorizontal: 0 },
  placeholder: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, justifyContent: "center" },
  placeholderText: { fontSize: 16, fontWeight: "400" },
  labelWrap: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12 },
  fieldError: { fontSize: 13, fontWeight: "400" },
  tag: { fontSize: 12, fontWeight: "500", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: "hidden" },
});
