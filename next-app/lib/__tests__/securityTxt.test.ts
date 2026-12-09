import { describe, expect, it } from "vitest";
import { securityTxt } from "../securityTxt";

describe("securityTxt", () => {
  it("names the contacts, the policy and a future expiry under a year away", () => {
    const now = new Date("2026-12-09T15:00:00Z");
    const text = securityTxt(now);

    expect(text).toContain("Contact: mailto:security@theta.dk\n");
    expect(text).toMatch(/^Policy: https:\/\/github\.com\/osogdata\/theta\/blob\/main\/SECURITY\.md$/m);
    expect(text).toMatch(/^Contact: https:\/\/github\.com\/.+\/security\/advisories\/new$/m);

    const expires = new Date(text.match(/^Expires: (.+)$/m)![1]);
    expect(expires.getTime()).toBeGreaterThan(now.getTime());
    expect(expires.getTime() - now.getTime()).toBeLessThan(365 * 24 * 60 * 60 * 1000);
  });
});
