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

const radios = (legend: string) =>
  within(screen.getByRole("group", { name: legend }))
    .getAllByRole("radio")
    .map((r) => (r.closest("label") as HTMLElement).textContent);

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

  it("offers any word but the last as the first name, and only later words as the last", () => {
    renderSection();
    expect(radios("Fornavn")).toEqual(["Anna", "Marie", "Holm"]);
    expect(radios("Efternavn")).toEqual(["Marie", "Holm", "Larsen"]);
    expect(screen.getByText("Anna Larsen")).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole("group", { name: "Fornavn" })).getByRole("radio", { name: "Holm" }));
    // The last name must come after the first: only Larsen is left, and picked.
    expect(radios("Efternavn")).toEqual(["Larsen"]);
    expect(screen.getByRole("radio", { name: "Larsen" })).toBeChecked();
    expect(screen.getByText("Holm Larsen")).toBeInTheDocument();
  });

  it("sends the offer's token with the two word indexes, and drops the offer", async () => {
    PUT.mockResolvedValue({ data: { legalName: "Anna Marie Holm Larsen", source: "mitid" } });
    renderSection();
    const first = within(screen.getByRole("group", { name: "Fornavn" }));
    fireEvent.click(first.getByRole("radio", { name: "Marie" }));
    const last = within(screen.getByRole("group", { name: "Efternavn" }));
    fireEvent.click(last.getByRole("radio", { name: "Holm" }));
    expect(screen.getByText("Marie Holm")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Gem" }));
    await waitFor(() =>
      expect(PUT).toHaveBeenCalledWith("/me/verified-name", { body: { token: "sealed", first: 1, last: 2 } }),
    );
    await waitFor(() => expect(sessionStorage.getItem(NAME_OFFER_KEY)).toBeNull());
  });

  it("Annuller throws the offer away and sends nothing", () => {
    renderSection();
    fireEvent.click(screen.getByRole("button", { name: "Annuller" }));
    expect(sessionStorage.getItem(NAME_OFFER_KEY)).toBeNull();
    expect(screen.queryByRole("group", { name: "Fornavn" })).toBeNull();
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
    // Starts at the name shown now.
    expect(within(screen.getByRole("group", { name: "Fornavn" })).getByRole("radio", { name: "Anna" })).toBeChecked();
    expect(within(screen.getByRole("group", { name: "Efternavn" })).getByRole("radio", { name: "Larsen" })).toBeChecked();
    fireEvent.click(within(screen.getByRole("group", { name: "Efternavn" })).getByRole("radio", { name: "Holm" }));
    fireEvent.click(screen.getByRole("button", { name: "Gem" }));
    await waitFor(() => expect(PUT).toHaveBeenCalledWith("/me/verified-name", { body: { first: 0, last: 2 } }));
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
