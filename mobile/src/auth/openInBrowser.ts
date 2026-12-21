import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";

/** Name the browser on Android: a generic VIEW intent can hand Theta's own links straight back to the app. */
export async function openInBrowser(url: string): Promise<void> {
  let browserPackage: string | undefined;
  if (Platform.OS === "android") {
    const browsers = await WebBrowser.getCustomTabsSupportingBrowsersAsync();
    browserPackage = browsers.preferredBrowserPackage ?? browsers.browserPackages[0];
  }
  await WebBrowser.openBrowserAsync(url, { browserPackage });
}
