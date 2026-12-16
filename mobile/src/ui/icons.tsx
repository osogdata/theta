import { Feather as FeatherFont, Ionicons as IoniconsFont } from "@expo/vector-icons";
import type { ComponentProps, ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import Svg, { Circle, Line, Path, Polyline, Rect } from "react-native-svg";

/**
 * The web card's own action icons (next-app/components/PostActionRow.tsx:
 * Lucide's smile-plus, message-square and share at stroke 1.5), so the
 * Reagér, Kommenter and Del buttons look the same in the app as on the web.
 */
type IconProps = { size?: number; color: string };

/** Lines on a 24-unit box with a 2-unit round stroke, as the web draws its own (next-app's `Icon`). */
export function PathIcon({ paths, size = 20, color }: IconProps & { paths: readonly string[] }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      {paths.map((d) => (
        <Path key={d} d={d} />
      ))}
    </Svg>
  );
}

/**
 * "Navn bekræftet": Lucide's badge-check, the web's mark for a confirmed name
 * (tier 2), beside a name, on its pill and in the MitID choice's preview. Not
 * the round check of "Bekræftet person" (tier 1), so the two read apart.
 */
const BADGE_CHECK = [
  "M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z",
  "m9 12 2 2 4-4",
] as const;

export function BadgeCheckIcon({ size = 16, color }: IconProps) {
  return <PathIcon paths={BADGE_CHECK} size={size} color={color} />;
}

export function SmilePlusIcon({ size = 20, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M22 11v1a10 10 0 1 1-9-10" />
      <Path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <Path d="M9 9h.01" />
      <Path d="M15 9h.01" />
      <Path d="M16 5h6" />
      <Path d="M19 2v6" />
    </Svg>
  );
}

export function CommentIcon({ size = 20, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </Svg>
  );
}

export function ShareIcon({ size = 20, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <Circle cx="18" cy="5" r="3" />
      <Circle cx="6" cy="12" r="3" />
      <Circle cx="18" cy="19" r="3" />
      <Path d="m8.59 13.51 6.83 3.98" />
      <Path d="m15.41 6.51-6.82 3.98" />
    </Svg>
  );
}

/** Lucide's `reply` — a comment's "Svar", beside its Reagér. */
export function ReplyIcon({ size = 20, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M9 17 4 12l5-5" />
      <Path d="M20 18v-2a4 4 0 0 0-4-4H4" />
    </Svg>
  );
}

/**
 * Beskeder's picture wherever a chat is meant — the dock, the group's chat,
 * "Send besked" on a profile, the inbox's empty view — as on the web
 * (`MessagesIcon`, next-app/components/HeaderIcons.tsx): Lucide's
 * messages-circle, v1.56.0, ISC. A button that SENDS keeps its paper plane.
 */
export function MessagesIcon({ size = 20, color, strokeWidth = 1.5 }: IconProps & { strokeWidth?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M19.95 10.05a7 7 0 011.412 7.872 1 1 0 00-.058.787l.675 2.089a1 1 0 01-1.236 1.168l-2.155-.631a1 1 0 00-.745.06 7 7 0 01-7.793-1.445" />
      <Path d="M2.696 12.708a1 1 0 00-.058-.785 7 7 0 113.518 3.473 1 1 0 00-.744-.061l-2.155.63a1 1 0 01-1.236-1.167z" />
    </Svg>
  );
}

/**
 * Giv feedback: a light bulb, a drop on a square foot — the web's
 * `FEEDBACK_GLYPH` (next-app/components/HeaderIcons.tsx). Its line is the
 * Ionicons outline icons' beside it in every header (32 of 512, so 1.5 of
 * 24): the web's stroke 2 read heavier here. Drawn larger than 24 (the feed's
 * 25), the line is scaled back, so it stays the search's beside it.
 */
export function FeedbackIcon({ size = 24, color, stroke = 1.5 }: IconProps & { stroke?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={(stroke * 24) / size} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M9 16c0-2.4-4.5-3.8-4.5-7a7.5 7.5 0 0 1 15 0c0 3.2-4.5 4.6-4.5 7" />
      <Path d="M12 4.5a4 4 0 0 1 4 4" />
      <Path d="M9 16h6v4.5a1.5 1.5 0 0 1-1.5 1.5h-3A1.5 1.5 0 0 1 9 20.5z" />
      <Path d="M9 19h6" />
    </Svg>
  );
}

