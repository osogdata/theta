import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaError } from "@theta/api-client";
import { DeleteAccountDialog } from "../DeleteAccountDialog";
import type { AccountDeletionPreview } from "@/lib/api/session";

/**
 * "Slet konto" (OSO-692). The dialog is the only warning before an
 * irreversible delete, so what it SAYS is under test: the counts, the groups
 * that go with it, the password error — and that success leaves the member
 * signed out on the front page.
 */

const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh, push: vi.fn() }),
}));

const fetchAccountDeletionPreview = vi.fn();
const deleteAccount = vi.fn();
const requestAccountCode = vi.fn();
vi.mock("@/lib/api/session", () => ({
  fetchAccountDeletionPreview: () => fetchAccountDeletionPreview(),
  deleteAccount: (proof: unknown) => deleteAccount(proof),
  requestAccountCode: () => requestAccountCode(),
}));

const PREVIEW: AccountDeletionPreview = {
  posts: 12,
  messages: 3,
  documents: 2,
  events: 1,
  soleAdminGroups: [],
  lastSiteAdmin: false,
};

function renderDialog({ hasPassword = true } = {}) {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DeleteAccountDialog hasPassword={hasPassword} email="bruger@example.com" onClose={onClose} />
    </QueryClientProvider>,
  );
  return { onClose };
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchAccountDeletionPreview.mockResolvedValue(PREVIEW);
});

