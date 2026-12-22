import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { PlaceField, type Place } from "../PlaceField";
import type { MapArea } from "../PinPickerMap";

/** OSO-1329: the group forms' one "Placering" field, an area or a pin. The event's pin-only mode is PinPicker.test.tsx. */

// Leaflet needs a layout engine; the inner map is stubbed and its props are the assertion.
vi.mock("next/dynamic", () => ({
  __esModule: true,
  default: () =>
    function MapStub({ area, onPick }: { area: MapArea | null; onPick: (p: { lat: number; lng: number }) => void }) {
      return (
        <div>
          <span data-testid="area">
            {area ? JSON.stringify({ token: area.token, bounds: area.bounds, centre: area.centre, outline: !!area.polygons }) : ""}
          </span>
          <button type="button" onClick={() => onPick({ lat: 1, lng: 2 })}>
            stub-click
          </button>
        </div>
      );
    },
}));

const hits = [{ label: "Aarhusgade 1, 2100 København Ø", point: { lat: 55.7, lng: 12.58 } }];
const SHAPE = { bbox: [[56, 10], [56.3, 10.4]], polygons: [[[[56, 10], [56.3, 10], [56.3, 10.4], [56, 10]]]] };
const shapes: string[] = [];
const server = setupServer(
  http.get("/api/v1/places/search", () => HttpResponse.json({ data: hits, meta: { requestId: "t" } })),
  http.get("/api/v1/places/areas/:token/shape", ({ params }) => {
    shapes.push(String(params.token));
    return params.token === "kommune:0751"
      ? HttpResponse.json({ data: SHAPE, meta: { requestId: "t" } })
      : HttpResponse.json({ error: { code: "notFound", message: "x" }, meta: { requestId: "t" } }, { status: 404 });
  }),
);
beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  shapes.length = 0;
});
afterAll(() => server.close());

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const NONE: Place = { baseLocation: null, point: null };
const field = () => screen.getByRole("combobox", { name: "Placering" });
const type = (q: string) => fireEvent.change(field(), { target: { value: q } });