/** Ofte stillede spørgsmål: Lucide's circle-help, the web's FAQ_GLYPH (HeaderIcons), at the app's 1.5 line. */
export function FaqIcon({ size = 24, color, stroke = 1.5 }: IconProps & { stroke?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={(stroke * 24) / size} strokeLinecap="round" strokeLinejoin="round">
      <Circle cx="12" cy="12" r="10" />
      <Path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <Path d="M12 17h.01" />
    </Svg>
  );
}

/**
 * People in a group: Feather's "users", the web's GROUP_GLYPH (HeaderIcons).
 * Drawn, not the icon font, so its line can match FeedbackIcon's beside it:
 * `stroke` is the line on screen, in points, at any size.
 */
export function GroupsIcon({ size = 24, color, stroke = 1.5 }: IconProps & { stroke?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={(stroke * 24) / size} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <Circle cx="9" cy="7" r="4" />
      <Path d="M23 21v-2a4 4 0 0 0-3-3.87" />
      <Path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </Svg>
  );
}

/**
 * A list's order (SortButton): the web's ⇅ (next-app SortMenu's SORT_ICON),
 * two arrows, at the search's line weight (1.5 of 24).
 */
export function SortIcon({ size = 24, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M7 4v16" />
      <Path d="m3 8 4-4 4 4" />
      <Path d="M17 20V4" />
      <Path d="m13 16 4 4 4-4" />
    </Svg>
  );
}

/** Two arrows, one up and one down (Mine grupper's and an ordered list's sorting) — the web menu's ⇅. */
export function ReorderIcon({ color }: { color: string }) {
  return (
    <Svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M7 4v16" />
      <Path d="m3 8 4-4 4 4" />
      <Path d="M17 20V4" />
      <Path d="m21 16-4 4-4-4" />
    </Svg>
  );
}

/**
 * Search, the magnifier: Ionicons' `search` drawn as a line (its circle and
 * handle, 512 → 24), at the line weight of the icons beside it (32 of 512,
 * so 1.5 of 24) at any size. The icon font's glyph drew it heavier.
 */
export function SearchIcon({ size = 24, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round">
      <Circle cx={10.36} cy={10.36} r={7.36} />
      <Path d="M15.86 15.86L21 21" />
    </Svg>
  );
}

/**
 * A password field's eye (PasswordInput) — the web's
 * (next-app/components/ui/PasswordInput.tsx): open while the password is
 * hidden, struck through (`off`) while it shows.
 */
export function EyeIcon({ size = 20, color, off = false }: IconProps & { off?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <Circle cx="12" cy="12" r="3" />
      {off && <Path d="M3 3l18 18" />}
    </Svg>
  );
}

/** The link by mail (Lucide's send), on the login's "Log ind uden adgangskode" — the web's (LoginCard). */
export function SendIcon({ size = 18, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
      <Path d="m21.854 2.147-10.94 10.939" />
    </Svg>
  );
}

/** The password (Lucide's lock-open: open, so it never reads as "not available"), on the login's "Log ind med adgangskode" and its "Log ind" — the web's (LoginCard). */
export function LockOpenIcon({ size = 18, color }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <Rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <Path d="M7 11V7a5 5 0 0 1 9.9-1" />
    </Svg>
  );
}

/**
 * ONE LINE WEIGHT: every line icon in the app is drawn at 1.5 of 24 — 32 of
 * 512 in Ionicons' own box, the weight of its outline icons — at any size.
 * `Ionicons` and `Feather` here are the icon fonts with the glyphs that are
 * drawn heavier redrawn as lines at that weight; import them from here, not
 * from @expo/vector-icons. A filled glyph (people, play, send) stays the font's.
 */
