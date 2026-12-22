import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import qrcode from "qrcode-generator";
import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

import { QR_ERROR_CORRECTION, QR_INK, drawQr, qrFileName, type QrDrawing } from "../../../next-app/lib/qr/draw";
import webMessages from "../../../next-app/lib/i18n/messages/cQr";
import { useT } from "../i18n";
import m from "../i18n/messages/qr";
import { Button } from "./Button";
import { Sheet } from "./Sheet";
import { SheetTitle } from "./SheetRow";
import { Text } from "./Text";
import { useTheme } from "./theme";

/**
 * The shared picture's width in points, about: the exact one is a whole number
 * of points per module. A phone's screen scale (2 or 3) multiplies it into
 * pixels, so this is a 1000 to 1500 px picture.
 */
const SHARE_PT = 512;

/**
 * AN INVITATION LINK AS A QR CODE (OSO-1543), for a poster or a post: the code
 * and its "Del billede", for the sheet below and for a page that shows the
 * code in place (a group conversation's link, OSO-1713). The code is the web's
 * own drawing (next-app/lib/qr/draw.ts, where the look is explained), made on
 * the phone, so the link goes nowhere to become a picture. Del billede reads
 * the Svg as a PNG and hands it to the share sheet, which is where Gem billede
 * and print live on a phone.
 *
 * THE PICTURE IS READ FROM ITS OWN SVG, mounted off screen for the share at
 * the size it is shared at, with a plain `toDataURL()`. Asking the on-screen one for a larger
 * size does not work on iOS: react-native-svg makes the image that large and
 * still draws the Svg at its on-screen bounds, a small code in one corner of
 * an empty picture. The perleplade exports the same way.
 *
 * `name` (the group's name, the link's label) names the file and the picture
 * for a screen reader, and is not drawn. Always dark on white, in either theme: a scanner
 * wants that contrast, and what is on the screen is what gets shared.
 *
 * `picture(width)` is the code; `actions` is what goes under it (the failure
 * line, the button, and the export Svg while it is being read). Both null
 * without a `url`.
 *
 * JS only (react-native-svg's `toDataURL`, as the perleplade), so it ships as
 * an EAS Update.
 */
export function useQr(url: string | null, name?: string | null): { picture: (width: number) => ReactNode; actions: ReactNode } {
  const t = useTheme();
  const tw = useT(webMessages);
  const tm = useT(m);
  const svg = useRef<Svg>(null);
  // Del billede mounts the export Svg; once it has laid out it is read and unmounted.
  const [exporting, setExporting] = useState(false);
  // Said beside the code: a toast is drawn under a sheet's Modal, where nobody sees it.
  const [failed, setFailed] = useState(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  // A new link, or the sheet opened again: nothing left over from the last one.
  useEffect(() => {
    setExporting(false);
    setFailed(false);
  }, [url]);

  const drawing = useMemo(() => {
    if (!url) return null;
    // The encoder's default keeps only each character's low byte. An invite
    // link is ASCII, but a link with an æ in it must not scan as another one.
    qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"];
    const qr = qrcode(0, QR_ERROR_CORRECTION);
    qr.addData(url);
    qr.make();
    return drawQr(qr.getModuleCount(), (r, c) => qr.isDark(r, c));
  }, [url]);
  if (!drawing) return { picture: () => null, actions: null };

  const sharedWidth = drawing.width * Math.max(1, Math.round(SHARE_PT / drawing.width));
  const sharePicture = () => {
    setFailed(false);
    setExporting(true);
  };
  const exportLaidOut = () => {
    // A frame later: laid out is not yet drawn, and an Svg read before its
    // shapes have mounted comes back blank (as the perleplade found).
    requestAnimationFrame(() => {
      if (gone.current || !svg.current) return;
      svg.current.toDataURL(async (base64: string) => {
        let ok = true;
        try {
          const file = new File(Paths.cache, `${qrFileName(name)}-${Date.now()}.png`);
          file.create();
          file.write(base64, { encoding: "base64" });
          await Sharing.shareAsync(file.uri, { mimeType: "image/png", UTI: "public.png" });
        } catch {
          ok = false;
        }
        if (gone.current) return;
        setExporting(false);
        setFailed(!ok);
      });
    });
  };

  return {
    picture: (width) => (
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={tw.alt(name?.trim() ?? "")}
        style={{ alignSelf: "center", borderRadius: 12, overflow: "hidden", borderWidth: 1, borderColor: t.border }}
      >
        <QrSvg drawing={drawing} width={width} />
      </View>
    ),
    actions: (
      <>
        {failed && (
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: t.danger, fontSize: 14 }}>
            {tm.couldNotShare}
          </Text>
        )}
        <Button icon="share-outline" label={tm.share} busy={exporting} onPress={sharePicture} />
        {exporting && (
          <View style={styles.offscreen} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" onLayout={exportLaidOut}>
            <QrSvg ref={svg} drawing={drawing} width={sharedWidth} />
          </View>
        )}
      </>
    ),
  };
}

/**
 * The code in a sheet: the web's `QrDialog`. Open while `url` is set.
 * `title` and `help` say what the link is when it is not an invitation (your profile, Kontakter).
 */
export function QrSheet({
  url,
  name,
  title,
  help,
  onClose,
  onDismiss,
}: {
  url: string | null;
  name?: string | null;
  title?: string;
  help?: string;
  onClose: () => void;
  onDismiss?: () => void;
}) {
  const t = useTheme();
  const tw = useT(webMessages);
  const { width, height } = useWindowDimensions();
  const qr = useQr(url, name);
  return (
    <Sheet open={!!url} onClose={onClose} onDismiss={onDismiss} maxHeightRatio={0.9}>
      {url && (
        <View style={{ flexShrink: 1, paddingHorizontal: 16, paddingBottom: 12, gap: 12 }}>
          {/* Scrolls when a small phone or large text leaves no room; the button under it stays in reach. */}
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 12 }} keyboardShouldPersistTaps="handled">
            <SheetTitle>{title ?? tw.title}</SheetTitle>
            <Text style={{ color: t.muted, fontSize: 14 }}>{help ?? tw.help}</Text>
            {qr.picture(Math.min(width - 48, 320, height * 0.42))}
          </ScrollView>
          {qr.actions}
        </View>
      )}
    </Sheet>
  );
}

function QrSvg({ drawing, width, ref }: { drawing: QrDrawing; width: number; ref?: Ref<Svg> }) {
  return (
    <Svg ref={ref} width={width} height={(width * drawing.height) / drawing.width} viewBox={`${drawing.x} ${drawing.y} ${drawing.width} ${drawing.height}`}>
      <Rect x={drawing.x} y={drawing.y} width={drawing.width} height={drawing.height} fill="#fff" />
      <Path d={drawing.modules} fill={QR_INK} />
      <Path d={drawing.mark} fill={QR_INK} fillRule="evenodd" transform={drawing.markTransform} />
    </Svg>
  );
}

const styles = StyleSheet.create({
  offscreen: { position: "absolute", left: -10000, top: 0 },
});
