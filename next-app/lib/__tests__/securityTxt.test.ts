import { describe, expect, it } from "vitest";
import { securityTxt } from "../securityTxt";

describe("securityTxt", () => {
  it("names the contacts and the policy, and expires 180 days ahead at midnight UTC", () => {
    const text = securityTxt(new Date("2026-12-09T15:00:00Z"));

    expect(text).toContain("Contact: mailto:security@theta.dk\n");
    expect(text).toMatch(/^Contact: https:\/\/github\.com\/.+\/security\/advisories\/new$/m);
    expect(text).toMatch(/^Policy: https:\/\/github\.com\/osogdata\/theta\/blob\/main\/SECURITY\.md$/m);
    expect(text).toMatch(/^Expires: 2027-06-07T00:00:00Z$/m);
  });
});
