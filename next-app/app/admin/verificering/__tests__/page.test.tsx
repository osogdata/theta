import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaError } from "@theta/api-client";

/**
 * OSO-1577: `/admin/verificering`. Site admins see who asked for a meeting,
 * grant and revoke "Verificeret af Theta", and send the one announcement.
 */
const admin = vi.hoisted(() => ({ is: true }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: { can: { administerSite: admin.is } }, isLoading: false }),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));

type Args = { params?: { path?: { id?: number }; query?: { q?: string } }; body?: unknown };
const GET = vi.fn<(path: string, args: Args) => Promise<{ data: unknown }>>();
const POST = vi.fn<(path: string, args: Args) => Promise<{ data: unknown }>>();
const PUT = vi.fn<(path: string, args: Args) => Promise<{ data: unknown }>>();
const DELETE = vi.fn<(path: string, args: Args) => Promise<{ data: unknown }>>();
vi.mock("@/lib/api/theta", () => ({
  thetaApi: {
    http: {
      GET: (p: string, a: Args) => GET(p, a),
      POST: (p: string, a: Args) => POST(p, a),
      PUT: (p: string, a: Args) => PUT(p, a),
      DELETE: (p: string, a: Args) => DELETE(p, a),
    },
  },
  dataOf: (r: { data: unknown }) => r.data,
  unwrapV1: (r: { data: unknown }) => r,
}));

import AdminVerificationPage from "../page";

const STATUS = {
  requiredFrom: "2027-01-15",
  enforced: false,
  cprConfigured: true,
  unverifiedCount: 12,
  // Fewer than the unverified: the mail's own recipients, as the server counts them.
  announcementRecipientCount: 9,
  announcement: null,
};
const REQUEST = {
  id: 9,
  user: { id: 41, name: "Mette Hansen", email: "mette@example.dk" },
  reason: "Jeg bor i udlandet og har ikke MitID.",
  consentAt: "2027-01-02T09:00:00Z",
  createdAt: "2027-01-02T09:00:00Z",
  tag: null as string | null,
  replies: [] as unknown[],
};
const TEMPLATES = ["unwilling", "technical", "foreign", "faroese", "other"].map((tag) => ({ tag, subject: `Emne ${tag}`, body: `Tekst ${tag}` }));
const SUPPORT = { nameChangesLeft: 1, mitidBanned: false, mitidReleasable: false, supportLog: [] as unknown[] };
const NO_VERIFICATION = { mitIdVerifiedAt: null, theta: null, request: null, ...SUPPORT };
const GRANTED = {
  mitIdVerifiedAt: null,
  theta: { grantedAt: "2027-01-03T10:00:00Z", grantedBy: { id: 1, name: "Support Person" }, note: "App Store review", hasCpr: false },
  request: null,
  ...SUPPORT,
};

let status: typeof STATUS | (Omit<typeof STATUS, "announcement"> & { announcement: unknown });
let requests: (typeof REQUEST)[];
let lookedUp: unknown;

beforeEach(() => {
  admin.is = true;
  status = STATUS;
  requests = [REQUEST];
  lookedUp = { id: 77, name: "Review Konto", email: "review@example.dk", verification: NO_VERIFICATION };
  for (const f of [GET, POST, PUT, DELETE]) f.mockReset();
  GET.mockImplementation(async (path) => {
    if (path === "/admin/verification") return { data: status };
    if (path === "/admin/verification-requests") return { data: requests };
    if (path === "/admin/verification-reply-templates") return { data: TEMPLATES };
    if (path === "/admin/users/lookup") {
      if (!lookedUp) throw new ThetaError({ code: "notFound", message: "Findes ikke.", status: 404 });
      return { data: lookedUp };
    }
    throw new Error(`unexpected GET ${path}`);
  });
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AdminVerificationPage />
    </QueryClientProvider>,
  );
}

async function lookUp(q: string) {
  fireEvent.change(screen.getByLabelText("Person (e-mail eller id)"), { target: { value: q } });
  fireEvent.click(screen.getByRole("button", { name: "Slå op" }));
}

