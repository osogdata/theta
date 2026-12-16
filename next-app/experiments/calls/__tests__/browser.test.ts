import { describe, it, expect } from "vitest";
import { browserFor, osFor } from "../browser";

const UA = {
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
  firefoxLinux: "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0",
  safariMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  safariIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  chromeAndroid: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  chromeMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
};

describe("browserFor", () => {
  it.each([
    [UA.chrome, "chrome"],
    [UA.chromeMac, "chrome"],
    [UA.edge, "edge"],
    [UA.firefoxLinux, "firefox"],
    [UA.safariMac, "safari-mac"],
    [UA.safariIos, "safari-ios"],
    [UA.chromeAndroid, "chrome-android"],
    ["curl/8", "other"],
  ])("%s", (ua, want) => expect(browserFor(ua)).toBe(want));
});

describe("osFor", () => {
  it.each([
    [UA.chrome, "windows"],
    [UA.chromeMac, "mac"],
    [UA.safariMac, "mac"],
    [UA.firefoxLinux, "linux"],
    [UA.chromeAndroid, "other"],
    [UA.safariIos, "other"],
    ["curl/8", "other"],
  ])("%s", (ua, want) => expect(osFor(ua)).toBe(want));
});
