import { Platform, Share } from "react-native";

/**
 * A link to the share sheet (iOS wants it as a url, Android as text). `title`
 * heads the sheet in the app's language: Android otherwise writes its own
 * "Sharing link", in the PHONE's language (Thea, 2026-10-08). It goes as
 * the chooser's title (the sheet's heading where the phone shows one) and the
 * subject an e-mail takes. Android 10+'s own sheet heads with the share's
 * EXTRA_TITLE, which React Native's Share does not set — that needs a native
 * module, i.e. a build.
 */
export function share(url: string, title?: string) {
  return Share.share(
    Platform.OS === "ios" ? { url, title } : { message: url, title },
    title ? { dialogTitle: title, subject: title } : undefined,
  ).catch(() => {});
}
