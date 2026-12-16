import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PostCard } from "@theta/api-client";
import { ThetaNewsManage } from "../thetaNews/ThetaNewsManage";

/**
 * A SITE ADMIN'S "OVERSKRIFT OG TID", "TEKST OG BILLEDER" AND "SLET" UNDER AN
 * ARTICLE (OSO-2326, D13): only what was changed is sent, a time nobody
 * touched never blocks a headline fix, and deleting from the article's own
 * page leaves it.
 */

const meta = { requestId: "r" };
const patches: unknown[] = [];
let deleteFails = false;
const server = setupServer(
  http.patch("*/api/v1/theta-news/:id", async ({ request }) => {
    patches.push(await request.json());
    return HttpResponse.json({ data: { id: 77 }, meta });
  }),
  http.delete("*/api/v1/theta-news/:id", () =>
    deleteFails
      ? HttpResponse.json({ error: { code: "internalError", message: "x" }, meta }, { status: 500 })
      : new HttpResponse(null, { status: 204 }),
  ),
  http.all("*", () => HttpResponse.json({ error: { code: "notFound", message: "x" }, meta }, { status: 404 })),
);
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  patches.length = 0;
  deleteFails = false;
  vi.useRealTimers();
});
afterAll(() => server.close());

const post = (publishAt: string, published: boolean) =>
  ({
    id: 77,
    group: { id: 901, slug: "901", name: "Nyheder fra Theta" },
    thetaNews: { headline: "Afstemninger i chatten", publishAt, published, commentsClosed: false, canManage: true as boolean },
  }) as unknown as Pick<PostCard, "id" | "thetaNews" | "group">;

function renderManage(p = post(new Date(Date.now() + 3600_000).toISOString(), false), onDeleted?: () => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ThetaNewsManage post={p} onDeleted={onDeleted} />
    </QueryClientProvider>,
  );
}

describe("ThetaNewsManage (OSO-2326)", () => {
  it("offers headline and time, text and pictures, and delete", () => {
    renderManage();
    expect(screen.getByRole("button", { name: /^Overskrift og tid/ })).toHaveTextContent("Overskrift og tid");
    expect(screen.getByRole("button", { name: /^Tekst og billeder/ })).toHaveTextContent("Tekst og billeder");
    expect(screen.getByRole("button", { name: /^Slet/ })).toBeInTheDocument();
  });

  it("draws nothing for a reader who cannot manage it", () => {
    const p = post(new Date().toISOString(), true);
    p.thetaNews!.canManage = false;
    renderManage(p);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("saves a new headline on a scheduled post whose time passed while the dialog stood open", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T08:00:00"));
    renderManage(post(new Date("2026-12-12T08:30:00").toISOString(), false));
    fireEvent.click(screen.getByRole("button", { name: /^Overskrift og tid/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Overskrift"), { target: { value: "Afstemninger, nu også i chatten" } });
    act(() => vi.setSystemTime(new Date("2026-12-12T09:00:00")));
    fireEvent.click(within(dialog).getByRole("button", { name: "Gem" }));
    await waitFor(() => expect(patches).toEqual([{ headline: "Afstemninger, nu også i chatten" }]));
  });

  it("still refuses a time moved into the past", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T08:00:00"));
    renderManage(post(new Date("2026-12-12T10:00:00").toISOString(), false));
    fireEvent.click(screen.getByRole("button", { name: /^Overskrift og tid/ }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Tidspunkt"), { target: { value: "2026-12-12T07:00" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Gem" }));
    expect(within(dialog).getByText("Vælg et tidspunkt, der ikke er gået.")).toBeInTheDocument();
    expect(patches).toEqual([]);
  });

  it("leaves the post's page once it is deleted", async () => {
    const onDeleted = vi.fn();
    renderManage(undefined, onDeleted);
    fireEvent.click(screen.getByRole("button", { name: /^Slet/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Slet" }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
  });

  it("opens the delete again without the last attempt's error", async () => {
    deleteFails = true;
    renderManage();
    fireEvent.click(screen.getByRole("button", { name: /^Slet/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Slet" }));
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Luk|Tilbage|Annullér/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^Slet/ }));
    expect(within(screen.getByRole("dialog")).queryByRole("alert")).toBeNull();
  });
});
