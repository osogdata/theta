import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/api/feedbackFaq", () => ({
  getFeedbackFaq: api.get,
  saveFeedbackFaq: api.save,
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
const nav = vi.hoisted(() => ({ replace: vi.fn(), back: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav, usePathname: () => "/om/faq/rediger" }));
const notice = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock("@/lib/notice", async (actual) => ({ ...(await actual<object>()), showNotice: notice.show }));

import { FaqCard, FeedbackFaqEditPage, FeedbackFaqPage } from "../FeedbackFaqPage";

const topics = [
  { name: "Generelt", questions: [{ question: "Kan man være venner?", answer: "Ikke lige nu." }] },
];

function show(Page = FeedbackFaqPage) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
}

describe("Ofte stillede spørgsmål", () => {
  beforeEach(() => {
    api.get.mockReset();
    api.save.mockReset();
    nav.replace.mockReset();
    notice.show.mockReset();
  });

  it("shows the topics and their questions, with no Redigér for a reader", async () => {
    api.get.mockResolvedValue({ topics, can: { edit: false } });
    show();
    expect(await screen.findByRole("heading", { level: 1, name: "Ofte stillede spørgsmål" })).toBeTruthy();
    expect(screen.getAllByText("Kan man være venner?").length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: "Redigér" })).toBeNull();
  });

  it("links up to Om Theta", async () => {
    api.get.mockResolvedValue({ topics, can: { edit: false } });
    show();
    expect((await screen.findByRole("link", { name: "Om Theta" })).getAttribute("href")).toBe("/om");
  });

  it("is a box with an h2 on Om Theta, from the server's read, with Redigér for an admin", () => {
    api.get.mockResolvedValue({ topics, can: { edit: true } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FaqCard initial={{ topics, can: { edit: true } }} id="faq" />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Ofte stillede spørgsmål" })).toBeTruthy();
    expect(screen.getAllByText("Kan man være venner?").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Redigér" }).getAttribute("href")).toBe("/om/faq/rediger");
  });

  it("says so when there are no answers", async () => {
    api.get.mockResolvedValue({ topics: [], can: { edit: false } });
    show();
    expect(await screen.findByText("Der er ingen svar endnu.")).toBeTruthy();
  });

  it("gives an admin Redigér, a link to the form's own page", async () => {
    api.get.mockResolvedValue({ topics, can: { edit: true } });
    show();
    expect((await screen.findByRole("link", { name: "Redigér" })).getAttribute("href")).toBe("/om/faq/rediger");
  });

  it("sends anyone but an admin from the form back to the questions", async () => {
    api.get.mockResolvedValue({ topics, can: { edit: false } });
    show(FeedbackFaqEditPage);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/om/faq"));
    expect(screen.queryByRole("button", { name: "Gem ændringer" })).toBeNull();
  });

  it("lets an admin rename, add and delete on the form's page, saves the whole list and stays on the form", async () => {
    api.get.mockResolvedValue({ topics, can: { edit: true } });
    api.save.mockImplementation(async (next) => ({ topics: next, can: { edit: true } }));
    show(FeedbackFaqEditPage);
    expect(await screen.findByRole("link", { name: /Ofte stillede spørgsmål/ })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Redigér: Ofte stillede spørgsmål" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Emne 1"), { target: { value: "Venner" } });
    fireEvent.click(screen.getByRole("button", { name: "Tilføj emne" }));
    fireEvent.change(screen.getByLabelText("Emne 2"), { target: { value: "Grupper" } });
    fireEvent.change(screen.getByLabelText("Spørgsmål 2.1"), { target: { value: "Hvordan opretter jeg en?" } });
    fireEvent.change(screen.getByLabelText("Svar 2.1"), { target: { value: "Under Grupper." } });
    fireEvent.click(screen.getByRole("button", { name: "Slet spørgsmål: Kan man være venner?" }));
    expect(screen.getByRole("dialog").textContent).toContain("Er du sikker på, at du vil slette spørgsmålet?");
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
    expect((screen.getByLabelText("Spørgsmål 1.1") as HTMLInputElement).value).toBe("Kan man være venner?");
    fireEvent.click(screen.getByRole("button", { name: "Slet spørgsmål: Kan man være venner?" }));
    fireEvent.click(screen.getByRole("button", { name: "Slet" }));
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

    await waitFor(() =>
      expect(api.save).toHaveBeenCalledWith([
        { name: "Venner", questions: [] },
        { name: "Grupper", questions: [{ question: "Hvordan opretter jeg en?", answer: "Under Grupper." }] },
      ]),
    );
    await waitFor(() => expect(notice.show).toHaveBeenCalledWith("Gemt"));
    // Saved, the form stays, as saved, with Gem ændringer asleep again.
    expect(nav.replace).not.toHaveBeenCalled();
    expect(nav.back).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Emne 2") as HTMLInputElement).value).toBe("Grupper");
    expect((screen.getByRole("button", { name: "Gem ændringer" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps what is typed while a save is under way", async () => {
    api.get.mockResolvedValue({ topics, can: { edit: true } });
    let answer!: (v: unknown) => void;
    api.save.mockImplementation((next) => new Promise((r) => (answer = () => r({ topics: next, can: { edit: true } }))));
    show(FeedbackFaqEditPage);
    fireEvent.change(await screen.findByLabelText("Emne 1"), { target: { value: "Venner " } });
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));
    fireEvent.change(screen.getByLabelText("Svar 1.1"), { target: { value: "Ikke lige nu " } });
    answer(undefined);
    await waitFor(() => expect(notice.show).toHaveBeenCalledWith("Gemt"));
    expect((screen.getByLabelText("Emne 1") as HTMLInputElement).value).toBe("Venner");
    expect((screen.getByLabelText("Svar 1.1") as HTMLTextAreaElement).value).toBe("Ikke lige nu ");
  });

  it("has one Gem ændringer, awake once anything changes, and asks for every field before saving", async () => {
    api.get.mockResolvedValue({ topics, can: { edit: true } });
    show(FeedbackFaqEditPage);
    await screen.findByLabelText("Emne 1");
    const save = () => screen.getByRole("button", { name: "Gem ændringer" }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Emne 1"), { target: { value: "Venner" } });
    expect(save().disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Emne 1"), { target: { value: "Generelt" } });
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Svar 1.1"), { target: { value: "Ikke endnu." } });
    expect(save().disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Tilføj spørgsmål" }));
    expect((screen.getByLabelText("Spørgsmål 1.1") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Spørgsmål 1.2") as HTMLInputElement).value).toBe("Kan man være venner?");
    fireEvent.click(save());
    expect(screen.getByRole("alert").textContent).toBe("Udfyld alle felter, før du gemmer.");
    expect(api.save).not.toHaveBeenCalled();
  });
});
