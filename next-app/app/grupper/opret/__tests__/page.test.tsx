import { beforeEach, describe, expect, it, vi } from "vitest";
import { setVerificationRule, type VerificationRule } from "@/lib/verificationSheet";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/** The create page (OSO-1174): a start choice, then Hurtig oprettelse or Trin for trin, on one set of answers. */

const mutate = vi.fn();

vi.mock("next/navigation", async () => (await import("./urlNavigation")).navigation);
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
// OSO-1577: `Me.verification`, the rule about mandatory verification, as `useMe` notes it. Unset is "no date".
const rule = {
  set current(next: VerificationRule | undefined) {
    setVerificationRule(next);
  },
};
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ isLoading: false }) }));
// `mutate` returning "fail" stands for a create the server refused.
vi.mock("@/lib/hooks/useGroups", async () => {
  const { useState } = await import("react");
  return {
    useCreateGroup: () => {
      const [error, setError] = useState<unknown>(null);
      return {
        mutateAsync: (body: unknown, opts: unknown) => {
          const r = mutate(body, opts);
          const error = r instanceof Error ? r : r === "fail" ? new Error("x") : null;
          setError(error);
          return error ? Promise.reject(error) : Promise.resolve(r);
        },
        reset: () => setError(null),
        isPending: false,
        isError: !!error,
        error,
        isSuccess: false,
      };
    },
  };
});
// The parent of a sub-group, read by id: 42 is Lærkehaven.
vi.mock("@/lib/hooks/useGroupPage", () => ({
  useV1Group: (ref: string) => ({ data: ref === "42" ? { id: 42, name: "Lærkehaven" } : undefined }),
}));
vi.mock("@/lib/hooks/useUpload", () => ({ useUpload: () => ({ isPending: false, mutateAsync: vi.fn() }) }));
// The field's own behaviour is tested in components/__tests__/PlaceField.test.tsx.
vi.mock("@/components/PlaceField", () => ({
  PlaceField: ({ onChange, error }: { onChange: (p: unknown) => void; error?: string }) => (
    <>
      <button type="button" onClick={() => onChange({ baseLocation: "region:1081", point: { lat: 55.5, lng: 12.5 }, address: "Vestergade 1" })}>
        stub-pin
      </button>
      <button type="button" onClick={() => onChange({ baseLocation: "kommune:0751", point: null, address: null })}>stub-area</button>
      {error && <p role="alert">{error}</p>}
    </>
  ),
}));

import { ThetaError } from "@theta/api-client";
import OpretGruppePage from "../page";
import { closeVerificationSheet, verificationSheetView } from "@/lib/verificationSheet";
import { push } from "./urlNavigation";

const sent = () => mutate.mock.calls.at(-1)![0];
const nameIt = (name: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: /^Gruppenavn/ }), { target: { value: name } });
const click = (role: "button" | "radio" | "checkbox" | "switch", name: string | RegExp) =>
  fireEvent.click(screen.getByRole(role, { name }));
const start = (path: "Hurtig oprettelse" | "Trin for trin") => click("radio", path);
const next = () => click("button", "Næste");
/** The tip box's line: what the kind proposes for this step, and whether it holds. */
const line = () => screen.getAllByRole("status").find((el) => /orslag/.test(el.textContent ?? ""))!;
const heading = () => screen.getByRole("heading", { level: 2, name: /\?|Sådan/ });
/** The step on screen: the other nine are drawn under it, hidden. */
const pane = () => within(heading().parentElement!);
/** One of Funktioner's topics: its part of the step, under its name. */
const topic = (name: string) => within(screen.getByRole("region", { name }));
/** A topic's tip line in Funktioner. */
const topicLine = (name: string) => topic(name).getAllByRole("status").find((el) => /orslag/.test(el.textContent ?? ""))!;
/** Hurtig oprettelse's fold-out with the optional settings. */
const more = () => click("button", "Flere indstillinger");
const back = async () => {
  await act(async () => {
    window.history.back();
    await new Promise((r) => setTimeout(r, 20));
  });
};

