import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import PrivatlivspolitikPage from "../page";

// The back chip reads the app's route history and query cache: its own concern, not the text's.
vi.mock("@/components/StepBackChip", () => ({ StepBackChip: () => null }));

const lang = vi.hoisted(() => ({ locale: "da" }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => lang.locale }));
beforeEach(() => {
  lang.locale = "da";
});

/**
 * OSO-698. Art. 13 GDPR names what a privacy policy must carry; these are the
 * parts a reader acts on — who is responsible, how to reach them, and where to
 * complain — so a reword that drops one fails here rather than in an audit.
 */
describe("/privatlivspolitik", () => {
  it("names the data controller", async () => {
    render(await PrivatlivspolitikPage());
    expect(screen.getAllByText(/Os & Data FMBA/).length).toBeGreaterThan(0);
    expect(screen.getByText(/CVR 45327809/)).toBeInTheDocument();
  });

  it("gives a contact address that opens a mail", async () => {
    render(await PrivatlivspolitikPage());
    for (const link of screen.getAllByRole("link", {
      name: "admin@theta.dk",
    })) {
      expect(link).toHaveAttribute("href", "mailto:admin@theta.dk");
    }
  });

  it("points to self-service account deletion rather than a mail (OSO-692)", async () => {
    render(await PrivatlivspolitikPage());
    expect(
      screen.getByRole("link", { name: /Indstillinger → Konto/ }),
    ).toHaveAttribute("href", "/indstillinger/konto");
  });

  it("says where to complain", async () => {
    render(await PrivatlivspolitikPage());
    expect(
      screen.getByRole("link", { name: "datatilsynet.dk" }),
    ).toHaveAttribute("href", "https://www.datatilsynet.dk");
  });

  it("names every processor the text promises a DPA with", async () => {
    render(await PrivatlivspolitikPage());
    for (const name of [
      /Sentry/,
      /Resend/,
      /Idura/,
      /Berget AI/,
      /Linear/,
      /Hetzner/,
      /Expo/,
      /syv\.ai/,
    ]) {
      expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    }
  });
  it("says what is kept of a login and how long feedback is kept", async () => {
    const { container } = render(await PrivatlivspolitikPage());
    const text = container.textContent ?? "";
    expect(text).toMatch(/IP-adresse uden det sidste led/);
    expect(text).toMatch(/browsertype og styresystem/);
    expect(text).toMatch(/Feedback: 180 dage efter/);
    // The copy sent to Linear is not purged by Theta — the text must not
    // promise that it is.
    expect(text).toMatch(/sendt den videre til Linear, ligger den dér/);
  });
  it("says bot logs are kept 90 days (OSO-701, BOT_TRACE_RETENTION_DAYS)", async () => {
    const { container } = render(await PrivatlivspolitikPage());
    const text = container.textContent ?? "";
    expect(text).toMatch(/Logs over samtaler med gruppebots: 90 dage/);
    expect(text).not.toMatch(/sletning er planlagt/);
  });
  it("says DMs are encrypted at rest, and what the server can still read", async () => {
    const { container } = render(await PrivatlivspolitikPage());
    const text = container.textContent ?? "";
    expect(text).toMatch(/krypteret i databasen og i vores backups/);
    expect(text).toMatch(/første 100\s+tegn/);
    // DM encryption's limit: a backup copy stays readable until it expires, so
    // the text may promise nothing sooner than the last pre-encryption backup.
    expect(text).toMatch(/fuldt ud fra den\s+13\. november 2026/);
  });
  it("says where voice memos go, every cookie, and what a hidden group shows (OSO-2335)", async () => {
    const { container } = render(await PrivatlivspolitikPage());
    const text = container.textContent ?? "";
    // Transcription is syv.ai's, not ours.
    expect(text).not.toMatch(/på vores egne servere/);
    expect(text).toMatch(/sender vi lyden til\s+syv\.ai/);
    expect(text).toMatch(/syv\.ai, i Danmark/);
    // No DPA with syv.ai, and the text must not claim one (owner, 2026-12-13).
    expect(text).toMatch(/Alle undtagen syv\.ai er bundet af en databehandleraftale/);
    expect(text).not.toMatch(/Alle er bundet af en databehandleraftale/);
    // Klimadatastyrelsen is a lookup, not a processor: out of the list, with what it gets.
    expect(text).toMatch(/hos\s+Klimadatastyrelsen \(en dansk myndighed\)\. De får kun den tekst/);
    for (const cookie of ["_t", "theta_locale", "_session", "_interaction", "_interaction_resume"]) {
      expect(screen.getAllByText(cookie, { selector: "code" }).length).toBeGreaterThan(0);
    }
    expect(text).not.toMatch(/én cookie/);
    // Skjult is unlisted, not secret (OSO-932).
    expect(text).not.toMatch(/kun medlemmer ved, at de findes/);
    expect(text).toMatch(/For alle, der har gruppens link, er den ellers som\s+en privat gruppe/);
    expect(text).not.toMatch(/Navn og beskrivelse er synlige/);
  });
});

/** The policy in English when Theta is in English: the same parts, and a word that the Danish applies. */
describe("/privatlivspolitik in English", () => {
  beforeEach(() => {
    lang.locale = "en";
  });

  it("is English, says the Danish text applies, and names the controller and contact", async () => {
    const { container } = render(await PrivatlivspolitikPage());
    expect(container.querySelector("article")).toHaveAttribute("lang", "en");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Privacy policy for Theta",
    );
    expect(
      screen.getByText(/If the two differ, the Danish version applies/),
    ).toBeInTheDocument();
    expect(screen.getByText(/CVR 45327809/)).toBeInTheDocument();
    for (const link of screen.getAllByRole("link", {
      name: "admin@theta.dk",
    })) {
      expect(link).toHaveAttribute("href", "mailto:admin@theta.dk");
    }
  });

  it("points to account deletion and to where to complain", async () => {
    render(await PrivatlivspolitikPage());
    expect(
      screen.getByRole("link", { name: /Settings → Account/ }),
    ).toHaveAttribute("href", "/indstillinger/konto");
    expect(
      screen.getByRole("link", { name: "datatilsynet.dk" }),
    ).toHaveAttribute("href", "https://www.datatilsynet.dk");
  });

  it("names the same processors as the Danish, and no DPA with syv.ai", async () => {
    const { container } = render(await PrivatlivspolitikPage());
    expect(container.textContent).toMatch(/All except syv\.ai are bound by a data processing agreement/);
    expect(container.textContent).toMatch(/syv\.ai, in Denmark/);
    expect(container.textContent).toMatch(/Klimadatastyrelsen \(a Danish public authority\)/);
    for (const name of [
      /Sentry/,
      /Resend/,
      /Idura/,
      /Berget AI/,
      /Linear/,
      /Hetzner/,
      /Expo/,
      /syv\.ai/,
    ]) {
      expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    }
  });

  it("is Danish for Greenlandic", async () => {
    lang.locale = "kl";
    const { container } = render(await PrivatlivspolitikPage());
    expect(container.querySelector("article")).toHaveAttribute("lang", "da");
  });
});
