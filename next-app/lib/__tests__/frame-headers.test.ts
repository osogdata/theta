import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

/**
 * SECURITY HEADERS ON EVERY PAGE Next serves.
 *
 * CLICKJACKING. No page of Theta's needs to be framed by anybody, and
 * `/forbind/[uid]` — where a person says "Tillad" to a connected app — must
 * never be. These headers used to cover only `/forbind/*`; the 2026-11-16 ZAP
 * baseline scan (issue #958) found `/feed` and `/grupper` frameable.
 * (`/oidc/*` is the backend's, which sets the same two headers itself —
 * backend/src/routes/oidc.ts.)
 *
 * HSTS and `nosniff` are NOT here: `/api/v1/*` goes from Traefik straight to
 * the backend and never passes Next, so those two belong on the Traefik
 * middleware `security-headers` in theta-kube-setup (theta/theta-next.yaml,
 * theta-kube-setup PR #25), which covers both.
 */
async function siteWide() {
  const rules = (await nextConfig.headers?.()) ?? [];
  const rule = rules.find((r) => r.source === "/:path*");
  expect(rule, JSON.stringify(rules)).toBeTruthy();
  return rule!.headers;
}

describe("site-wide security headers", () => {
  it("refuses to be framed: frame-ancestors 'none' and X-Frame-Options: DENY", async () => {
    expect(await siteWide()).toEqual(
      expect.arrayContaining([
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        { key: "X-Frame-Options", value: "DENY" },
      ]),
    );
  });

  it("allows the microphone, camera and location to Theta only", async () => {
    const policy = (await siteWide()).find((h) => h.key === "Permissions-Policy")?.value ?? "";
    // Microphone: the feedback button records voice memos.
    expect(policy).toContain("microphone=(self)");
    // Camera: video calls (OSO-1656).
    expect(policy).toContain("camera=(self)");
    // Location: Begivenheder's Nær mig (OSO-2357), asked for on a press only;
    // /grupper's Nærmest still uses the profile area.
    expect(policy).toContain("geolocation=(self)");
  });

  it("no other rule in this config sets the site-wide security headers", async () => {
    // Next lets the LAST matching rule win per header key, so a narrower rule
    // could quietly loosen them for its paths (e.g. /forbind). Headers set in
    // middleware.ts or a route handler are outside this check.
    const rules = (await nextConfig.headers?.()) ?? [];
    const keys = ["Content-Security-Policy", "X-Frame-Options", "Permissions-Policy"];
    const others = rules.filter((r) => r.source !== "/:path*");
    for (const rule of others) {
      for (const h of rule.headers) expect(keys, rule.source).not.toContain(h.key);
    }
  });

  it("does not advertise the framework (X-Powered-By)", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
