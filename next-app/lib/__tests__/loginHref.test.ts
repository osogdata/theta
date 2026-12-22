import { describe, expect, it } from "vitest";
import { loginHref, signUpHref } from "../loginHref";

/**
 * "LOG IND" AND "OPRET KONTO" FROM A PAGE (2026-12-02). A pressed "Log ind"
 * goes to the sign-in on its own, `/login/log-ind`, and back to the page; an
 * invitation's "Opret konto" is the invitation's own sign-up.
 */
describe("loginHref", () => {
  it("goes to the sign-in page and carries the page back", () => {
    expect(loginHref("/grupper/42")).toBe("/login/log-ind?redirect=%2Fgrupper%2F42");
  });
});

describe("signUpHref", () => {
  it("is the invitation's own sign-up on a personal group invitation", () => {
    expect(signUpHref("/invitationer/k1.abc")).toBe("/login/opret-konto?invite=k1.abc");
  });

  it("joins through the link on an open group link", () => {
    expect(signUpHref("/invitationer/link/k1.abc")).toBe("/login/opret-konto?link=k1.abc");
    // OSO-1713: a group conversation's link.
    expect(signUpHref("/invitationer/samtale/k1.abc")).toBe("/login/opret-konto?samtale=k1.abc");
    expect(signUpHref("/invitationer/samtale")).toBe("/login/opret-konto");
  });

  it("is the ordinary sign-up with nowhere to go back to, Messenger's invitation included", () => {
    for (const path of ["", "/", "/feed", "/login", "/invitationer/messenger/k1.abc", "/invitationer/link", "//evil.example", "https://evil.example/x"]) {
      expect(signUpHref(path), path).toBe("/login/opret-konto");
    }
  });

  it("carries the page back from anywhere else, as Log ind does (R4)", () => {
    expect(signUpHref("/profil/5")).toBe("/login/opret-konto?redirect=%2Fprofil%2F5");
    expect(signUpHref("/udforsk?q=have")).toBe("/login/opret-konto?redirect=%2Fudforsk%3Fq%3Dhave");
    // Not a page that merely starts like the feed.
    expect(signUpHref("/feedback")).toBe("/login/opret-konto?redirect=%2Ffeedback");
  });

  it("is the open sign-up with a member's personal link along (2026-12-04)", () => {
    expect(signUpHref("/invitationer/personlig/k1.abc")).toBe("/login/opret-konto?personlig=k1.abc");
  });
});