describe("DeleteAccountDialog", () => {
  it("warns with the counts and deletes on the password, then leaves for the front page", async () => {
    deleteAccount.mockResolvedValue(undefined);
    renderDialog();

    expect(await screen.findByText(/Dine 12 opslag og kommentarer og 3 beskeder/)).toBeInTheDocument();
    expect(screen.getByText(/Dine 2 dokumenter og 1 begivenheder/)).toBeInTheDocument();

    // Pressed too early, it says what is missing and goes there, rather than sitting greyed out.
    const submit = screen.getByRole("button", { name: "Slet min konto" });
    fireEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("Skriv din adgangskode.");
    const password = screen.getByLabelText("Bekræft med din adgangskode");
    expect(password).toHaveFocus();
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(deleteAccount).not.toHaveBeenCalled();

    fireEvent.change(password, { target: { value: "hemmelig" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(submit);

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(deleteAccount).toHaveBeenCalledWith({ currentPassword: "hemmelig" });
    expect(requestAccountCode).not.toHaveBeenCalled();
  });

  /** OSO-1081: an event sign-up's account has no password, so a code by mail confirms. */
  it("without a password: sends a code to the address, then deletes on it", async () => {
    requestAccountCode.mockResolvedValue(undefined);
    deleteAccount.mockResolvedValue(undefined);
    renderDialog({ hasPassword: false });

    expect(await screen.findByText(/en kode, som vi sender til bruger@example.com/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Bekræft med din adgangskode")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Slet min konto" }));
    expect(await screen.findByText("Bekræft med koden fra din mail.")).toBeInTheDocument();
    expect(deleteAccount).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Send kode" }));
    expect(await screen.findByText("Vi har sendt en kode til bruger@example.com.")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Slet min konto" });
    fireEvent.change(screen.getByLabelText("Kode fra mailen"), { target: { value: " 123456 " } });
    fireEvent.click(submit);

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(deleteAccount).toHaveBeenCalledWith({ emailCode: "123456" });
  });

  it("without a password: shows the server's word for a wrong code, and sends again", async () => {
    requestAccountCode.mockResolvedValue(undefined);
    deleteAccount.mockRejectedValue(
      new ThetaError({
        code: "validationFailed",
        message: "x",
        status: 422,
        fields: [{ path: "emailCode", code: "validationFailed", message: "Koden er forkert eller udløbet." }],
      }),
    );
    renderDialog({ hasPassword: false });

    await screen.findByText(/en kode, som vi sender til/);
    fireEvent.click(screen.getByRole("button", { name: "Send kode" }));
    fireEvent.change(await screen.findByLabelText("Kode fra mailen"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Slet min konto" }));
    expect(await screen.findByText("Koden er forkert eller udløbet.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Send igen" }));
    await waitFor(() => expect(requestAccountCode).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Koden er forkert eller udløbet.")).toBeNull());
    expect(replace).not.toHaveBeenCalled();
  });

  it("shows the server's word for a wrong password", async () => {
    deleteAccount.mockRejectedValue(
      new ThetaError({
        code: "validationFailed",
        message: "x",
        status: 422,
        fields: [
          {
            path: "currentPassword",
            code: "validationFailed",
            message: "Den nuværende adgangskode er forkert.",
          },
        ],
      }),
    );
    renderDialog();

    fireEvent.change(await screen.findByLabelText("Bekræft med din adgangskode"), {
      target: { value: "forkert" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Slet min konto" }));

    expect(await screen.findByText("Den nuværende adgangskode er forkert.")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("warns that the member's sole-admin groups go too, and deletes them only once ticked", async () => {
    fetchAccountDeletionPreview.mockResolvedValue({
      ...PREVIEW,
      soleAdminGroups: [{ id: 4, name: "Havelauget", slug: "havelauget" }],
    });
    deleteAccount.mockResolvedValue(undefined);
    renderDialog();

    expect(await screen.findByText("Gruppen bliver også slettet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Havelauget" })).toHaveAttribute(
      "href",
      "/grupper/havelauget",
    );
    fireEvent.change(screen.getByLabelText("Bekræft med din adgangskode"), {
      target: { value: "hemmelig" },
    });
    const submit = screen.getByRole("button", { name: "Slet min konto" });
    fireEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Sæt flueben ovenfor for at bekræfte, at gruppen skal slettes.",
    );
    const box = screen.getByLabelText("Ja, slet også gruppen");
    expect(box).toHaveFocus();
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(deleteAccount).not.toHaveBeenCalled();

    fireEvent.click(box);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(submit);

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(deleteAccount).toHaveBeenCalledWith({ currentPassword: "hemmelig", deleteGroupIds: [4] });
  });

  it("asks again when a refused delete reloads a different list of groups", async () => {
    fetchAccountDeletionPreview.mockResolvedValueOnce({
      ...PREVIEW,
      soleAdminGroups: [{ id: 4, name: "Havelauget", slug: "havelauget" }],
    });
    fetchAccountDeletionPreview.mockResolvedValue({
      ...PREVIEW,
      soleAdminGroups: [
        { id: 4, name: "Havelauget", slug: "havelauget" },
        { id: 9, name: "Strikkeklubben", slug: "strikkeklubben" },
      ],
    });
    deleteAccount.mockRejectedValue(
      new ThetaError({
        code: "lastAdmin",
        message: "Du er den eneste administrator af Strikkeklubben.",
        status: 409,
      }),
    );
    renderDialog();

    fireEvent.change(await screen.findByLabelText("Bekræft med din adgangskode"), {
      target: { value: "hemmelig" },
    });
    fireEvent.click(screen.getByLabelText("Ja, slet også gruppen"));
    fireEvent.click(screen.getByRole("button", { name: "Slet min konto" }));

    expect(await screen.findByRole("link", { name: "Strikkeklubben" })).toBeInTheDocument();
    expect(screen.getByLabelText("Ja, slet også grupperne")).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Slet min konto" }));
    expect(
      await screen.findByText("Sæt flueben ovenfor for at bekræfte, at grupperne skal slettes."),
    ).toBeInTheDocument();
    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
  });

  it("refuses the last site admin", async () => {
    fetchAccountDeletionPreview.mockResolvedValue({ ...PREVIEW, lastSiteAdmin: true });
    renderDialog();

    expect(await screen.findByText(/sidste administrator af Theta/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Slet min konto" })).toBeNull();
  });
});