// Each walk through the wizard renders eight steps: about 2s here, past the 5s default on a loaded CI runner.
describe("/grupper/opret", { timeout: 15_000 }, () => {
  beforeEach(() => {
    mutate.mockReset();
    push.mockReset();
    window.history.replaceState(null, "", "/grupper/opret");
  });

  // OSO-1577: read-only until verified. Not a form whose every control opens a
  // sheet: the page says so, with the sheet and a way back that works.
  it("says so in the form's place for somebody who is not verified, and keeps the way back", () => {
    rule.current = { isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true };
    try {
      render(<OpretGruppePage />);
      expect(screen.getByRole("heading", { name: "Du kan læse med, men ikke deltage endnu" })).toBeInTheDocument();
      expect(screen.queryByRole("radio", { name: "Hurtig oprettelse" })).not.toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Udforsk grupper" })).toHaveAttribute("href", "/grupper");
      fireEvent.click(screen.getByRole("button", { name: "Bliv verificeret" }));
      expect(verificationSheetView()).toBe("write");
    } finally {
      rule.current = undefined;
      closeVerificationSheet();
    }
  });

  it("asks how to start, and shows nothing else until one is picked", () => {
    render(<OpretGruppePage />);
    expect(screen.getByRole("heading", { name: "Hvordan vil du starte?" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Hurtig oprettelse" })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: "Trin for trin" })).toHaveAccessibleDescription(/ca\. 5 minutter/);
    expect(screen.queryByRole("textbox", { name: /^Gruppenavn/ })).not.toBeInTheDocument();
    // OSO-1410: the way to find a group that already exists.
    expect(screen.getByText("Leder du efter en gruppe, der allerede findes?")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Udforsk grupper" })).toHaveAttribute("href", "/grupper");
  });

  it("makes a plain Privat group from the form, sending only what differs", () => {
    render(<OpretGruppePage />);
    start("Hurtig oprettelse");
    expect(window.location.search).toBe("?start=hurtig");
    expect(screen.getByRole("radiogroup", { name: "Hvordan vil du starte?" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /^Privat/ })).toBeChecked();
    // The optional settings start folded away.
    expect(screen.getByRole("button", { name: "Flere indstillinger" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("checkbox", { name: "Dokumenter" })).not.toBeInTheDocument();
    more();
    // Dokumenter and Undergrupper start hidden; no sub-group rows until the wizard makes one.
    expect(screen.getByRole("checkbox", { name: "Dokumenter" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Galleri" })).toBeChecked();
    expect(screen.queryByRole("button", { name: "Tilføj undergruppe" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Hvem må lægge dokumenter op?" })).not.toBeInTheDocument();

    nameIt("Strikkeklubben");
    click("button", "Opret gruppe");
    expect(sent()).toEqual({
      name: "Strikkeklubben",
      description: null,
      privacyLevel: "private_group",
      requiresApproval: true,
      coverImageUploadId: null,
      parentGroupId: null,
      baseLocation: null,
      hiddenTabs: ["dokumenter", "undergrupper"],
    });
  });

  it("asks who uploads documents in the wizard only while Dokumenter is shown, and keeps the answer; Hurtig asks neither question", () => {
    render(<OpretGruppePage />);
    start("Hurtig oprettelse");
    more();
    click("checkbox", "Dokumenter");
    click("checkbox", "Emojis");
    click("checkbox", "Emojis");
    expect(screen.queryByText("Hvem må lægge dokumenter op?")).not.toBeInTheDocument();
    expect(screen.queryByText("Hvem må tilføje emojis?")).not.toBeInTheDocument();
    start("Trin for trin");
    for (let i = 0; i < 4; i++) next();
    const docs = pane().getByText("Hvem må lægge dokumenter op?").closest("fieldset")!;
    click("radio", "Kun gruppeadministrator og ordstyrere");
    click("checkbox", "Dokumenter");
    expect(docs).toHaveAttribute("aria-hidden", "true");
    click("checkbox", "Dokumenter");
    expect(within(docs).getByRole("radio", { name: "Kun gruppeadministrator og ordstyrere" })).toBeChecked();
  });

  it("says a name is missing when Opret is pressed without one, and waits for it", () => {
    render(<OpretGruppePage />);
    start("Hurtig oprettelse");
    // Folded away until Opret is pressed.
    expect(screen.getByText("Gruppen mangler et navn").closest("[aria-hidden]")).not.toBeNull();
    click("button", "Opret gruppe");
    expect(mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Gruppen mangler et navn");
    expect(screen.getByText("Gruppen mangler et navn", { selector: ".font-semibold" }).closest("[aria-hidden]")).toBeNull();
    expect(screen.getByRole("textbox", { name: /^Gruppenavn/ })).toHaveAttribute("aria-invalid", "true");
    // Waiting, but still reachable, with the warning as its reason.
    const opret = screen.getByRole("button", { name: "Opret gruppe" });
    expect(opret).toHaveAttribute("aria-disabled", "true");
    expect(opret).toHaveAccessibleDescription(/Du skal give gruppen et navn/);
    click("button", "Opret gruppe");
    expect(mutate).not.toHaveBeenCalled();
    nameIt("Klubben");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(opret).not.toHaveAttribute("aria-disabled");
    click("button", "Opret gruppe");
    expect(sent()).toMatchObject({ name: "Klubben" });
  });

  it("locks the questions while nobody applies, and keeps what was typed", () => {
    render(<OpretGruppePage />);
    start("Hurtig oprettelse");
    more();
    click("button", "Tilføj spørgsmål");
    fireEvent.change(screen.getByRole("textbox", { name: "Spørgsmål 1" }), { target: { value: "Hvorfor?" } });
    click("radio", /^Offentlig/);
    expect(screen.queryByRole("textbox", { name: "Spørgsmål 1" })).not.toBeInTheDocument();
    expect(screen.getByText("Kun for grupper, hvor nye medlemmer skal godkendes.")).toBeInTheDocument();
    expect(screen.getByText("Gruppeadministratoren eller en ordstyrer skal godkende nye medlemmer.")).toBeInTheDocument();
    click("radio", /^Privat/);
    expect(screen.getByRole("textbox", { name: "Spørgsmål 1" })).toHaveValue("Hvorfor?");
  });

  it("walks the wizard: a kind sets everything up, and a step shows it or offers it back", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    expect(screen.getByText("Trin 1 af 8")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Fremskridt" })).toHaveAttribute("aria-valuenow", "1");
    click("radio", /^En forening/);
    next();

    // No Spring over: Næste leaves any step as it is, the name's too.
    expect(screen.queryByRole("button", { name: "Spring over" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /^Gruppenavn/ })).toHaveAttribute("placeholder", "fx Boligforeningen Lærkehaven");
    next();

    expect(heading()).toHaveTextContent("Hvem skal kunne finde og læse gruppen?");
    expect(heading()).toHaveFocus();
    expect(pane().getByText("Til en forening")).toBeInTheDocument();
    expect(line()).toHaveTextContent("Sat op efter forslaget: Privat");
    click("radio", /^Offentlig/);
    expect(line()).toHaveTextContent("Forslag: Privat");
    click("button", "Brug forslaget");
    expect(screen.getByRole("radio", { name: /^Privat/ })).toBeChecked();
    expect(line()).toHaveFocus();
    expect(window.location.search).toBe("?start=trin&trin=3");
  });

  it("un-chooses the kind on a second click, keeping what it set up", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    click("radio", /^Venner eller familie/);
    click("radio", /^Venner eller familie/);
    expect(screen.getByRole("radio", { name: /^Venner eller familie/ })).not.toBeChecked();
    click("button", /Synlighed/);
    expect(screen.getByRole("radio", { name: /^Skjult/ })).toBeChecked();
    expect(pane().queryByText("Til venner og familie")).not.toBeInTheDocument();
  });

  it("folds the start box to one line once a way in is picked, and opens it again", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    // The question is gone for good; the chosen card, with its arrow, opens and closes the box.
    expect(screen.queryByRole("heading", { name: "Hvordan vil du starte?" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Udforsk grupper" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Trin for trin" })).toHaveAccessibleDescription(/Vis valgene igen/);
    click("radio", "Trin for trin");
    expect(screen.getByRole("radio", { name: "Trin for trin" })).toHaveAccessibleDescription(/Skjul valgene/);
    click("radio", "Trin for trin");
    expect(screen.getByRole("radio", { name: "Trin for trin" })).toHaveAccessibleDescription(/Vis valgene igen/);
    start("Hurtig oprettelse");
    expect(screen.getByRole("radio", { name: "Hurtig oprettelse" })).toHaveAccessibleDescription(/Vis valgene igen/);
    expect(screen.getByRole("radio", { name: "Trin for trin" })).not.toHaveAccessibleDescription(/valgene/);
    expect(screen.queryByRole("heading", { name: "Hvordan vil du starte?" })).not.toBeInTheDocument();
  });

  it("clears every answer and goes back to the start choice on Ryd alt, once asked", () => {
    render(<OpretGruppePage />);
    expect(screen.queryByRole("button", { name: "Ryd alt og start forfra" })).not.toBeInTheDocument();
    start("Hurtig oprettelse");
    nameIt("Strikkeklubben");
    click("button", "Ryd alt og start forfra");
    click("button", "Annullér");
    expect(screen.getByRole("textbox", { name: /^Gruppenavn/ })).toHaveValue("Strikkeklubben");
    click("button", "Ryd alt og start forfra");
    click("button", "Ryd og start forfra");
    expect(screen.getByRole("heading", { name: "Hvordan vil du starte?" })).toBeInTheDocument();
    expect(window.location.search).toBe("");
    start("Hurtig oprettelse");
    expect(screen.getByRole("textbox", { name: /^Gruppenavn/ })).toHaveValue("");
  });

  it("lists every answer in the summary, and Ændr goes back to it", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    next();
    nameIt("Klubben");
    for (let i = 0; i < 5; i++) next();
    expect(heading()).toHaveTextContent("Klar til at oprette gruppen?");

    const row = (label: string) => screen.getByText(label, { selector: "dt" }).parentElement!;
    expect(within(row("Gruppetype")).getByText("Ikke valgt")).toBeInTheDocument();
    expect(within(row("Faner")).getByText("Kun gruppeadministrator tilføjer emojis. Skjuler Dokumenter og Undergrupper.")).toBeInTheDocument();
    expect(within(row("Regler og optagelse")).getByText("Ingen regler, ingen spørgsmål")).toBeInTheDocument();
    expect(screen.queryByText("Sprunget over")).not.toBeInTheDocument();

    // Gruppechat, Undergrupper and Faner share one step.
    click("button", "Ændr gruppechat");
    expect(heading()).toHaveTextContent("Hvad skal gruppen have ud over opslag?");
    expect(topic("Undergrupper").getByRole("button", { name: "Tilføj undergruppe" })).toBeInTheDocument();
    click("checkbox", "Gruppechat");
    next();
    expect(heading()).toHaveTextContent("Hvordan skal I omgås hinanden?");
  });

  it("keeps every answer when switching between the form and the wizard", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    click("radio", /^En forening/);
    next();
    nameIt("Lærkehaven");
    next();

    start("Hurtig oprettelse");
    expect(screen.getByRole("textbox", { name: /^Gruppenavn/ })).toHaveValue("Lærkehaven");
    // Forening made a sub-group, so the form offers the list.
    expect(screen.getByRole("textbox", { name: "Navn på undergruppe 1" })).toHaveValue("Bestyrelsen");
    click("checkbox", "Gruppechat");

    start("Trin for trin");
    expect(screen.getByText("Trin 3 af 8")).toBeInTheDocument();
    expect(line()).toHaveTextContent("Sat op efter forslaget: Privat");
  });

  it("gives each of Funktioner's topics its own tip box, whose proposal leaves the cursor where it is", async () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    click("radio", /^En forening/);
    for (let i = 0; i < 4; i++) next();
    expect(heading()).toHaveTextContent("Hvad skal gruppen have ud over opslag?");
    for (const name of ["Undergrupper", "Faner"]) expect(topicLine(name)).toHaveTextContent("Sat op efter forslaget:");
    click("button", "Fjern undergruppe 1");
    await waitFor(() => expect(topicLine("Undergrupper")).toHaveTextContent("Forslag: Undergruppen Bestyrelsen"));
    fireEvent.click(topic("Undergrupper").getByRole("button", { name: "Brug forslaget" }));
    await waitFor(() => expect(topicLine("Undergrupper")).toHaveTextContent("Sat op efter forslaget: Undergruppen Bestyrelsen"));
    expect(screen.getByRole("textbox", { name: "Navn på undergruppe 1" })).toHaveValue("Bestyrelsen");
    expect(screen.getByRole("textbox", { name: "Navn på undergruppe 1" })).not.toHaveFocus();
  });

  it("keeps a suggestion taken while a removed sub-group row is still folding shut", async () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    click("radio", /^En forening/);
    for (let i = 0; i < 4; i++) next();
    click("button", "Tilføj undergruppe");
    fireEvent.change(screen.getByRole("textbox", { name: "Navn på undergruppe 2" }), { target: { value: "Festudvalget" } });
    click("button", "Fjern undergruppe 1");
    fireEvent.click(topic("Undergrupper").getByRole("button", { name: "Brug forslaget" }));
    await waitFor(() => expect(topicLine("Undergrupper")).toHaveTextContent("Sat op efter forslaget: Undergruppen Bestyrelsen"));
    // Past the fold's end (its timer, set earlier, fires first however slow the run), the suggestion
    // still holds: the row ✕ was pressed on is not taken from it.
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(screen.getByRole("textbox", { name: "Navn på undergruppe 1" })).toHaveValue("Bestyrelsen");
  });

  it("keeps a suggestion of as many rows, taken while the removed one folds shut", async () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    click("radio", /^En forening/);
    for (let i = 0; i < 4; i++) next();
    fireEvent.change(screen.getByRole("textbox", { name: "Navn på undergruppe 1" }), { target: { value: "Foo" } });
    click("button", "Fjern undergruppe 1");
    fireEvent.click(topic("Undergrupper").getByRole("button", { name: "Brug forslaget" }));
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(screen.getByRole("textbox", { name: "Navn på undergruppe 1" })).toHaveValue("Bestyrelsen");
  });

  // The longest walk in the file: every step, several sub-group rows typed
  // key by key. It takes 15-20 s on a CI runner and on a busy laptop, just
  // over the file's 15 s budget, so it gets its own.
  it("makes sub-groups row by row, sends those with a name, and turns their tab on and off with them", async () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    click("radio", /^Venner eller familie/);
    next();
    nameIt("Familien");
    for (let i = 0; i < 3; i++) next();
    expect(heading()).toHaveTextContent("Hvad skal gruppen have ud over opslag?");
    expect(topicLine("Undergrupper")).toHaveTextContent("Sat op efter forslaget: Ingen undergruppe");
    click("button", "Tilføj undergruppe");
    expect(screen.getByRole("textbox", { name: "Navn på undergruppe 1" })).toHaveFocus();
    // The tab comes with the first name: a row without one makes no sub-group.
    expect(screen.getByRole("checkbox", { name: "Undergrupper" })).not.toBeChecked();
    fireEvent.change(screen.getByRole("textbox", { name: "Navn på undergruppe 1" }), { target: { value: "Os" } });
    expect(screen.getByRole("checkbox", { name: "Undergrupper" })).toBeChecked();
    expect(topicLine("Faner")).toHaveTextContent("Sat op efter forslaget: Alle tilføjer emojis. Skjuler Dokumenter.");
    // ✕ takes the last away once it has folded shut, and its tab with it; "+ Tilføj" brings both back.
    click("button", "Fjern undergruppe 1");
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Undergrupper" })).not.toBeChecked());
    expect(screen.queryByRole("textbox", { name: "Navn på undergruppe 1" })).toBeNull();
    click("button", "Tilføj undergruppe");
    fireEvent.change(screen.getByRole("textbox", { name: "Navn på undergruppe 1" }), { target: { value: "Gaven" } });
    click("button", "Tilføj undergruppe");
    click("button", "Tilføj undergruppe");
    fireEvent.change(screen.getByRole("textbox", { name: "Navn på undergruppe 3" }), { target: { value: "Festen" } });
    expect(screen.getByRole("textbox", { name: "Navn på undergruppe 3" })).toHaveFocus();
    next();
    next();
    click("button", "Opret gruppe");
    // The empty middle row is left out, as an empty rule is.
    expect(sent().subGroups).toEqual([
      { name: "Gaven", privacyLevel: "secret_group", audience: "members_only" },
      { name: "Festen", privacyLevel: "secret_group", audience: "members_only" },
    ]);
  }, 40_000);

  it("steps back with the browser's Back, through the wizard to the start choice", async () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    next();
    expect(heading()).toHaveTextContent("Hvad skal gruppen hedde?");
    await back();
    expect(heading()).toHaveTextContent("Hvad beskriver bedst den gruppe, du vil oprette?");
    await back();
    expect(screen.getByRole("heading", { name: "Hvordan vil du starte?" })).toBeInTheDocument();
    expect(screen.queryByText(/^Trin \d+ af 8$/)).not.toBeInTheDocument();
  });

  const made = { slug: "482913075516203", name: "Klubben", privacyLevel: "public_group", requiresApproval: false };
  /** Trin for trin from the start: a name, Næste to the end, Opret. */
  const makeInWizard = async () => {
    mutate.mockImplementation((_body, opts) => opts.onSuccess(made));
    start("Trin for trin");
    next();
    nameIt("Klubben");
    for (let i = 0; i < 5; i++) next();
    expect(heading()).toHaveTextContent("Klar til at oprette gruppen?");
    click("button", "Opret gruppe");
    await waitFor(() => expect(window.location.search).toBe(`?oprettet=${made.slug}`));
  };

  it("shows how to invite people once the wizard has made the group, and Back from there leaves the page", async () => {
    window.history.replaceState(null, "", "/grupper");
    window.history.pushState(null, "", "/grupper/opret");
    render(<OpretGruppePage />);
    await makeInWizard();

    expect(sent()).toMatchObject({ name: "Klubben" });
    expect(window.location.pathname).toBe("/grupper/opret");
    expect(screen.getAllByRole("status").some((el) => el.textContent === "Klubben er oprettet")).toBe(true);
    expect(screen.getByText(/Alle med linket kan melde sig ind med det samme\./)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Link til gruppen" })).toHaveValue(`${window.location.origin}/grupper/${made.slug}`);
    expect(screen.getByRole("link", { name: "Klik her" })).toHaveAttribute("href", `/grupper/${made.slug}/admin/invitationer`);
    expect(screen.getByRole("link", { name: "Gå til gruppens opslag." })).toHaveAttribute("href", `/grupper/${made.slug}`);
    expect(screen.getByRole("link", { name: "Gå til gruppen" })).toHaveAttribute("href", `/grupper/${made.slug}`);
    expect(screen.queryByRole("radiogroup", { name: "Hvordan vil du starte?" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tilbage" })).not.toBeInTheDocument();
    // Steps 1–9 are shut in the step list; only Inviter folk is left.
    for (const name of [/Navn og billede/, /Opret gruppen/]) expect(screen.getByRole("button", { name })).toBeDisabled();
    expect(heading()).toHaveTextContent("Sådan inviterer du folk til gruppen");
    // The way on for the shut steps: above Inviter folk in the step list (and on the step, on a phone).
    for (const link of screen.getAllByRole("link", { name: "administrationen" }))
      expect(link).toHaveAttribute("href", `/grupper/${made.slug}/admin`);

    // The invite step took the page's arrival: one Back, and it is gone.
    await back();
    expect(window.location.pathname).toBe("/grupper");
  });

  it("starts over when the page is opened again after a group was made (the menu's Opret gruppe)", async () => {
    render(<OpretGruppePage />);
    await makeInWizard();
    act(() => window.history.pushState(null, "", "/grupper/opret"));
    expect(screen.getByRole("heading", { name: "Hvordan vil du starte?" })).toBeInTheDocument();
    expect(screen.queryByText("Klubben er oprettet")).not.toBeInTheDocument();
    start("Hurtig oprettelse");
    expect(screen.getByRole("textbox", { name: /^Gruppenavn/ })).toHaveValue("");
  });

  it("counts from the reload, not from before it, when a wizard reloaded mid-way makes its group", async () => {
    // What a reload on step 5 leaves: the entry's count from the previous document.
    window.history.replaceState(null, "", "/grupper");
    window.history.pushState({ createGroupDepth: 4 }, "", "/grupper/opret?start=trin&trin=5");
    render(<OpretGruppePage />);
    expect(window.history.state.createGroupDepth).toBe(0);
    expect(window.location.search).toBe("?start=trin&trin=1");
    expect(screen.getByText("Trin 1 af 8")).toBeInTheDocument();

    mutate.mockImplementation((_body, opts) => opts.onSuccess(made));
    next();
    nameIt("Klubben");
    for (let i = 0; i < 5; i++) next();
    click("button", "Opret gruppe");
    await waitFor(() => expect(window.location.search).toBe(`?oprettet=${made.slug}`));
    expect(window.location.pathname).toBe("/grupper/opret");
    await back();
    expect(window.location.pathname).toBe("/grupper");
  });

  it("picks the wizard up where it was left, from the start choice too", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    next();
    nameIt("Klubben");
    next();
    expect(screen.getByText("Trin 3 af 8")).toBeInTheDocument();
    // The side menu's Opret gruppe mid-way: the start choice, with the answers kept.
    act(() => window.history.pushState(null, "", "/grupper/opret"));
    expect(screen.getByRole("heading", { name: "Hvordan vil du starte?" })).toBeInTheDocument();
    start("Trin for trin");
    expect(screen.getByText("Trin 3 af 8")).toBeInTheDocument();
  });

  it("sends a pin alone, or an area alone (OSO-1329)", async () => {
    const { unmount } = render(<OpretGruppePage />);
    start("Hurtig oprettelse");
    nameIt("Uden nål");
    click("button", "Opret gruppe");
    expect(sent()).not.toHaveProperty("point");
    unmount();
    window.history.replaceState(null, "", "/grupper/opret");
    render(<OpretGruppePage />);
    start("Hurtig oprettelse");
    more();
    click("button", "stub-pin");
    nameIt("Med nål");
    click("button", "Opret gruppe");
    expect(sent()).toMatchObject({ point: { lat: 55.5, lng: 12.5 } });
    // The server makes the area the pin's kommune: what was there before is not sent.
    expect(sent()).not.toHaveProperty("baseLocation");
    expect(window.location.search + window.location.hash).not.toMatch(/55\.5|lat/);
    // The create settles before the next press: one at a time.
    await act(async () => {});
    click("button", "stub-area");
    click("button", "Opret gruppe");
    expect(sent()).toMatchObject({ baseLocation: "kommune:0751" });
    expect(sent()).not.toHaveProperty("point");
  });

  it("sends the pin set in the wizard's area step (OSO-1344)", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    click("radio", /^En forening/);
    next();
    nameIt("Nålen");
    next();
    next();
    click("button", "stub-pin");
    for (let i = 0; i < 3; i++) next();
    // The summary names the pin by its address.
    expect(screen.getByText("Vestergade 1")).toBeInTheDocument();
    start("Hurtig oprettelse");
    click("button", "Opret gruppe");
    expect(sent()).toMatchObject({ point: { lat: 55.5, lng: 12.5 } });
  });

  it("sends what the wizard set up when the form's Opret is pressed", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    click("radio", /^En forening/);
    next();
    nameIt("Lærkehaven");
    next();
    start("Hurtig oprettelse");
    click("button", "Opret gruppe");
    expect(sent()).toMatchObject({
      name: "Lærkehaven",
      privacyLevel: "private_group",
      requiresApproval: true,
      hiddenTabs: ["medier"],
      documentsWhoCanUpload: "moderators_only",
      subGroups: [{ name: "Bestyrelsen", privacyLevel: "private_group" }],
    });
    expect(sent()).not.toHaveProperty("chat");
    expect(push).not.toHaveBeenCalled();
  });

  it("asks about anonymous and public posts on Regler, and who adds emojis under Faner", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    click("radio", /^Venner eller familie/);
    next();
    nameIt("Familien");
    for (let i = 0; i < 3; i++) next();
    // Emojis is ticked: who adds them is asked, set by the kind; unticked, the question fades but keeps its room.
    const emojis = pane().getByText("Hvem må tilføje emojis?").closest("fieldset")!;
    expect(within(emojis).getByRole("radio", { name: "Alle medlemmer" })).toBeChecked();
    click("checkbox", "Emojis");
    expect(emojis).toHaveAttribute("aria-hidden", "true");
    click("checkbox", "Emojis");
    expect(emojis).not.toHaveAttribute("aria-hidden");
    next();
    expect(heading()).toHaveTextContent("Hvordan skal I omgås hinanden?");
    expect(screen.getByRole("checkbox", { name: /Tillad offentlige opslag/ })).not.toBeChecked();
    click("checkbox", /Tillad anonyme opslag/);
    // Kept after a switch to Hurtig, which doesn't show them.
    start("Hurtig oprettelse");
    click("button", "Opret gruppe");
    expect(sent()).toMatchObject({ allowAnonymousPosts: true, allowPublicPosts: false, customEmojisWhoCanAdd: "members" });
  });

  it("lets every step be opened and left as it is; only Opret needs the name", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    click("button", /Inviter folk/);
    expect(pane().getByText("Gruppen er ikke oprettet endnu")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Gå til gruppen" })).toBeDisabled();
    fireEvent.click(pane().getByRole("button", { name: "Opret gruppen" }));

    expect(heading()).toHaveTextContent("Klar til at oprette gruppen?");
    expect(pane().getByText("Gruppen mangler et navn")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Opret gruppe" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Opret gruppe" })).toHaveAccessibleDescription(/Du skal give gruppen et navn/);
    click("button", "Giv gruppen et navn");
    expect(heading()).toHaveTextContent("Hvad skal gruppen hedde?");
    const field = screen.getByRole("textbox", { name: /^Gruppenavn/ });
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("aria-invalid", "true");
    nameIt("Klubben");
    click("button", /Opret gruppen/);
    expect(pane().queryByText("Gruppen mangler et navn")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Opret gruppe" })).not.toHaveAttribute("aria-disabled");
  });

  it("offers the way straight back to the summary after Ændr, until the summary is reached", () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    next();
    nameIt("Klubben");
    for (let i = 0; i < 5; i++) next();
    expect(screen.queryByRole("button", { name: "Tilbage til opsummeringen" })).not.toBeInTheDocument();

    click("button", "Ændr navn");
    expect(heading()).toHaveTextContent("Hvad skal gruppen hedde?");
    // Still offered on a step visited after it.
    next();
    expect(heading()).toHaveTextContent("Hvem skal kunne finde og læse gruppen?");
    click("button", "Tilbage til opsummeringen");
    expect(heading()).toHaveTextContent("Klar til at oprette gruppen?");
    expect(screen.queryByRole("button", { name: "Tilbage til opsummeringen" })).not.toBeInTheDocument();

    // Gone once the summary was reached, also on the steps before it.
    click("button", "Tilbage");
    expect(screen.queryByRole("button", { name: "Tilbage til opsummeringen" })).not.toBeInTheDocument();
  });

  it("pushes one history entry for a double click on Næste", async () => {
    render(<OpretGruppePage />);
    start("Trin for trin");
    const before = window.history.length;
    const button = screen.getByRole("button", { name: "Næste" });
    // Both clicks in one render, as a fast double click lands.
    act(() => {
      button.click();
      button.click();
    });
    expect(window.history.length).toBe(before + 1);
    expect(screen.getByText("Trin 2 af 8")).toBeInTheDocument();
    await back();
    expect(screen.getByText("Trin 1 af 8")).toBeInTheDocument();
  });

  it("clears a failed create once the wizard moves on", () => {
    mutate.mockReturnValue("fail");
    render(<OpretGruppePage />);
    start("Trin for trin");
    next();
    nameIt("Klubben");
    for (let i = 0; i < 5; i++) next();
    click("button", "Opret gruppe");
    expect(screen.getByRole("alert")).toHaveTextContent("Kunne ikke oprette gruppen. Prøv igen.");
    click("button", "Ændr gruppechat");
    click("checkbox", "Gruppechat");
    click("button", /^Opret gruppen/);
    expect(heading()).toHaveTextContent("Klar til at oprette gruppen?");
    expect(screen.queryByText("Kunne ikke oprette gruppen. Prøv igen.")).not.toBeInTheDocument();
  });

  it("shows the server's pin sentence on the wizard's summary, not the generic one", () => {
    mutate.mockReturnValue(new ThetaError({ code: "pinOutsideDenmark", message: "x", status: 422, fields: [{ path: "point", code: "badRequest", message: "Nålen skal sidde i Danmark." }] }));
    render(<OpretGruppePage />);
    start("Trin for trin");
    next();
    nameIt("Klubben");
    for (let i = 0; i < 5; i++) next();
    click("button", "Opret gruppe");
    expect(screen.getByRole("alert")).toHaveTextContent("Nålen skal sidde i Danmark.");
    expect(screen.queryByText("Kunne ikke oprette gruppen. Prøv igen.")).not.toBeInTheDocument();
  });

  it("opens the fold on a pin refusal in Hurtig oprettelse, without the generic alert", () => {
    mutate.mockReturnValue(new ThetaError({ code: "pinOutsideDenmark", message: "x", status: 422, fields: [{ path: "point", code: "badRequest", message: "Nålen skal ligge i Danmark." }] }));
    render(<OpretGruppePage />);
    start("Hurtig oprettelse");
    nameIt("Klubben");
    click("button", /^Opret gruppe/);
    expect(screen.getByRole("alert")).toHaveTextContent("Nålen skal ligge i Danmark.");
    expect(screen.getByRole("button", { name: /Flere indstillinger/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText("Kunne ikke oprette gruppen. Prøv igen.")).not.toBeInTheDocument();
  });

  it("gives a sub-group the form directly: no choice, no wizard, no sub-group of its own", () => {
    window.history.replaceState(null, "", "/grupper/opret?parent_group_id=42&parent_name=L%C3%A6rkehaven");
    render(<OpretGruppePage />);
    expect(screen.queryByRole("radio", { name: "Trin for trin" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tilføj undergruppe" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /^Gruppenavn/ })).toHaveFocus();
    nameIt("Bestyrelsen");
    click("button", "Opret undergruppe");
    expect(sent()).toMatchObject({ parentGroupId: 42, audience: "members_only", privacyLevel: "public_group" });
    expect(sent()).not.toHaveProperty("subGroups");
  });

  it("asks a sub-group one question in place of Synlighed (D17), the parent's members first, and sends the pair", () => {
    window.history.replaceState(null, "", "/grupper/opret?parent_group_id=42&parent_name=L%C3%A6rkehaven");
    render(<OpretGruppePage />);
    expect(screen.queryByRole("group", { name: "Synlighed" })).not.toBeInTheDocument();
    const group = screen.getByRole("group", { name: "Hvem kan finde og blive medlem?" });
    const members = within(group).getByRole("radio", { name: "Medlemmer af Lærkehaven" });
    expect(members).toBeChecked();
    expect(members).toHaveAccessibleDescription("De kan finde gruppen, læse med og blive medlem.");
    fireEvent.click(within(group).getByRole("radio", { name: "Alle på Theta, efter godkendelse" }));
    nameIt("Grill");
    click("button", "Opret undergruppe");
    expect(sent()).toMatchObject({ parentGroupId: 42, audience: "open", privacyLevel: "private_group", requiresApproval: true });
  });

  it("names the parent from the server when the URL does not (D17)", () => {
    window.history.replaceState(null, "", "/grupper/opret?parent_group_id=42");
    render(<OpretGruppePage />);
    expect(screen.getByRole("radio", { name: "Medlemmer af Lærkehaven" })).toBeChecked();
    expect(screen.getByText("Undergruppe af Lærkehaven")).toBeInTheDocument();
  });

  it("says the server's reason when the parent is at the bottom level, not 'Prøv igen' (D2)", () => {
    mutate.mockReturnValue(new ThetaError({ code: "groupTooDeep", message: "Grupper kan højst ligge i 3 niveauer.", status: 422 }));
    window.history.replaceState(null, "", "/grupper/opret?parent_group_id=42");
    render(<OpretGruppePage />);
    nameIt("For dybt");
    click("button", "Opret undergruppe");
    expect(screen.getByRole("alert")).toHaveTextContent("Grupper kan højst ligge i 3 niveauer.");
    expect(screen.queryByText("Kunne ikke oprette gruppen. Prøv igen.")).not.toBeInTheDocument();
  });

  it("does not ask a top-level group who it is for", () => {
    render(<OpretGruppePage />);
    start("Hurtig oprettelse");
    expect(screen.queryByRole("group", { name: "Hvem kan finde og blive medlem?" })).not.toBeInTheDocument();
    nameIt("Klubben");
    click("button", /^Opret gruppe/);
    expect(sent()).not.toHaveProperty("audience");
  });
});