describe("PlaceField", () => {
  it("is labelled Placering, with its help", () => {
    render(<PlaceField areas value={NONE} onChange={vi.fn()} />, { wrapper });
    expect(field()).toHaveAttribute("placeholder", "Søg region, kommune, postnummer eller adresse");
    expect(field()).toHaveAccessibleDescription(/Vælg et område eller en adresse, eller klik på kortet/);
  });

  it("suggests areas first, then addresses, each with its kind", async () => {
    render(<PlaceField areas value={NONE} onChange={vi.fn()} />, { wrapper });
    type("Aarhus");
    await screen.findByText(hits[0].label);
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveTextContent("Aarhus Kommune");
    expect(options[0]).toHaveTextContent(/Kommune$/);
    expect(options.at(-1)).toHaveTextContent(`${hits[0].label}Adresse`);
  });

  it("an area clears the pin; an address sets one", async () => {
    const onChange = vi.fn();
    render(<PlaceField areas value={{ baseLocation: "region:1081", point: null }} onChange={onChange} />, { wrapper });
    type("Aarhus");
    fireEvent.click(screen.getByText("Aarhus Kommune"));
    expect(onChange).toHaveBeenLastCalledWith({ baseLocation: "kommune:0751", point: null, address: null });
    type("Aarhus");
    fireEvent.click(await screen.findByText(hits[0].label));
    expect(onChange).toHaveBeenLastCalledWith({ baseLocation: "region:1081", point: hits[0].point, address: hits[0].label });
  });

  it("picks an area with the keyboard", () => {
    const onChange = vi.fn();
    render(<PlaceField areas value={NONE} onChange={onChange} />, { wrapper });
    type("8000");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith({ baseLocation: "postnummer:8000", point: null, address: null });
  });

  it("a map click places a pin over the area", () => {
    const onChange = vi.fn();
    render(<PlaceField areas value={{ baseLocation: "kommune:0751", point: null }} onChange={onChange} />, { wrapper });
    fireEvent.click(screen.getByText("stub-click"));
    expect(onChange).toHaveBeenLastCalledWith({ baseLocation: "kommune:0751", point: { lat: 1, lng: 2 }, address: null });
  });

  it("names a chosen area, draws its outline, and Fjern clears it", async () => {
    const onChange = vi.fn();
    render(<PlaceField areas value={{ baseLocation: "kommune:0751", point: null }} onChange={onChange} />, { wrapper });
    expect(screen.getByRole("status")).toHaveTextContent("Aarhus Kommune");
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("area").textContent!)).toMatchObject({ token: "kommune:0751", bounds: SHAPE.bbox, outline: true }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Fjern" }));
    expect(onChange).toHaveBeenLastCalledWith({ baseLocation: null, point: null, address: null });
  });

  it("centres on an area the server has no outline for", async () => {
    render(<PlaceField areas value={{ baseLocation: "postnummer:1050", point: null }} onChange={vi.fn()} />, { wrapper });
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("area").textContent!)).toMatchObject({ bounds: null, outline: false, centre: [55.68065, 12.586] }),
    );
    expect(shapes).toEqual(["postnummer:1050"]);
  });

  it("does not ask for Hele Danmark's outline", () => {
    render(<PlaceField areas value={{ baseLocation: "land:dk", point: null }} onChange={vi.fn()} />, { wrapper });
    expect(JSON.parse(screen.getByTestId("area").textContent!)).toMatchObject({ token: "land:dk", centre: [56.25, 9.6] });
    expect(shapes).toEqual([]);
  });

  it("shows Grønland by name, without asking for an outline", () => {
    render(<PlaceField areas value={{ baseLocation: "land:gl", point: null }} onChange={vi.fn()} />, { wrapper });
    expect(screen.getByRole("status")).toHaveTextContent("Grønland");
    expect(JSON.parse(screen.getByTestId("area").textContent!)).toMatchObject({ token: "land:gl", centre: [64.18, -51.72] });
    expect(shapes).toEqual([]);
  });

  it("shows the pin, not the area, and Fjern leaves the area it had", () => {
    const onChange = vi.fn();
    render(<PlaceField areas value={{ baseLocation: "kommune:0751", point: { lat: 1, lng: 2 } }} onChange={onChange} />, { wrapper });
    expect(screen.getByRole("status")).toHaveTextContent("Nålen er sat");
    expect(screen.getByTestId("area").textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Fjern" }));
    expect(onChange).toHaveBeenLastCalledWith({ baseLocation: "kommune:0751", point: null, address: null });
  });

  it("still offers areas when address search is down, and says so", async () => {
    server.use(
      http.get("/api/v1/places/search", () =>
        HttpResponse.json({ error: { code: "placesUnavailable", message: "x" }, meta: { requestId: "t" } }, { status: 503 }),
      ),
    );
    render(<PlaceField areas value={NONE} onChange={vi.fn()} />, { wrapper });
    type("Aarhus");
    expect(await screen.findByText("Adresser kan ikke søges lige nu. Klik på kortet for at sætte en nål.")).toBeTruthy();
    expect(screen.getByText("Aarhus Kommune")).toBeTruthy();
  });

  it("says so when nothing is found", async () => {
    server.use(http.get("/api/v1/places/search", () => HttpResponse.json({ data: [], meta: { requestId: "t" } })));
    render(<PlaceField areas value={NONE} onChange={vi.fn()} />, { wrapper });
    type("xyzzy");
    expect(await screen.findByText("Ingen steder fundet")).toBeTruthy();
  });
});

/** OSO-1488: the event form's Sted, a named address field and no map until there is a pin. */
describe("PlaceField, compact", () => {
  it("names its field Adresse and shows the map only once there is a pin", () => {
    const { rerender } = render(<PlaceField compact value={NONE} onChange={vi.fn()} />, { wrapper });
    expect(screen.getByRole("combobox", { name: "Adresse" })).toBeDefined();
    expect(screen.queryByRole("group", { name: /^Kort/ })).toBeNull();
    rerender(<PlaceField compact value={{ baseLocation: null, point: { lat: 55.7, lng: 12.58 } }} onChange={vi.fn()} />);
    expect(screen.getByRole("group", { name: /^Kort/ })).toBeDefined();
    expect(screen.getByText("Træk nålen for at flytte den")).toBeDefined();
  });

  it("holds its header in the same frame as the search (OSO-1488)", () => {
    render(
      <PlaceField compact header={<input aria-label="Stedets navn" />} value={NONE} onChange={vi.fn()} />,
      { wrapper },
    );
    const name = screen.getByRole("textbox", { name: "Stedets navn" });
    const search = screen.getByRole("combobox", { name: "Adresse" });
    expect(name.parentElement).toBe(search.closest("[class*='rounded-control border']"));
  });
});
