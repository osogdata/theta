// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { PermissionSheet } from "../PermissionSheet";
import type { Denied } from "../media";

const UA = {
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  chromeMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  safariMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  firefoxLinux: "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0",
};
const setUa = (ua: string) => Object.defineProperty(navigator, "userAgent", { value: ua, configurable: true });
const realUa = navigator.userAgent;
afterEach(() => {
  setUa(realUa);
  Object.defineProperty(navigator, "permissions", { value: undefined, configurable: true });
});

const show = (denied: Denied, onRetry = vi.fn(), onClose = vi.fn()) => {
  render(<PermissionSheet denied={denied} onClose={onClose} onRetry={onRetry} />);
  return { onRetry, onClose };
};
const steps = () => screen.queryAllByRole("listitem").map((li) => li.textContent);

describe("PermissionSheet", () => {
  it("dismissed: says the question was closed", () => {
    show({ device: "microphone", reason: "dismissed" });
    expect(screen.getByText("Theta har ikke adgang til mikrofonen")).toBeTruthy();
    expect(screen.getByText("Du lukkede browserens spørgsmål. Tryk Prøv igen, og vælg Tillad.")).toBeTruthy();
  });

  it("missing and busy, per device", () => {
    show({ device: "camera", reason: "missing" });
    expect(screen.getByText("Theta kan ikke finde et kamera")).toBeTruthy();
    expect(screen.getByText("Tilslut et kamera, og prøv igen.")).toBeTruthy();
  });

  it("busy: the title and sentence; Linux adds its note for NotReadableError", () => {
    setUa(UA.firefoxLinux);
    show({ device: "microphone", reason: "busy", errorName: "NotReadableError" });
    expect(screen.getByText("Mikrofonen er optaget")).toBeTruthy();
    expect(screen.getByText(/Et andet program bruger den\. Luk det, og prøv igen\. På Linux kan det også betyde, at lydsystemet ikke kan åbne den\./)).toBeTruthy();
  });

  it("blocked on Chrome: three numbered steps with Mikrofon, and the OS line", () => {
    setUa(UA.chrome);
    show({ device: "microphone", reason: "blocked" });
    expect(steps()).toEqual(["Klik på ikonet til venstre for adressen.", "Slå Mikrofon til.", "Prøv igen."]);
    expect(screen.getByText("Virker det stadig ikke, så tjek at styresystemet giver browseren adgang til mikrofonen.")).toBeTruthy();
  });

  it("blocked on Safari: the host name is bold", () => {
    setUa(UA.safariMac);
    show({ device: "camera", reason: "blocked" });
    const strong = document.querySelector("li strong");
    expect(strong?.textContent).toBe(location.host);
    expect(steps()[1]).toBe("Sæt Kamera til Tillad.");
  });

  it("blocked on an unknown browser keeps the old sentence", () => {
    setUa("curl/8");
    show({ device: "microphone", reason: "blocked" });
    expect(screen.getByText("Giv adgang i browserens indstillinger for siden, og prøv igen.")).toBeTruthy();
    expect(steps()).toEqual([]);
  });

  it("system on a Mac: the three macOS steps, with the raw error underneath", () => {
    setUa(UA.chromeMac);
    show({ device: "microphone", reason: "system", errorName: "NotAllowedError", errorMessage: "Permission denied by system" });
    expect(screen.getByText("Computeren giver ikke browseren adgang til mikrofonen")).toBeTruthy();
    expect(steps()).toEqual([
      "Åbn Systemindstillinger > Anonymitet og sikkerhed > Mikrofon.",
      "Slå Chrome til.",
      "Genstart Chrome, og prøv igen.",
    ]);
    expect(screen.getByText("Teknisk: NotAllowedError · Permission denied by system")).toBeTruthy();
  });

  it("system on Firefox on Ubuntu: the snap commands", () => {
    setUa(UA.firefoxLinux);
    show({ device: "microphone", reason: "system", errorName: "NotAllowedError", errorMessage: "Permission denied by system" });
    expect(screen.getByText(/snap connect firefox:audio-record/)).toBeTruthy();
    expect(screen.getByText("Genstart browseren, og prøv igen.")).toBeTruthy();
  });

  it("Prøv igen retries; Luk closes", () => {
    const { onRetry, onClose } = show({ device: "microphone", reason: "dismissed" });
    fireEvent.click(screen.getByRole("button", { name: "Prøv igen" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Luk" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("when the permission turns granted, the body says so; Prøv igen stays; the listener goes on close", async () => {
    const status: { state: string; onchange: (() => void) | null } = { state: "denied", onchange: null };
    Object.defineProperty(navigator, "permissions", { value: { query: vi.fn(async () => status) }, configurable: true });
    setUa(UA.chrome);
    const { unmount } = render(<PermissionSheet denied={{ device: "microphone", reason: "blocked" }} onClose={() => {}} onRetry={() => {}} />);
    await act(async () => {});
    expect(status.onchange).toBeTypeOf("function");
    status.state = "granted";
    act(() => status.onchange!());
    expect(screen.getByText("Nu har Theta adgang.")).toBeTruthy();
    expect(steps()).toEqual([]);
    expect(screen.getByRole("button", { name: "Prøv igen" })).toBeTruthy();
    unmount();
    expect(status.onchange).toBeNull();
  });

  it("system on Chrome on Linux: the chromium snap command in code, and the Sound line; Windows says desktop apps", () => {
    setUa("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36");
    const { unmount } = render(<PermissionSheet denied={{ device: "microphone", reason: "system" }} onClose={() => {}} onRetry={() => {}} />);
    expect(document.querySelector("li code")?.textContent).toBe("snap connect chromium:audio-record");
    expect(document.body.textContent).not.toContain("firefox:");
    expect(steps().join(" ")).toContain("valgt under Lyd i Indstillinger");
    unmount();
    setUa(UA.chrome);
    render(<PermissionSheet denied={{ device: "camera", reason: "system" }} onClose={() => {}} onRetry={() => {}} />);
    expect(steps()[1]).toBe("Slå adgang til kameraet til, og tillad skrivebordsapps.");
  });

  it("a missing device never flips to 'Nu har Theta adgang.'; a throwing permissions.query is survived", async () => {
    const status: { state: string; onchange: (() => void) | null } = { state: "granted", onchange: null };
    Object.defineProperty(navigator, "permissions", { value: { query: vi.fn(async () => status) }, configurable: true });
    render(<PermissionSheet denied={{ device: "microphone", reason: "missing" }} onClose={() => {}} onRetry={() => {}} />);
    await act(async () => {});
    act(() => status.onchange?.());
    expect(screen.queryByText("Nu har Theta adgang.")).toBeNull();
    expect(screen.getByText("Tilslut en mikrofon, og prøv igen.")).toBeTruthy();
    Object.defineProperty(navigator, "permissions", { value: { query: () => { throw new TypeError("x"); } }, configurable: true });
    render(<PermissionSheet denied={{ device: "camera", reason: "blocked" }} onClose={() => {}} onRetry={() => {}} />);
  });
});
