export type Browser = "chrome" | "edge" | "firefox" | "safari-mac" | "safari-ios" | "chrome-android" | "other";
export type Os = "mac" | "windows" | "linux" | "other";

export function browserFor(ua: string): Browser {
  if (/iPhone|iPad|iPod/.test(ua)) return /CriOS|FxiOS|EdgiOS/.test(ua) ? "other" : "safari-ios";
  if (/Android/.test(ua)) return /Chrome\//.test(ua) && !/EdgA|OPR\/|Firefox/.test(ua) ? "chrome-android" : "other";
  if (/OPR\//.test(ua)) return "other";
  if (/Edg\//.test(ua)) return "edge";
  if (/Firefox\//.test(ua)) return "firefox";
  if (/Chrome\//.test(ua)) return "chrome";
  if (/Macintosh/.test(ua) && /Safari\//.test(ua)) return "safari-mac";
  return "other";
}

export function osFor(ua: string): Os {
  if (/Android|iPhone|iPad|iPod/.test(ua)) return "other";
  if (/Windows/.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/.test(ua)) return "mac";
  if (/Linux/.test(ua)) return "linux";
  return "other";
}
