import { StyleSheet, View } from "react-native";

import { Text } from "../ui/Text";
import { useTheme, type Theme } from "../ui/theme";
import { useT } from "../i18n";
import m from "../i18n/messages/documents";

/** The web's KIND_COLORS (components/DocumentBadge.tsx): five kinds of file, each its own colour, the
 *  words at 7:1 or more on their fill in Lys and Mørk (WCAG 1.4.6). Theme colours, so Høj kontrast
 *  restyles them; any other file is the grey fill under muted text. */
type Kind = "pdf" | "text" | "sheet" | "slides" | "other";
const COLORS: Record<Kind, (t: Theme) => [fill: string, ink: string]> = {
  pdf: (t) => [t.filePdf, t.filePdfInk],
  text: (t) => [t.fileText, t.fileTextInk],
  sheet: (t) => [t.fileSheet, t.fileSheetInk],
  slides: (t) => [t.fileSlides, t.fileSlidesInk],
  other: (t) => [t.fill, t.muted],
};
const KIND_OF: Record<string, Kind> = {
  pdf: "pdf",
  doc: "text",
  docx: "text",
  odt: "text",
  txt: "text",
  rtf: "text",
  xls: "sheet",
  xlsx: "sheet",
  ods: "sheet",
  csv: "sheet",
  ppt: "slides",
  pptx: "slides",
  odp: "slides",
};

/** The coloured file-type square a document is drawn with. Høj kontrast adds an edge in the words' colour. */
export function ExtensionBadge({ extension, size = 40 }: { extension: string | null; size?: number }) {
  const theme = useTheme();
  const t = useT(m);
  const [fill, ink] = COLORS[KIND_OF[(extension ?? "").toLowerCase()] ?? "other"](theme);
  return (
    <View
      style={[styles.badge, { width: size, height: size, backgroundColor: fill }, theme.contrast && { borderWidth: 1, borderColor: ink }]}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <Text maxFontSizeMultiplier={1} style={{ color: ink, fontSize: size > 48 ? 14 : 11, fontWeight: "700" }}>
        {(extension || t.fileFallback).toUpperCase()}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { borderRadius: 8, alignItems: "center", justifyContent: "center" },
});
