import { useState } from "react";
import { Platform, Pressable, View, type StyleProp, type ViewStyle } from "react-native";
import { WebView } from "react-native-webview";

import { THETA_URL, USER_AGENT_SUFFIX } from "../config";
import type { Point } from "../groups/api";
import { useTheme } from "../ui/theme";

/**
 * A STILL MAP OF A PIN: the web's `/kort/punkt` in a WebView that takes no
 * touches. Decorative, so hidden from screen readers: the row beside it (the
 * address, "Vis rute") carries what it says. A tap on it is `onPress`. The
 * event page's map and the event form's.
 */
export function PinMapStill({ point, onPress, style }: { point: Point; onPress: () => void; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  // A failed load leaves the grey fill, not the browser's error page.
  const [failed, setFailed] = useState(false);
  return (
    <Pressable onPress={onPress} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[{ backgroundColor: t.fill, overflow: "hidden" }, style]}>
      {Platform.OS !== "web" && !failed && (
        <View pointerEvents="none" style={{ flex: 1 }}>
          {/* invert-ok: web content: photos here may show inverted under Smart Invert; the website has no inverted-colors rule (not verified on a device). */}
          <WebView
            source={{ uri: `${THETA_URL}/kort/punkt?lat=${point.lat}&lng=${point.lng}` }}
            scrollEnabled={false}
            bounces={false}
            overScrollMode="never"
            nestedScrollEnabled={false}
            // The page is behind the session (`_t`): the same cookie settings as the shell's WebViews (TabWebView).
            sharedCookiesEnabled
            thirdPartyCookiesEnabled
            applicationNameForUserAgent={USER_AGENT_SUFFIX}
            javaScriptEnabled
            onError={() => setFailed(true)}
            onHttpError={() => setFailed(true)}
            style={{ flex: 1, backgroundColor: "transparent" }}
          />
        </View>
      )}
    </Pressable>
  );
}
