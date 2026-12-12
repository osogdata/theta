import { describe, expect, it } from "vitest";
import { erhvervFacts, isBusinessLogin } from "../src/modules/organisations/erhverv.ts";
import type { JwtClaims } from "../src/modules/auth/jwt.ts";

const claims = (c: Record<string, unknown>) => ({ sub: "s-1", ...c }) as unknown as JwtClaims;

describe("MitID Erhverv claims", () => {
  it("reads the docs' spelling", () => {
    expect(erhvervFacts(claims({ cvrNumberIdentifier: "12345678", "2.5.4.10": "Forening", employee: "true" }))).toEqual({
      cvr: "12345678",
      officialName: "Forening",
      role: "employee",
      subject: "s-1",
    });
  });

  it("reads the spelling Idura's tokens carry (gov:saml / oid prefixes)", () => {
    const c = claims({
      "gov:saml:attribute:CvrNumberIdentifier": "12345678",
      "oid:2.5.4.10": "Forening",
      employee: "true",
    });
    expect(erhvervFacts(c)).toEqual({ cvr: "12345678", officialName: "Forening", role: "employee", subject: "s-1" });
    expect(isBusinessLogin(c)).toBe(true);
  });

  it("puts a signatory first", () => {
    expect(erhvervFacts(claims({ cvrNumberIdentifier: "12345678", employee: "true", companySignatory: "true" }))?.role).toBe(
      "signatory",
    );
  });

  it("refuses a private login", () => {
    const c = claims({ name: "A B", birthdate: "1990-01-01" });
    expect(erhvervFacts(c)).toBeNull();
    expect(isBusinessLogin(c)).toBe(false);
  });
});
