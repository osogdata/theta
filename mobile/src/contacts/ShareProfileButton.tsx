import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Platform, type StyleProp, type ViewStyle } from "react-native";

import webQr from "../../../next-app/lib/i18n/messages/cQr";
import { THETA_URL } from "../config";
import { share } from "../group/share";
import { useT } from "../i18n";
import m from "../i18n/messages/contacts";
import profileMessages from "../i18n/messages/profile";
import { useActionSheet } from "../ui/ActionSheet";
import { IconButton } from "../ui/IconButton";
import { Ionicons } from "../ui/icons";
import { QrSheet } from "../ui/QrSheet";
import { useTheme } from "../ui/theme";
import { SYSTEM_SAYS_COPIED, useToast } from "../ui/Toast";

/**
 * DEL DIN PROFIL (spec 2026-12-13-kontakter-design R8): beside Redigér on your
 * own profile, the app's drawer with Del (the share sheet), Kopiér link and
 * QR-kode (its sheet) for `/profil/<id>`, where whoever opens it can press
 * Tilføj som kontakt. Nothing is made or written: a read-only account
 * (OSO-1577) shares its profile like anybody.
 */
export function ShareProfileButton({ userId, name, style }: { userId: number; name: string | null; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  const tm = useT(m);
  const tp = useT(profileMessages);
  const tq = useT(webQr);
  const toast = useToast();
  const sheet = useActionSheet();
  const [qr, setQr] = useState(false);
  const url = `${THETA_URL}/profil/${userId}`;
  const copy = () =>
    void Clipboard.setStringAsync(url).then(
      () => SYSTEM_SAYS_COPIED || toast(tm.copied),
      () => toast(tm.copyFailed),
    );
  const icon = Platform.OS === "ios" ? "share-outline" : "share-social-outline";
  return (
    <>
      <IconButton
        label={tm.profileTitle}
        style={style}
        onPress={() =>
          sheet(tm.profileTitle, [
            { text: tm.share, icon, onPress: () => void share(url, name ? tm.shareTitle(name) : tm.profileTitle) },
            { text: tp.copyLink, icon: "copy-outline", onPress: copy },
            { text: tq.open, icon: "qr-code-outline", onPress: () => setQr(true) },
          ])
        }
      >
        {/* The phone's own share picture, as the group card's Del gruppen. */}
        <Ionicons name={icon} size={18} color={t.text} />
      </IconButton>
      <QrSheet url={qr ? url : null} name={tm.qrName} title={tm.qrTitle} help={tm.qrHelp} onClose={() => setQr(false)} />
    </>
  );
}