const IONICON_LINES: Partial<Record<keyof typeof IoniconsFont.glyphMap, string>> = {
  // Ionicons draws these at 48 of 512.
  "chevron-back": "M328 112L184 256l144 144",
  "chevron-forward": "M184 112l144 144-144 144",
  "chevron-up": "M112 328l144-144 144 144",
  "chevron-down": "M112 184l144 144 144-144",
  "chevron-expand": "M136 208l120-104 120 104M136 304l120 104 120-104",
  "arrow-up": "M112 244l144-144 144 144M256 120v292",
  "arrow-up-outline": "M112 244l144-144 144 144M256 120v292",
  "arrow-down": "M112 268l144 144 144-144M256 392V100",
  "arrow-down-outline": "M112 268l144 144 144-144M256 392V100",
  menu: "M88 152h336M88 256h336M88 360h336",
  // 36 of 512.
  "link-outline": "M208 352h-64a96 96 0 010-192h64M304 160h64a96 96 0 010 192h-64M163.29 256h187.42",
  // Filled shapes as thick as a 48 line: their -outline twins.
  close: "M368 368L144 144M368 144L144 368",
  pencil: "M364.13 125.25L87 403l-23 45 44.99-23 277.76-277.13-22.62-22.62zM420.69 68.69l-22.62 22.62 22.62 22.63 22.62-22.63a16 16 0 000-22.62h0a16 16 0 00-22.62 0z",
};

type FontProps<F> = { name: F; size?: number; color?: string; style?: StyleProp<ViewStyle>; accessibilityLabel?: string };

function IoniconsLine({ name, size = 12, color, style, accessibilityLabel }: FontProps<keyof typeof IoniconsFont.glyphMap>) {
  const d = IONICON_LINES[name];
  if (!d) return <IoniconsFont name={name} size={size} color={color} style={style as ComponentProps<typeof IoniconsFont>["style"]} accessibilityLabel={accessibilityLabel} />;
  return (
    <Svg width={size} height={size} viewBox="0 0 512 512" fill="none" stroke={color} strokeWidth={32} strokeLinecap="round" strokeLinejoin="round" style={style} accessibilityLabel={accessibilityLabel}>
      <Path d={d} />
    </Svg>
  );
}
export const Ionicons = Object.assign(IoniconsLine, { glyphMap: IoniconsFont.glyphMap });

/** Feather's own drawings (v4.29.2, MIT) of the glyphs the app uses, at 1.5 instead of Feather's 2. */
const FEATHER_LINES: Partial<Record<keyof typeof FeatherFont.glyphMap, ReactNode>> = {
  calendar: (
    <>
      <Rect x={3} y={4} width={18} height={18} rx={2} ry={2} />
      <Line x1={16} y1={2} x2={16} y2={6} />
      <Line x1={8} y1={2} x2={8} y2={6} />
      <Line x1={3} y1={10} x2={21} y2={10} />
    </>
  ),
  bell: (
    <>
      <Path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
      <Path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </>
  ),
  "bell-off": (
    <>
      <Path d="M13.73 21a2 2 0 0 1-3.46 0" />
      <Path d="M18.63 13A17.89 17.89 0 0 1 18 8" />
      <Path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14" />
      <Path d="M18 8a6 6 0 0 0-9.33-5" />
      <Line x1={1} y1={1} x2={23} y2={23} />
    </>
  ),
  settings: (
    <>
      <Circle cx={12} cy={12} r={3} />
      <Path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>
  ),
  edit: (
    <>
      <Path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
      <Path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
    </>
  ),
  "user-check": (
    <>
      <Path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <Circle cx={8.5} cy={7} r={4} />
      <Polyline points="17 11 19 13 23 9" />
    </>
  ),
};

function FeatherLine({ name, size = 12, color, style, accessibilityLabel }: FontProps<keyof typeof FeatherFont.glyphMap>) {
  const lines = FEATHER_LINES[name];
  if (!lines) return <FeatherFont name={name} size={size} color={color} style={style as ComponentProps<typeof FeatherFont>["style"]} accessibilityLabel={accessibilityLabel} />;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" style={style} accessibilityLabel={accessibilityLabel}>
      {lines}
    </Svg>
  );
}
export const Feather = Object.assign(FeatherLine, { glyphMap: FeatherFont.glyphMap });
