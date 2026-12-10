import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ThetaError } from "@theta/api-client";

/**
 * "Bekræftet navn" in Indstillinger › Verificering: off (MitID, Theta), the
 * picker over an offer from MitID, and on (Skift viste navn, Slå fra).
 */
vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const state = vi.hoisted(() => ({ me: {} as Record<string, unknown> }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useMe: () => ({ data: state.me, isLoading: false }),
  meKey: ["v1", "me"],
}));
type Args = { body?: unknown };
const PUT = vi.fn<(path: string, args: Args) => Promise<{ data: unknown }>>();
const DELETE = vi.fn<(path: string, args: Args) => Promise<{ data: unknown }>>();
vi.mock("@/lib/api/theta", () => ({
  thetaApi: { http: { PUT: (p: string, a: Args) => PUT(p, a), DELETE: (p: string, a: Args) => DELETE(p, a) } },
  dataOf: (r: { data: unknown }) => r.data,
  unwrapV1: (r: unknown) => r,
}));

import { VerifiedNameSection } from "../VerifiedNameSection";
import { NAME_OFFER_KEY } from "@/lib/hooks/useVerifiedName";

const OFF = { id: 7, name: "Anna Larsen", firstName: "Anna", lastName: "Larsen", verifiedName: null };
const ON = { ...OFF, verifiedName: { legalName: "Anna Marie Holm Larsen", source: "mitid" } };

beforeEach(() => {
  sessionStorage.clear();
  state.me = OFF;
  PUT.mockReset();
  DELETE.mockReset();
});

function renderSection(method: "mitid" | "theta" = "mitid") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <VerifiedNameSection method={method} />
    </QueryClientProvider>,
  );
}

const chips = () =>
  within(screen.getByRole("list", { name: "Dit fulde navn" }))
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label"));

describe("Bekræftet navn, off", () => {
  it("offers MitID for the name to somebody verified with MitID", () => {
    renderSection("mitid");
    expect(screen.getByRole("heading", { name: "Bekræftet navn" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Vis bekræftet navn" })).toHaveAttribute(
      "href",
      "/verificer?formaal=navn&return=%2Findstillinger%2Fverificering",
    );
  });

  it("only explains, with no button, to somebody Theta verified", () => {
    renderSection("theta");
    expect(screen.getByText(/Theta kan bekræfte dit navn ud fra din legitimation/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Vis bekræftet navn" })).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the picker, over MitID's offer", () => {
  beforeEach(() => {
    sessionStorage.setItem(NAME_OFFER_KEY, JSON.stringify({ token: "sealed", words: ["Anna", "Marie", "Holm", "Larsen"] }));
  });

  it("starts with every word kept, flips a word with the same button, and keeps at least two", () => {
    renderSection();
    expect(chips()).toEqual(["Fjern Anna", "Fjern Marie", "Fjern Holm", "Fjern Larsen"]);
    expect(screen.getByText("Anna Marie Holm Larsen")).toBeInTheDocument();
    expect(screen.getByText("Efternavn: Larsen")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Fjern Larsen" }));
    expect(screen.getByRole("button", { name: "Vis Larsen igen" })).toBeInTheDocument();
    expect(screen.getByText("Anna Marie Holm")).toBeInTheDocument();
    expect(screen.getByText("Efternavn: Holm")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Fjern Marie" }));
    // Two left: they stay.
    expect(screen.getByText("Du skal beholde mindst to ord.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fjern Anna" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Fjern Anna" }));
    expect(screen.getByText("Anna Holm")).toBeInTheDocument();
  });

  it("sends the offer's token with the kept word indexes, and drops the offer", async () => {
    PUT.mockResolvedValue({ data: { legalName: "Anna Marie Holm Larsen", source: "mitid" } });
    renderSection();
    fireEvent.click(screen.getByRole("button", { name: "Fjern Holm" }));
    fireEvent.click(screen.getByRole("button", { name: "Gem" }));
    await waitFor(() =>
      expect(PUT).toHaveBeenCalledWith("/me/verified-name", { body: { token: "sealed", keep: [0, 1, 3] } }),
    );
    await waitFor(() => expect(sessionStorage.getItem(NAME_OFFER_KEY)).toBeNull());
  });

  it("Annuller throws the offer away and sends nothing", () => {
    renderSection();
    fireEvent.click(screen.getByRole("button", { name: "Annuller" }));
    expect(sessionStorage.getItem(NAME_OFFER_KEY)).toBeNull();
    expect(screen.queryByRole("list", { name: "Dit fulde navn" })).toBeNull();
    expect(screen.getByRole("link", { name: "Vis bekræftet navn" })).toBeInTheDocument();
    expect(PUT).not.toHaveBeenCalled();
  });
});

describe("Bekræftet navn, on", () => {
  beforeEach(() => {
    state.me = ON;
  });

  it("shows the legal name and the shown name", () => {
    renderSection();
    expect(screen.getByText("Anna Marie Holm Larsen")).toBeInTheDocument();
    expect(screen.getByText("Anna Larsen")).toBeInTheDocument();
  });

  it("Skift viste navn picks among the stored name's words, sends no token, and shows the server's dated refusal", async () => {
    PUT.mockRejectedValue(
      new ThetaError({ code: "conflict", message: "Du kan skifte navn igen den 8. januar 2027.", status: 409 }),
    );
    renderSection();
    fireEvent.click(screen.getByRole("button", { name: "Skift viste navn" }));
    // Starts at the name shown now: Anna and Larsen kept, the middle names left out.
    expect(chips()).toEqual(["Fjern Anna", "Vis Marie igen", "Vis Holm igen", "Fjern Larsen"]);
    fireEvent.click(screen.getByRole("button", { name: "Vis Holm igen" }));
    fireEvent.click(screen.getByRole("button", { name: "Gem" }));
    await waitFor(() => expect(PUT).toHaveBeenCalledWith("/me/verified-name", { body: { keep: [0, 2, 3] } }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Du kan skifte navn igen den 8. januar 2027.");
  });

  it("Slå fra asks first, says the name is then locked for 30 days, and sends DELETE", async () => {
    DELETE.mockResolvedValue({ data: null });
    renderSection();
    fireEvent.click(screen.getByRole("button", { name: "Slå fra" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("ikke ændre det de næste 30 dage");
    fireEvent.click(within(dialog).getByRole("button", { name: "Slå fra" }));
    await waitFor(() => expect(DELETE).toHaveBeenCalledWith("/me/verified-name", {}));
  });
});