describe("/admin/verificering", () => {
  it("is closed to anybody who is not a site admin, and asks the server for nothing", () => {
    admin.is = false;
    renderPage();
    expect(screen.getByText("Ingen adgang")).toBeInTheDocument();
    expect(GET).not.toHaveBeenCalled();
  });

  it("shows the date, how many are unverified, and each open request with its reason and consent", async () => {
    renderPage();
    expect(await screen.findByText("Verificering bliver obligatorisk den 15. januar 2027.")).toBeInTheDocument();
    expect(screen.getByText("12 aktive konti er ikke verificeret.")).toBeInTheDocument();
    expect(await screen.findByText("Mette Hansen")).toBeInTheDocument();
    expect(screen.getByText("mette@example.dk")).toBeInTheDocument();
    expect(screen.getByText("Jeg bor i udlandet og har ikke MitID.")).toBeInTheDocument();
    expect(screen.getByText(/Samtykke til CPR givet 2\. januar 2027/)).toBeInTheDocument();
  });

  it("sorts a request, and filters by tag and by who has had an answer", async () => {
    const reply = { id: 1, subject: "Prøv igen", body: "Vi har rettet fejl.", sentAt: "2027-01-04T09:00:00Z", repliedBy: { id: 1, name: "Support Person" } };
    requests = [REQUEST, { ...REQUEST, id: 10, user: { ...REQUEST.user, id: 42, name: "Bo Holm" }, tag: "technical", replies: [reply] }];
    PUT.mockResolvedValue({ data: null });
    renderPage();
    fireEvent.change(await screen.findByLabelText("Kategori for Mette Hansen"), { target: { value: "foreign" } });
    await waitFor(() =>
      expect(PUT).toHaveBeenCalledWith("/admin/verification-requests/{id}/tag", { params: { path: { id: 9 } }, body: { tag: "foreign" } }),
    );

    expect(screen.getByText(/^Besvaret .* af Support Person: Prøv igen$/)).toBeInTheDocument();
    const filter = screen.getByLabelText("Vis anmodninger");
    expect(within(filter).getByText("Tekniske problemer med MitID (1)")).toBeInTheDocument();
    fireEvent.change(filter, { target: { value: "technical" } });
    expect(screen.queryByText("Mette Hansen")).not.toBeInTheDocument();
    expect(screen.getByText("Bo Holm")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Skjul dem, der har fået svar"));
    expect(screen.getByText("Ingen anmodninger her.")).toBeInTheDocument();
  });

  it("opens a standard reply from its button, lets the admin change it, and sends it", async () => {
    POST.mockResolvedValue({ data: null });
    renderPage();
    const buttons = await screen.findByRole("group", { name: "Svar Mette Hansen med et standardsvar" });
    const button = within(buttons).getByRole("button", { name: "Udlænding" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    const form = screen.getByRole("form", { name: "Svar til Mette Hansen: Udlænding" });
    expect(within(form).getByLabelText("Emne")).toHaveValue("Emne foreign");
    fireEvent.change(within(form).getByLabelText("Tekst"), { target: { value: "Min egen tekst" } });
    fireEvent.click(within(form).getByRole("button", { name: "Send svar" }));
    expect(await screen.findByText("Svaret til Mette Hansen er på vej.")).toBeInTheDocument();
    expect(POST).toHaveBeenCalledWith("/admin/verification-requests/{id}/reply", {
      params: { path: { id: 9 } },
      body: { subject: "Emne foreign", body: "Min egen tekst" },
      headers: { "Idempotency-Key": expect.any(String) },
    });
  });

  it("retries a failed reply under the same key, and confirms it when the answered row leaves the list", async () => {
    POST.mockRejectedValueOnce(new Error("timeout")).mockImplementation(async () => {
      requests = [{ ...REQUEST, replies: [{ id: 1, subject: "S", body: "B", sentAt: "2027-01-04T09:00:00Z", repliedBy: null }] }];
      return { data: null };
    });
    renderPage();
    fireEvent.click(await screen.findByLabelText("Skjul dem, der har fået svar"));
    const buttons = screen.getByRole("group", { name: "Svar Mette Hansen med et standardsvar" });
    await waitFor(() => expect(within(buttons).getByRole("button", { name: "Andet" })).toBeEnabled());
    fireEvent.click(within(buttons).getByRole("button", { name: "Andet" }));
    fireEvent.click(screen.getByRole("button", { name: "Send svar" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send svar" }));
    expect(await screen.findByText("Svaret til Mette Hansen er på vej.")).toBeInTheDocument();
    expect(screen.queryByText("mette@example.dk")).not.toBeInTheDocument();
    const keys = POST.mock.calls.map(([, args]) => (args as { headers?: Record<string, string> }).headers?.["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("saves a changed standard reply", async () => {
    PUT.mockResolvedValue({ data: TEMPLATES[4] });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Rediger standardsvaret: Andet" }));
    const form = screen.getByRole("form", { name: "Andet" });
    fireEvent.change(within(form).getByLabelText("Emne"), { target: { value: "Nyt emne" } });
    fireEvent.click(within(form).getByRole("button", { name: "Gem" }));
    expect(await screen.findByText('Standardsvaret "Andet" er gemt.')).toBeInTheDocument();
    expect(PUT).toHaveBeenCalledWith("/admin/verification-reply-templates/{tag}", {
      params: { path: { tag: "other" } },
      body: { subject: "Nyt emne", body: "Tekst other" },
    });
  });

  it("says when no date is set, when it has passed, and when there are no requests", async () => {
    status = { ...STATUS, requiredFrom: null as unknown as string };
    requests = [];
    const first = renderPage();
    expect(await screen.findByText("Der er ikke sat en dato. Verificering er frivillig.")).toBeInTheDocument();
    expect(screen.getByText("Sæt en dato på serveren, før varslet kan sendes.")).toBeInTheDocument();
    expect(await screen.findByText("Ingen åbne anmodninger.")).toBeInTheDocument();
    first.unmount();

    status = { ...STATUS, enforced: true, unverifiedCount: 1 };
    renderPage();
    expect(await screen.findByText("Verificering har været obligatorisk siden den 15. januar 2027.")).toBeInTheDocument();
    expect(screen.getByText("1 aktiv konto er ikke verificeret.")).toBeInTheDocument();
  });

  it("grants with the CPR number read in the meeting, sends it only in the body, and forgets it", async () => {
    PUT.mockResolvedValue({ data: GRANTED });
    renderPage();
    const row = (await screen.findByText("Mette Hansen")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Verificér" }));

    const cpr = within(row).getByLabelText("CPR-nummer");
    expect(cpr).toHaveAttribute("autocomplete", "off");
    fireEvent.change(cpr, { target: { value: "010190-1234" } });
    fireEvent.click(within(row).getByRole("button", { name: "Verificér" }));

    await waitFor(() =>
      expect(PUT).toHaveBeenCalledWith("/admin/users/{id}/theta-verification", {
        params: { path: { id: 41 } },
        body: { cpr: "010190-1234" },
      }),
    );
    expect(await within(row).findByRole("status")).toHaveTextContent("Mette Hansen er nu verificeret af Theta.");
    // Nowhere but that body: not in the page, not in storage, not in the address.
    expect(document.body.innerHTML).not.toContain("010190-1234");
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("010190");
    expect(window.location.href).not.toContain("010190");
  });

  it("names the account a CPR number already verifies, and clears the field", async () => {
    PUT.mockRejectedValue(
      new ThetaError({ code: "cprAlreadyBound", message: "CPR-nummeret verificerer allerede Ada Lund (ada@example.dk).", status: 409 }),
    );
    renderPage();
    const row = (await screen.findByText("Mette Hansen")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Verificér" }));
    fireEvent.change(within(row).getByLabelText("CPR-nummer"), { target: { value: "0101901234" } });
    fireEvent.click(within(row).getByRole("button", { name: "Verificér" }));

    expect(await within(row).findByRole("alert")).toHaveTextContent("CPR-nummeret verificerer allerede Ada Lund (ada@example.dk).");
    expect(within(row).getByLabelText("CPR-nummer")).toHaveValue("");
  });

  it("wants a CPR number or a note, and can be cancelled", async () => {
    renderPage();
    const row = (await screen.findByText("Mette Hansen")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Verificér" }));
    fireEvent.click(within(row).getByRole("button", { name: "Verificér" }));
    expect(await within(row).findByRole("alert")).toHaveTextContent("Skriv et CPR-nummer eller en note.");
    expect(PUT).not.toHaveBeenCalled();
    fireEvent.click(within(row).getByRole("button", { name: "Annullér" }));
    expect(within(row).queryByLabelText("CPR-nummer")).toBeNull();
  });

  it("dismisses a request after asking", async () => {
    POST.mockResolvedValue({ data: null });
    renderPage();
    const row = (await screen.findByText("Mette Hansen")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Afvis" }));
    const dialog = await screen.findByRole("dialog", { name: "Afvis anmodningen?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Afvis" }));
    await waitFor(() =>
      expect(POST).toHaveBeenCalledWith("/admin/verification-requests/{id}/dismiss", { params: { path: { id: 9 } } }),
    );
  });

  it("verifies an account that sent no request with a note alone (a test or App Store review account)", async () => {
    PUT.mockResolvedValue({ data: GRANTED });
    renderPage();
    await lookUp("review@example.dk");
    expect(await screen.findByText("Review Konto")).toBeInTheDocument();
    expect(screen.getByText("Ikke verificeret.")).toBeInTheDocument();

    const form = screen.getByRole("form", { name: "Verificér Review Konto" });
    fireEvent.change(within(form).getByLabelText("Note"), { target: { value: "App Store review" } });
    // No CPR to read the age from: the admin vouches for 18+.
    fireEvent.click(within(form).getByLabelText(/fyldt 18 år/));
    fireEvent.click(within(form).getByRole("button", { name: "Verificér" }));
    await waitFor(() =>
      expect(PUT).toHaveBeenCalledWith("/admin/users/{id}/theta-verification", {
        params: { path: { id: 77 } },
        body: { note: "App Store review", confirmedAdult: true },
      }),
    );
  });

  it("offers only the note when the server has no CPR key, and says why", async () => {
    status = { ...STATUS, cprConfigured: false };
    renderPage();
    expect(await screen.findByText(/CPR-nøglen er ikke sat på serveren/)).toBeInTheDocument();
    await lookUp("77");
    const form = await screen.findByRole("form", { name: "Verificér Review Konto" });
    expect(within(form).queryByLabelText("CPR-nummer")).toBeNull();
  });

  it("shows who verified an account and how, and revokes after asking", async () => {
    lookedUp = { id: 77, name: "Review Konto", email: "review@example.dk", verification: { ...GRANTED, request: { id: 3, reason: "x", createdAt: "2027-01-01T00:00:00Z" } } };
    DELETE.mockResolvedValue({ data: NO_VERIFICATION });
    renderPage();
    await lookUp("77");
    expect(await screen.findByText(/Verificeret af Theta 3\. januar 2027.* af Support Person\./)).toBeInTheDocument();
    expect(screen.getByText(/Note: App Store review/)).toBeInTheDocument();
    expect(screen.getByText("Har en åben mødeanmodning.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Tilbagekald verificering" }));
    const dialog = await screen.findByRole("dialog", { name: "Tilbagekald verificeringen?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Tilbagekald verificering" }));
    await waitFor(() =>
      expect(DELETE).toHaveBeenCalledWith("/admin/users/{id}/theta-verification", { params: { path: { id: 77 } } }),
    );
  });

  /** "Bekræft navn" (tier 2): Theta reads the legal name off the ID shown in the meeting. */
  it("confirms the name of somebody Theta verified, as typed off the ID", async () => {
    lookedUp = { id: 77, name: "Review Konto", email: "review@example.dk", verification: GRANTED };
    PUT.mockResolvedValue({ data: { ...GRANTED, verifiedName: { legalName: "Anna Marie Larsen", source: "theta" } } });
    renderPage();
    await lookUp("77");
    const form = await screen.findByRole("form", { name: "Bekræft navnet på Review Konto" });
    const field = within(form).getByLabelText("Fulde navn (som på legitimationen)");

    // One word is not a name to pick a first and a last from.
    fireEvent.change(field, { target: { value: "Anna" } });
    fireEvent.click(within(form).getByRole("button", { name: "Bekræft navn" }));
    expect(await within(form).findByText("Skriv mindst to navne.")).toBeInTheDocument();
    expect(PUT).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "  Anna  Marie Larsen " } });
    fireEvent.click(within(form).getByRole("button", { name: "Bekræft navn" }));
    await waitFor(() =>
      expect(PUT).toHaveBeenCalledWith("/admin/users/{id}/verified-name", {
        params: { path: { id: 77 } },
        body: { legalName: "Anna Marie Larsen" },
      }),
    );
    expect(await screen.findByText("Review Konto har nu et bekræftet navn.")).toBeInTheDocument();
  });

  it("shows a confirmed name with its source, and offers no form for it or for a MitID-verified person", async () => {
    lookedUp = {
      id: 77,
      name: "Review Konto",
      email: "review@example.dk",
      verification: { ...GRANTED, verifiedName: { legalName: "Anna Marie Larsen", source: "theta" } },
    };
    const first = renderPage();
    await lookUp("77");
    expect(await screen.findByText("Navn bekræftet af Theta ud fra legitimation: Anna Marie Larsen")).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Bekræft navnet på Review Konto" })).toBeNull();
    first.unmount();

    lookedUp = { id: 77, name: "Review Konto", email: "review@example.dk", verification: { ...NO_VERIFICATION, mitIdVerifiedAt: "2026-05-01T08:00:00Z" } };
    renderPage();
    await lookUp("77");
    expect(await screen.findByText(/Verificeret med MitID 1\. maj 2026/)).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Bekræft navnet på Review Konto" })).toBeNull();
  });

  it("says a MitID-verified account is, and that nobody matches a lookup that finds none", async () => {
    lookedUp = { id: 77, name: "Review Konto", email: "review@example.dk", verification: { ...NO_VERIFICATION, mitIdVerifiedAt: "2026-05-01T08:00:00Z" } };
    const first = renderPage();
    await lookUp("77");
    expect(await screen.findByText(/Verificeret med MitID 1\. maj 2026/)).toBeInTheDocument();
    first.unmount();

    lookedUp = null;
    renderPage();
    await lookUp("nobody@example.dk");
    expect(await screen.findByRole("alert")).toHaveTextContent("Ingen person med den e-mail eller det id.");
  });

  /** drizzle/0201: support gives a name change back and releases a MitID, each logged. */
  it("gives an extra name change with an optional note, and shows the log", async () => {
    lookedUp = {
      id: 77,
      name: "Review Konto",
      email: "review@example.dk",
      verification: {
        ...NO_VERIFICATION,
        nameChangesLeft: 0,
        supportLog: [{ kind: "name_change", note: "Gift", by: { id: 1, name: "Support" }, createdAt: "2027-01-03T10:00:00Z" }],
      },
    };
    POST.mockResolvedValue({ data: { ...NO_VERIFICATION, nameChangesLeft: 1 } });
    renderPage();
    await lookUp("77");
    expect(await screen.findByText("Navneskift tilbage: 0")).toBeInTheDocument();
    expect(screen.getByText(/Ekstra navneskift .* af Support: Gift/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Giv et ekstra navneskift" }));
    fireEvent.change(screen.getByLabelText("Hvorfor? (valgfrit)"), { target: { value: " Navneskift i folkeregistret " } });
    const buttons = screen.getAllByRole("button", { name: "Giv et ekstra navneskift" });
    fireEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() =>
      expect(POST).toHaveBeenCalledWith("/admin/users/{id}/name-changes", {
        params: { path: { id: 77 } },
        body: { note: "Navneskift i folkeregistret" },
      }),
    );
  });

  it("releases a MitID only after a confirm, and offers no release for a banned identity", async () => {
    lookedUp = {
      id: 77,
      name: "Review Konto",
      email: "review@example.dk",
      verification: { ...NO_VERIFICATION, mitIdVerifiedAt: "2026-05-01T08:00:00Z", mitidReleasable: true },
    };
    POST.mockResolvedValue({ data: NO_VERIFICATION });
    const first = renderPage();
    await lookUp("77");
    fireEvent.click(await screen.findByRole("button", { name: "Frigiv MitID" }));
    const dialog = await screen.findByRole("dialog", { name: "Frigiv MitID?" });
    expect(dialog).toHaveTextContent("MitID kan derefter bruges på en anden konto.");
    expect(POST).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Frigiv MitID" }));
    await waitFor(() =>
      expect(POST).toHaveBeenCalledWith("/admin/users/{id}/mitid-release", { params: { path: { id: 77 } }, body: {} }),
    );
    first.unmount();

    lookedUp = {
      id: 77,
      name: "Review Konto",
      email: "review@example.dk",
      verification: { ...NO_VERIFICATION, mitidBanned: true, mitidReleasable: true },
    };
    renderPage();
    await lookUp("77");
    expect(await screen.findByText(/MitID kan ikke frigives/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Frigiv MitID" })).toBeNull();
  });

  it("sends the announcement only after a confirm that says how many get it, then shows it as sent", async () => {
    POST.mockResolvedValue({ data: { requiredFrom: "2027-01-15", sentAt: "2027-01-04T12:00:00Z", recipientCount: 12 } });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Send varsel" }));
    expect(POST).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { name: "Send varslet nu?" });
    // The mail's recipients, not everybody unverified.
    expect(dialog).toHaveTextContent("9 personer får en mail om, at verificering bliver obligatorisk den 15. januar 2027.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send varsel" }));

    await waitFor(() => expect(POST).toHaveBeenCalledWith("/admin/verification/announcement", {}));
    expect(await screen.findByText(/Varslet blev sendt 4\. januar 2027.* til 12 personer\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send varsel" })).toBeNull();
  });

  it("shows an announcement already sent, with no button to send it twice", async () => {
    status = { ...STATUS, announcement: { requiredFrom: "2027-01-15", sentAt: "2027-01-04T12:00:00Z", recipientCount: 1 } };
    renderPage();
    expect(await screen.findByText(/Varslet blev sendt .* til 1 person\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send varsel" })).toBeNull();
  });

  it("says why the announcement could not be sent", async () => {
    POST.mockRejectedValue(new ThetaError({ code: "emailDisabled", message: "Mail er slået fra.", status: 422 }));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Send varsel" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Send varsel" }));
    expect(await screen.findByText("Mail er slået fra.")).toBeInTheDocument();
  });
});
