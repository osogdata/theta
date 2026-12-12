import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";

/**
 * EVERY EVENT WITH A COVER IMAGE FAILED TO SAVE, AND NOTHING SAID SO
 *
 * `handleCroppedCover` uploaded the cropped cover with `scope: {type:"avatar"}`
 * as an admitted TODO ("`UploadScope` has no variant for an event cover").
 * `POST`/`PATCH /events` put every `coverUploadId` through `resolveCover` ->
 * `scopeAdmits(row, {scope:"cover", target: <one of the event's groups>})`,
 * which is `row.scopeType !== "cover"` -> false for an `avatar` row -> `422
 * attachmentNotOwned`, whose message accuses the author of using somebody
 * else's file. The frontend suite could not see it because it mocks the
 * transport, so THE RULE IS MOCKED HERE, not the outcome: the `/events`
 * handler below re-implements `resolveCover` over the scope the upload
 * actually declared, and answers exactly what the route answers.
 *
 * The second half of the finding is why it stayed invisible for a whole batch:
 * the composer had no `isError` and no `onError` anywhere. The button flashed
 * "Gemmer...", the modal stayed open, and the author was never told.
 */

// `privacyLevel` is on the real `Group` document, and the switch's helper text
// below is read straight off it. Held in a mutable box rather than returned
// from the factory, because one case needs the state BEFORE the query resolves
// — `data` empty and `isPending` true — which is a real first paint, not a
// hypothetical: see "before the groups have arrived".
const myGroupsQuery = vi.hoisted(() => ({ current: undefined as unknown }));
// A created event is opened (`router.push`); the address it went to is here.
const routerPush = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: routerPush, replace: routerReplace }) }));
vi.mock("@/lib/hooks/useMyGroups", () => ({ useMyGroups: () => myGroupsQuery.current }));
// The reader is an admin of both, so either can be a co-organizer (OSO-1488).
const ADMIN = { status: "active", role: "admin" };
const LOADED_GROUPS = [
  { id: 10, slug: "alfa", name: "Alfa", privacyLevel: "public_group", requiresApproval: false, allowPublicPosts: true, viewerMembership: ADMIN },
  { id: 20, slug: "beta", name: "Beta", privacyLevel: "private_group", requiresApproval: true, allowPublicPosts: true, viewerMembership: ADMIN },
];

// The real cropper draws on a canvas jsdom does not implement. What matters
// here is only that it hands a Blob back, which is what a real crop does.
vi.mock("@/components/ImageCropper", () => ({
  ImageCropper: ({ onCrop }: { onCrop: (blob: Blob) => void }) => (
    <button type="button" onClick={() => onCrop(new Blob(["x"], { type: "image/jpeg" }))}>
      beskaer
    </button>
  ),
  // Mocked alongside the component because the composer imports both from the
  // same module; this is the real implementation's behaviour, not a stub.
  croppedFile: (blob: Blob, base: string) =>
    new File([blob], `${base}.${blob.type === "image/jpeg" ? "jpg" : "png"}`, {
      type: blob.type,
    }),
}));

// The real editor shows `@Bo Bendtsen` and MEANS `@[292]`, shows bold and MEANS
// `**fed**`; `getRaw()` is where it says so. The stand-in keeps that split, which is what the composer has to
// respect — the textarea's own value is only ever the display text.
vi.mock("@/components/RichTextInput", async () => {
  const { useImperativeHandle } = await import("react");
  return {
    RichTextInput: ({
      value,
      onChange,
      onRawChange,
      placeholder,
      ariaLabel,
      ref,
      kind,
      mentionSourceHtml,
    }: {
      value: string;
      onChange: (v: string) => void;
      onRawChange?: (raw: string) => void;
      placeholder?: string;
      ariaLabel?: string;
      ref?: React.Ref<{ getRaw: () => string }>;
      kind?: string;
      mentionSourceHtml?: string | null;
    }) => {
      const raw = (text: string) => text.replaceAll("@Bo Bendtsen", "@[292]").replaceAll("fed", "**fed**");
      useImperativeHandle(ref, () => ({ getRaw: () => raw(value) }));
      return (
        <textarea
          // The FAQ's answers share a placeholder ("Svar"), so they are found by name.
          aria-label={ariaLabel?.startsWith("Svar på") ? ariaLabel : (placeholder ?? "beskrivelse")}
          data-kind={kind}
          data-mention-source={mentionSourceHtml ?? undefined}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            onRawChange?.(raw(e.target.value));
          }}
        />
      );
    },
  };
});

// The real picker loads Leaflet and the places search; here it is two buttons,
// under the `header` the composer puts in its frame (the place's name).
vi.mock("@/components/PinPicker", () => ({
  PinPicker: ({
    value,
    onChange,
    error,
    header,
  }: {
    value: { lat: number; lng: number } | null;
    onChange: (p: { lat: number; lng: number } | null, a: string | null) => void;
    error?: string;
    header?: React.ReactNode;
  }) => (
    <div data-testid="pin-picker" data-value={value ? `${value.lat},${value.lng}` : ""}>
      {header}
      <button type="button" onClick={() => onChange({ lat: 55.7, lng: 12.5 }, "Thoravej 29")}>
        vaelg adresse
      </button>
      <button type="button" onClick={() => onChange({ lat: 55.8, lng: 12.6 }, null)}>
        traek nalen
      </button>
      <button type="button" onClick={() => onChange(null, null)}>
        fjern nalen
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  ),
}));

import { EventComposer, EventComposerPagePlaceholder } from "../EventComposer";

/** What the upload row would be stored as: `storedScope()`, in ten lines. */
interface StoredUpload {
  id: number;
  scopeType: string;
  scopeId: number | null;
}

let uploads: StoredUpload[] = [];
let nextUploadId = 900;
let created: Record<string, unknown> | null = null;

const server = setupServer(
  http.post("*/api/v1/uploads", async ({ request }) => {
    const form = await request.formData();
    const scope = JSON.parse(String(form.get("scope"))) as
      | { type: "avatar" | "feedback" | "profile_cover" }
      | { type: "group" | "conversation" | "emoji" | "cover"; id: number }
      | { type: "document"; groupId: number };
    const id = nextUploadId++;
    const scopeId =
      "id" in scope ? scope.id : "groupId" in scope ? scope.groupId : null;
    uploads.push({ id, scopeType: scope.type, scopeId });
    return HttpResponse.json({
      data: { id, url: `https://example.test/${id}.png`, kind: "image" },
      meta: { requestId: "r" },
    });
  }),

  http.post("*/api/v1/events", async ({ request }) => {
    const body = (await request.json()) as {
      groupIds: number[];
      coverUploadId?: number;
    };

    // `resolveCover`, verbatim in behaviour: the upload must be owned, and its
    // STORED scope must be `cover` naming one of the event's groups.
    if (body.coverUploadId != null) {
      const row = uploads.find((u) => u.id === body.coverUploadId);
      const admitted =
        !!row &&
        body.groupIds.some(
          (groupId) => row.scopeType === "cover" && row.scopeId === groupId,
        );
      if (!admitted) {
        return HttpResponse.json(
          {
            error: {
              code: "attachmentNotOwned",
              message: "Filen findes ikke eller tilhører en anden bruger.",
              fields: [{ path: "coverUploadId", code: "notOwned" }],
            },
            meta: { requestId: "r" },
          },
          { status: 422 },
        );
      }
    }

    created = body;
    return HttpResponse.json({
      data: { id: 5, ...body },
      meta: { requestId: "r" },
    });
  }),
);

beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" });
  // jsdom has no object-URL implementation; the composer holds the crop as a
  // blob and previews it through one.
  URL.createObjectURL = () => "blob:preview";
  URL.revokeObjectURL = () => {};
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let queryClient: QueryClient;

beforeEach(() => {
  myGroupsQuery.current = {
    data: LOADED_GROUPS,
    isPending: false,
    isLoading: false,
    isLoadingError: false,
  };
  uploads = [];
  created = null;
  // A new event's draft lives in localStorage (OSO-1210); one case's typing
  // must not open the next case's form.
  localStorage.clear();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

/**
 * A cover picked the way a person does it: the cover button opens the pick
 * step (`CoverFlow`), and the file is chosen there.
 */
function pickCover() {
  fireEvent.click(screen.getByRole("button", { name: /^(Tilføj coverbillede|Skift coverbillede)$/ }));
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [new File(["x"], "c.png", { type: "image/png" })] },
  });
}

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/** Dato and Fra (OSO-1488): one `datetime-local` start, typed into its two fields. */
function setStart(value: string) {
  fireEvent.change(document.getElementById("event-start")!, { target: { value: value.slice(0, value.indexOf("T")) } });
  fireEvent.change(document.getElementById("event-start-time")!, { target: { value: value.slice(value.indexOf("T") + 1) } });
}

/** "Avanceret", opened if it is closed. */
function openAdvanced() {
  const toggle = screen.queryByRole("button", { name: "Avanceret" });
  if (toggle?.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
}

/** A new event's Arrangør (OSO-1714): the chosen group's name, from its chip, or "". */
function arrangerName() {
  const remove = within(screen.getByLabelText("Arrangør *").parentElement!).queryByRole("button", { name: /^Fjern / });
  return remove?.getAttribute("aria-label")!.slice("Fjern ".length) ?? "";
}

/** An edit's one group search, all its groups, the first the Arrangør: known by its help. */
const editGroups = () => screen.queryByRole("combobox", { description: /Den første gruppe er arrangør/ });

/** Pick a group in the search `field`, by name. */
function pickIn(field: HTMLElement, name: string) {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: name } });
  const list = document.getElementById(field.getAttribute("aria-controls")!)!;
  fireEvent.click(within(list).getByRole("option", { name: new RegExp(`^${name}`) }));
}

/**
 * The Arrangør (OSO-1488): the group the event belongs to, by name. Searched
 * for on a new event (OSO-1714); on an edit the first of its one search, so
 * the groups there are taken off first.
 */
function chooseArranger(name: string) {
  const edit = editGroups();
  if (edit) {
    const chips = edit.parentElement!.querySelector("ul");
    for (const remove of chips ? within(chips).queryAllByRole("button", { name: /^Fjern / }) : []) fireEvent.click(remove);
    pickIn(edit, name);
    return;
  }
  const field = screen.getByLabelText("Arrangør *");
  if (arrangerName() === name) return;
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: name } });
  const list = document.getElementById(field.getAttribute("aria-controls")!)!;
  fireEvent.click(within(list).getByRole("option", { name: new RegExp(`^${name}`) }));
  fireEvent.blur(field);
}

/** A co-organizing group, picked in Avanceret's group picker; on an edit, in its one search. */
function addCoGroup(name: string) {
  const edit = editGroups();
  if (edit) {
    pickIn(edit, name);
    return;
  }
  openAdvanced();
  const search = screen.getByRole("combobox", { name: "Find en gruppe" });
  fireEvent.focus(search);
  fireEvent.change(search, { target: { value: name } });
  fireEvent.click(within(screen.getByRole("listbox", { name: "Forslag" })).getByRole("option", { name: new RegExp(`^${name}`) }));
}

/** Fill the three required fields, crop a cover, and press save. */
function composeWithCover() {
  fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
    target: { value: "Fest" },
  });
  setStart("2030-01-01T18:00");
  // Beta (id 20) only — so a scope naming Alfa, or naming nothing, is refused.
  chooseArranger("Beta");
  pickCover();
  fireEvent.click(screen.getByRole("button", { name: "beskaer" }));
  fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
}

describe("EventComposer — the description", () => {
  /** Fill the required fields, type a description and press save. */
  async function saveWithDescription(text: string) {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });

    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Fest" },
    });
    setStart("2030-01-01T18:00");
    chooseArranger("Beta");
    fireEvent.change(screen.getByLabelText("Fortæl mere om begivenheden..."), {
      target: { value: text },
    });
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await waitFor(() => expect(created).not.toBeNull());
  }

  it("sends the editor's markdown, so bold keeps its markers", async () => {
    await saveWithDescription("Kom forbi fed");
    expect(created).toMatchObject({ description: "Kom forbi **fed**" });
  });

  it("sends a mention with its id", async () => {
    await saveWithDescription("Kom forbi @Bo Bendtsen");
    expect(created).toMatchObject({ description: "Kom forbi @[292]" });
  });
});

describe("EventComposer — a date the browser accepts but `Date` cannot read", () => {
  // OSO-795: the field held a value `new Date` could not parse, and
  // `toISOString()` threw out of the click handler — a dead button, seven
  // presses on prod. A five-digit year is a valid date (jsdom keeps it, where
  // it would blank out plain garbage) and an Invalid Date.
  it.each([0, 1])("says so instead of throwing (field %i)", async (field) => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });

    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Fest" },
    });
    // A full end is a `datetime-local` only on another day (OSO-996).
    fireEvent.click(screen.getByRole("button", { name: "Slutter en anden dag" }));
    setStart("2030-01-01T18:00");
    if (field === 0) fireEvent.change(document.getElementById("event-start")!, { target: { value: "20300-01-01" } });
    else fireEvent.change(document.getElementById("event-end")!, { target: { value: "20300-01-01T18:00" } });
    chooseArranger("Beta");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Datoen kunne ikke læses. Vælg start og slut igen.",
    );
    expect(created).toBeNull();
  });
});

describe("EventComposer — the cover photo", () => {
  it("uploads the cover under the `cover` scope of a group the event is in", async () => {
    render(<EventComposer open onClose={() => {}} />, { wrapper });

    composeWithCover();

    await waitFor(() => expect(created).not.toBeNull());
    // The scope the row was STORED with — an `avatar` row is what `scopeAdmits`
    // refuses, and it is what this file shipped.
    expect(uploads).toHaveLength(1);
    expect(uploads[0]).toMatchObject({ scopeType: "cover", scopeId: 20 });
    expect(created).toMatchObject({ coverUploadId: uploads[0]!.id, groupIds: [20] });
  });

  it("says so when the save is refused instead of flashing the button", async () => {
    server.use(
      http.post("*/api/v1/events", () =>
        HttpResponse.json(
          {
            error: {
              code: "attachmentNotOwned",
              message: "Filen findes ikke eller tilhører en anden bruger.",
            },
            meta: { requestId: "r" },
          },
          { status: 422 },
        ),
      ),
    );
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });

    composeWithCover();

    expect(
      await screen.findByText("Filen findes ikke eller tilhører en anden bruger."),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("re-scopes the held cover when the group set changes under a retry", async () => {
    // The save fails once for an unrelated reason; the author then swaps the
    // group and saves again. The upload's scope names a group; a scope minted
    // for the OLD group would be `422 attachmentNotOwned` on the new set, so
    // the blob is kept and re-uploaded against a group that is still ticked.
    let refuseOnce = true;
    server.use(
      http.post("*/api/v1/events", async ({ request }) => {
        const body = (await request.json()) as { groupIds: number[]; coverUploadId?: number };
        if (refuseOnce) {
          refuseOnce = false;
          return HttpResponse.json(
            { error: { code: "validationFailed", message: "Titlen er for kort." }, meta: { requestId: "r" } },
            { status: 422 },
          );
        }
        const row = uploads.find((u) => u.id === body.coverUploadId);
        const admitted =
          !!row &&
          body.groupIds.some((g) => row.scopeType === "cover" && row.scopeId === g);
        if (!admitted) {
          return HttpResponse.json(
            { error: { code: "attachmentNotOwned", message: "nej" }, meta: { requestId: "r" } },
            { status: 422 },
          );
        }
        created = body;
        return HttpResponse.json({ data: { id: 5, ...body }, meta: { requestId: "r" } });
      }),
    );

    render(<EventComposer open onClose={() => {}} />, { wrapper });
    composeWithCover();
    expect(await screen.findByText("Titlen er for kort.")).toBeInTheDocument();

    // Alfa in Beta's place — a different hosting group entirely.
    chooseArranger("Alfa");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ groupIds: [10] });
    expect(uploads[uploads.length - 1]).toMatchObject({ scopeType: "cover", scopeId: 10 });
  });
});

/**
 * OSO-404 — "ALL MY WORK IS LOST"
 *
 * A dismissal dropped the form at once. Annullér goes through `requestClose`
 * now: silent on an untouched form, and a `ConfirmDialog` on a touched one. The composer is never unmounted by any of
 * its three callers, so "Kassér" also has to put the form back to what it
 * opened as — otherwise the next opening inherits the discarded draft.
 */
describe("EventComposer — dismissing a form with work in it", () => {
  function cancel() {
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
  }

  it("closes without a word when nothing has been filled in", () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });

    cancel();

    expect(screen.queryByText("Kassér begivenheden?")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("asks before Annullér can drop a half-filled form", () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });

    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Fællesspisning" },
    });
    cancel();

    expect(screen.getByText("Kassér begivenheden?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Backing out keeps the composer open, with the work still in it.
    fireEvent.click(screen.getByText("Fortsæt redigering"));
    expect(screen.getByDisplayValue("Fællesspisning")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("empties the form when the discard is confirmed", () => {
    const onClose = vi.fn();
    const { rerender } = render(<EventComposer open onClose={onClose} />, { wrapper });

    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Fællesspisning" },
    });
    cancel();
    fireEvent.click(screen.getByText("Kassér"));
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<EventComposer open={false} onClose={onClose} />);
    rerender(<EventComposer open onClose={onClose} />);
    expect(screen.getByPlaceholderText("Hvad hedder begivenheden?")).toHaveValue("");
  });

  it("names the changes rather than the event when it is an edit", () => {
    const onClose = vi.fn();
    render(
      <EventComposer
        open
        onClose={onClose}
        editEvent={
          {
            id: 7,
            title: "Generalforsamling",
            description: null,
            faq: [],
            location: null,
            locationUrl: null,
            startsAt: "2030-03-01T17:00:00.000Z",
            endsAt: null,
            capacity: null,
            isPrivate: false,
            coverUrl: null,
            groups: [{ id: 20, slug: "beta", name: "Beta" }],
          } as never
        }
      />,
      { wrapper },
    );

    // Untouched: an edit that changed nothing is not work to protect.
    cancel();
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Generalforsamling 2030" },
    });
    cancel();
    expect(screen.getByText("Kassér dine ændringer?")).toBeInTheDocument();
  });
});

/**
 * THE BASELINE HAS TO MOVE WITH THE FORM, OR THE FORM IS DIRTY FOREVER
 *
 * Two ways the composer used to end up permanently "touched" without anyone
 * touching it — both of them raising "Kassér dine ændringer?" over a form
 * nobody typed in, which trains the author to click through the one warning
 * that is supposed to save their work.
 */
describe("EventComposer — a new event survives the page being killed (OSO-1210)", () => {
  const title = () => screen.getByPlaceholderText("Hvad hedder begivenheden?");

  /**
   * Type a title and a place, then lose the page: a cold start remounts it.
   * The second form's close UNMOUNTS it, as the page's `router.back()` does,
   * so a draft left behind is not tidied away by one more render.
   */
  function typeThenRemount() {
    const first = render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    fireEvent.change(title(), { target: { value: "Fællesspisning" } });
    fireEvent.change(screen.getByLabelText("Stedets navn"), {
      target: { value: "Klubhuset" },
    });
    first.unmount();
    const second = render(<EventComposer open onClose={() => second.unmount()} />, { wrapper });
  }

  it("puts the typed text back on the next opening", () => {
    typeThenRemount();
    expect(title()).toHaveValue("Fællesspisning");
    expect(screen.getByDisplayValue("Klubhuset")).toBeInTheDocument();
  });

  it("drops the draft once the event is created", async () => {
    typeThenRemount();
    setStart("2030-01-01T18:00");
    chooseArranger("Beta");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(created).toMatchObject({ title: "Fællesspisning", location: "Klubhuset" }));
    await waitFor(() => expect(localStorage.getItem("theta:draft:event:new")).toBeNull());
  });

  it("drops the draft when the discard is confirmed", () => {
    typeThenRemount();
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
    fireEvent.click(screen.getByText("Kassér"));
    expect(localStorage.getItem("theta:draft:event:new")).toBeNull();
  });

  it("keeps no draft of an edit", () => {
    const event = {
      id: 7,
      title: "Generalforsamling",
      startsAt: "2030-03-01T17:00:00.000Z",
      groups: [{ id: 20, slug: "beta", name: "Beta" }],
    };
    render(<EventComposer open onClose={vi.fn()} editEvent={event as never} />, { wrapper });
    fireEvent.change(title(), { target: { value: "Ændret" } });
    expect(Object.keys(localStorage).filter((k) => k.startsWith("theta:draft:"))).toEqual([]);
  });
});

describe("EventComposer — what counts as a change", () => {
  function cancel() {
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
  }

  const baseEvent = {
    id: 7,
    title: "Generalforsamling",
    description: null,
    faq: [],
    location: null,
    locationUrl: null,
    startsAt: "2030-03-01T17:00:00.000Z",
    endsAt: null,
    capacity: null,
    isPrivate: true,
    coverUrl: null,
    groups: [{ id: 20, slug: "beta", name: "Beta" }],
  };

  /**
   * THE EDIT PATH NEVER RESET. The create path did, with a comment saying why;
   * `updateMutation.mutate(patch, { onSuccess: onClose })` just closed. So a
   * saved cover left `coverFile` set and `coverUrl` pointing at a `blob:` the
   * event's own re-fetch had just replaced with a real URL — dirty from then
   * on, and previewing the wrong picture besides.
   */
  it("is clean again after an edited cover has been saved", async () => {
    let patched: Record<string, unknown> | null = null;
    server.use(
      http.patch("*/api/v1/events/:id", async ({ request }) => {
        patched = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { id: 7, ...patched }, meta: { requestId: "r" } });
      }),
    );

    const onClose = vi.fn();
    const { rerender } = render(
      <EventComposer open onClose={onClose} editEvent={baseEvent as never} />,
      { wrapper },
    );

    pickCover();
    fireEvent.click(screen.getByRole("button", { name: "beskaer" }));
    expect(document.querySelector("img")).toHaveAttribute("src", "blob:preview");

    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));
    await waitFor(() => expect(patched).not.toBeNull());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));

    // The event re-fetches, and its cover is now the server's own URL.
    const saved = { ...baseEvent, coverUrl: "/api/v1/media/900/full?exp=7200&sig=aaa" };
    rerender(<EventComposer open={false} onClose={onClose} editEvent={saved as never} />);
    rerender(<EventComposer open onClose={onClose} editEvent={saved as never} />);

    // Re-opened and dismissed without touching a thing.
    expect(document.querySelector("img")).toHaveAttribute("src", saved.coverUrl);
    cancel();
    expect(screen.queryByText("Kassér dine ændringer?")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  /**
   * A NON-PUBLIC COVER IS RE-SIGNED ON EVERY WINDOW. `mediaUrlV1` hangs
   * `?exp=&sig=` off a protected cover and rounds `exp` up to the next
   * `MEDIA_SIGNED_WINDOW_SECONDS` (an hour), so an event page left open across
   * an hour boundary re-fetches a byte-different `coverUrl` for the same
   * picture. Measured against a LIVE `initial`, that alone was a change.
   */
  it("does not call an untouched form dirty when the cover URL is re-signed", () => {
    const onClose = vi.fn();
    const withCover = {
      ...baseEvent,
      coverUrl: "/api/v1/media/42/full?exp=3600&sig=aaaaaa",
    };
    const { rerender } = render(
      <EventComposer open onClose={onClose} editEvent={withCover as never} />,
      { wrapper },
    );

    // The detail page polls while the form sits open; the hour rolls over.
    rerender(
      <EventComposer
        open
        onClose={onClose}
        editEvent={
          { ...withCover, coverUrl: "/api/v1/media/42/full?exp=7200&sig=bbbbbb" } as never
        }
      />,
    );

    cancel();
    expect(screen.queryByText("Kassér dine ændringer?")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  /** …and the drift still does not eat what the author was writing. */
  it("keeps what is being typed when the event re-fetches under the form", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <EventComposer open onClose={onClose} editEvent={baseEvent as never} />,
      { wrapper },
    );

    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Generalforsamling 2030" },
    });
    rerender(
      <EventComposer
        open
        onClose={onClose}
        editEvent={{ ...baseEvent, goingCount: 4 } as never}
      />,
    );

    expect(screen.getByDisplayValue("Generalforsamling 2030")).toBeInTheDocument();
    cancel();
    expect(screen.getByText("Kassér dine ændringer?")).toBeInTheDocument();
  });
});

/**
 * "OFFENTLIG BEGIVENHED" IS A REAL CHOICE NOW — OSO-785
 *
 * It used to clear `is_private` and nothing more, which in a PRIVATE group
 * changed nothing a stranger could see: OSO-394 made the caption say so, and
 * OSO-767 then disabled the switch there. OSO-785 gives it something to do —
 * a public event in a private group opens by its link to anybody, as long as
 * a hosting group allows public posts and events — so the switch is live
 * everywhere and what OSO-394/767 kept is the honesty: the caption says what
 * the choice does with the groups chosen.
 */
describe("EventComposer — what the public switch promises", () => {
  const publicSwitch = () => {
    openAdvanced();
    return screen.getByRole("switch", { name: "Offentlig begivenhed" });
  };
  const helperText = () =>
    screen.getByText("Offentlig begivenhed").parentElement!.querySelector("p")!.textContent;

  it("promises visibility to everyone when a hosting group is public", () => {
    render(<EventComposer open onClose={() => {}} />, { wrapper });

    chooseArranger("Alfa"); // public
    expect(publicSwitch()).toHaveAttribute("aria-checked", "true");
    expect(helperText()).toBe("Synlig for alle, også ikke-medlemmer");
  });

  it("starts a private group's event off, and opens it by link when turned on", () => {
    render(<EventComposer open onClose={() => {}} />, { wrapper });

    chooseArranger("Beta"); // private
    expect(publicSwitch()).toBeEnabled();
    expect(publicSwitch()).toHaveAttribute("aria-checked", "false");
    // The caption says what turning it on does, not that it is off (OSO-1083).
    const byLink = "Alle med linket kan se begivenheden. Snakken er for medlemmer og deltagere.";
    expect(helperText()).toBe(byLink);

    fireEvent.click(publicSwitch());
    expect(publicSwitch()).toHaveAttribute("aria-checked", "true");
    expect(helperText()).toBe(byLink);
  });

  it("says so when the group does not allow public events", () => {
    myGroupsQuery.current = {
      data: [{ id: 30, slug: "gamma", name: "Gamma", privacyLevel: "private_group", allowPublicPosts: false }],
      isPending: false,
      isLoading: false,
      isLoadingError: false,
    };
    render(<EventComposer open onClose={() => {}} defaultGroupId={30 as never} />, { wrapper });

    fireEvent.click(publicSwitch());
    expect(helperText()).toBe(
      "Gruppen tillader ikke offentlige begivenheder, så den er kun synlig for medlemmer.",
    );
    // Open sign-up would be refused there, so it is not offered.
    expect(screen.queryByRole("switch", { name: "Åben tilmelding" })).toBeNull();
  });

  it("is off with no group chosen", () => {
    render(<EventComposer open onClose={() => {}} />, { wrapper });
    expect(publicSwitch()).toHaveAttribute("aria-checked", "false");
    expect(helperText()).toBe(
      "Alle med linket kan se begivenheden, hvis gruppen tillader offentlige begivenheder.",
    );
  });

  it("stays conditional where a hosting group's settings are unknowable", () => {
    // Group 99 is not in `myGroups`: an edit can seed `groupIds` from an event
    // hosted in a group the editor is not a member of.
    const hostedElsewhere = {
      id: 7,
      title: "Generalforsamling",
      description: null,
      faq: [],
      location: null,
      locationUrl: null,
      startsAt: "2030-03-01T17:00:00.000Z",
      endsAt: null,
      capacity: null,
      isPrivate: false,
      isPublic: true,
      coverUrl: null,
      groups: [{ id: 99, slug: "gamma", name: "Gamma" }],
    };
    render(<EventComposer open onClose={() => {}} editEvent={hostedElsewhere as never} />, {
      wrapper,
    });

    expect(publicSwitch()).toHaveAttribute("aria-checked", "true");
    expect(helperText()).toBe(
      "Alle med linket kan se begivenheden, hvis gruppen tillader offentlige begivenheder.",
    );
  });
});

/**
 * THE SWITCH FOLLOWS THE SELECTION UNTIL THE AUTHOR ANSWERS IT — OSO-767,
 * kept. What it shows is derived per render, never written back, so the order
 * groups are ticked in decides nothing and putting a selection back puts the
 * switch back.
 */
describe("EventComposer — the public flag follows the selection, not the clicks", () => {
  const publicSwitch = () => {
    openAdvanced();
    return screen.getByRole("switch", { name: "Offentlig begivenhed" });
  };
  const cancel = () => fireEvent.click(screen.getByRole("button", { name: "Annullér" }));

  /** An event as the server hands it back, hosted in exactly `groupIds`. */
  const eventIn = (groupIds: number[], isPrivate: boolean, isPublic = false) => ({
    id: 7,
    title: "Generalforsamling",
    description: null,
    faq: [],
    location: null,
    locationUrl: null,
    startsAt: "2030-03-01T17:00:00.000Z",
    endsAt: null,
    capacity: null,
    isPrivate,
    isPublic,
    coverUrl: null,
    groups: groupIds.map((id) => ({ id, slug: `g${id}`, name: `G${id}` })),
  });

  it("saves a private group's untouched create as members-only", async () => {
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });

    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Bestyrelsesmøde" },
    });
    setStart("2030-01-01T18:00");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ groupIds: [20], isPrivate: true, isPublic: false, openSignup: false });
  });

  it("opens an edit of a public event in a private group with the switch on", () => {
    render(
      <EventComposer open onClose={() => {}} editEvent={eventIn([20], false, true) as never} />,
      { wrapper },
    );
    expect(publicSwitch()).toHaveAttribute("aria-checked", "true");
  });

  it("does not let the order the groups were ticked decide what is shown", () => {
    const { unmount } = render(<EventComposer open onClose={() => {}} />, { wrapper });
    chooseArranger("Alfa");
    addCoGroup("Beta");
    const publicFirst = publicSwitch().getAttribute("aria-checked");
    unmount();
    // A fresh form, not the first one's draft coming back (OSO-1210).
    localStorage.clear();

    render(<EventComposer open onClose={() => {}} />, { wrapper });
    chooseArranger("Beta");
    addCoGroup("Alfa");

    expect(publicSwitch().getAttribute("aria-checked")).toBe(publicFirst);
    expect(publicSwitch()).toHaveAttribute("aria-checked", "true");
  });

  it("gives the flag back when a group selection is put back", () => {
    const onClose = vi.fn();
    render(
      // Beta (private) the Arrangør, Alfa (public) beside it.
      <EventComposer open onClose={onClose} editEvent={eventIn([20, 10], false) as never} />,
      { wrapper },
    );
    expect(publicSwitch()).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("button", { name: "Fjern Alfa" }));
    expect(publicSwitch()).toHaveAttribute("aria-checked", "false");
    addCoGroup("Alfa");
    expect(publicSwitch()).toHaveAttribute("aria-checked", "true");

    // Nothing was changed, so nothing is dirty: a forced `true` here used to
    // survive, raise the discard prompt, and be PATCHed over a public event.
    cancel();
    expect(screen.queryByText("Kassér dine ændringer?")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

/**
 * WHAT AN EDIT PUTS ON THE WIRE — §1.7: only what the author changed. A value
 * derived for DISPLAY is not a change; answering the switch, or moving the
 * event, is.
 */
describe("EventComposer — what an edit puts on the wire", () => {
  const publicSwitch = () => {
    openAdvanced();
    return screen.getByRole("switch", { name: "Offentlig begivenhed" });
  };

  const eventIn = (groupIds: number[], isPrivate: boolean, isPublic = false) => ({
    id: 7,
    title: "Generalforsamling",
    description: null,
    faq: [],
    location: null,
    locationUrl: null,
    startsAt: "2030-03-01T17:00:00.000Z",
    endsAt: null,
    capacity: null,
    isPrivate,
    isPublic,
    coverUrl: null,
    groups: groupIds.map((id) => ({ id, slug: `g${id}`, name: `G${id}` })),
  });

  /** The body of the PATCH the composer sends, whatever it turns out to be. */
  function capturePatch() {
    const seen: { body: Record<string, unknown> | null; bodies: unknown[] } = {
      body: null,
      bodies: [],
    };
    server.use(
      http.patch("*/api/v1/events/:id", async ({ request }) => {
        seen.body = (await request.json()) as Record<string, unknown>;
        seen.bodies.push(seen.body);
        return HttpResponse.json({ data: { id: 7 }, meta: { requestId: "r" } });
      }),
    );
    return seen;
  }
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

  it("sends nothing at all when an edit is saved untouched", async () => {
    const seen = capturePatch();
    // A not-private row whose only host is private: members-only, drawn off.
    render(<EventComposer open onClose={() => {}} editEvent={eventIn([20], false) as never} />, {
      wrapper,
    });
    expect(publicSwitch()).toHaveAttribute("aria-checked", "false");

    save();
    await waitFor(() => expect(seen.body).not.toBeNull());
    expect(seen.body).toEqual({});
  });

  it("sends only the title when only the title changed", async () => {
    const seen = capturePatch();
    render(<EventComposer open onClose={() => {}} editEvent={eventIn([20], false) as never} />, {
      wrapper,
    });

    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Generalforsamling 2031" },
    });
    save();

    await waitFor(() => expect(seen.body).not.toBeNull());
    expect(seen.body).toEqual({ title: "Generalforsamling 2031" });
  });

  it("sends the pair when the author operates the switch", async () => {
    const seen = capturePatch();
    render(<EventComposer open onClose={() => {}} editEvent={eventIn([20], true) as never} />, {
      wrapper,
    });

    fireEvent.click(publicSwitch());
    save();

    await waitFor(() => expect(seen.body).not.toBeNull());
    expect(seen.body).toEqual({ isPublic: true, isPrivate: false });
  });

  it("comes with the reader's groups: until they have arrived, its title and no form", () => {
    myGroupsQuery.current = {
      data: undefined,
      isPending: true,
      isLoading: true,
      isLoadingError: false,
    };
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, {
      wrapper,
    });

    expect(screen.getByRole("heading", { name: "Opret begivenhed" })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Hvad hedder begivenheden?")).toBeNull();
  });

  it("locks the switch when the groups could not be read at all", () => {
    myGroupsQuery.current = {
      data: undefined,
      isPending: false,
      isLoading: false,
      isLoadingError: true,
    };
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, {
      wrapper,
    });

    expect(publicSwitch()).toBeDisabled();
    expect(publicSwitch()).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getAllByText(
        "Dine grupper kunne ikke hentes. Begivenheden bliver ikke offentlig.",
      ),
    ).toHaveLength(2);
  });

  it("sends nothing about publicity from a locked switch, even for a public event", async () => {
    const seen = capturePatch();
    myGroupsQuery.current = {
      data: undefined,
      isPending: false,
      isLoading: false,
      isLoadingError: true,
    };
    render(
      <EventComposer
        open
        onClose={() => {}}
        editEvent={{ ...eventIn([20], false, true), openSignup: true } as never}
      />,
      { wrapper },
    );
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Ny titel" },
    });
    save();

    await waitFor(() => expect(seen.body).not.toBeNull());
    expect(seen.body).toEqual({ title: "Ny titel" });
  });

  it("keeps the real behaviour when a refetch failed but the list is cached", async () => {
    myGroupsQuery.current = {
      data: LOADED_GROUPS,
      isPending: false,
      isLoading: false,
      isError: true,
      isLoadingError: false,
    };
    render(<EventComposer open onClose={() => {}} />, { wrapper });

    chooseArranger("Alfa"); // public
    expect(publicSwitch()).toBeEnabled();
    expect(publicSwitch()).toHaveAttribute("aria-checked", "true");

    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Sommerfest" },
    });
    setStart("2030-01-01T18:00");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await waitFor(() => expect(created).not.toBeNull());
    // Public through its group, not flagged: see the next case.
    expect(created).toMatchObject({ groupIds: [10], isPrivate: false, isPublic: false });
  });

  it("stores isPublic only where it widens: a public group's event is public through the group", async () => {
    const createIn = async (group: string) => {
      created = null;
      const { unmount } = render(<EventComposer open onClose={() => {}} />, { wrapper });
      chooseArranger(group);
      // Alfa (public) shows ON by itself; Beta (private) is switched on.
      if (publicSwitch().getAttribute("aria-checked") === "false") fireEvent.click(publicSwitch());
      expect(publicSwitch()).toHaveAttribute("aria-checked", "true");
      fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
        target: { value: "Sommerfest" },
      });
      setStart("2030-01-01T18:00");
      fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
      await waitFor(() => expect(created).not.toBeNull());
      const body = created;
      unmount();
      return body;
    };

    // Public group, switch left on: nothing stored that outlives the group going private.
    expect(await createIn("Alfa")).toMatchObject({ groupIds: [10], isPublic: false, isPrivate: false });
    // Private group, switch on: the flag is what opens it.
    expect(await createIn("Beta")).toMatchObject({ groupIds: [20], isPublic: true, isPrivate: false });
  });

  it("still lets an offline author press save and be told why", () => {
    myGroupsQuery.current = {
      data: undefined,
      isPending: true,
      isLoading: false,
      isLoadingError: false,
    };
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, {
      wrapper,
    });

    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Bestyrelsesmøde" },
    });
    setStart("2030-01-01T18:00");

    expect(publicSwitch()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Opret begivenhed" })).toBeEnabled();
    expect(
      screen.getAllByText(
        "Dine grupper kunne ikke hentes. Begivenheden bliver ikke offentlig.",
      ),
    ).toHaveLength(2);
  });

  /**
   * MOVING THE EVENT IS A CHANGE THE AUTHOR MADE. A public group's event moved
   * into a private group, switch untouched, follows the selection off — and
   * that is saved, not left as a `false` a later promotion of the group would
   * expose.
   */
  it("sends the pair when the author moves the event into a private group", async () => {
    const seen = capturePatch();
    render(<EventComposer open onClose={() => {}} editEvent={eventIn([10], false) as never} />, {
      wrapper,
    });

    chooseArranger("Beta"); // private, in Alfa's (public) place
    expect(publicSwitch()).toHaveAttribute("aria-checked", "false");

    save();
    await waitFor(() => expect(seen.body).not.toBeNull());
    expect(seen.body).toEqual({ groupIds: [20], isPublic: false, isPrivate: true });
  });

  it("keeps an answered ON across that move, and saves it as public", async () => {
    const seen = capturePatch();
    render(<EventComposer open onClose={() => {}} editEvent={eventIn([10], false) as never} />, {
      wrapper,
    });
    // Off and on again: ON is now the author's answer, not the selection's.
    fireEvent.click(publicSwitch());
    fireEvent.click(publicSwitch());
    chooseArranger("Beta");
    expect(publicSwitch()).toHaveAttribute("aria-checked", "true");

    save();
    await waitFor(() => expect(seen.body).not.toBeNull());
    // Public through a public group no longer: the flag is what keeps it so.
    expect(seen.body).toEqual({ groupIds: [20], isPublic: true, isPrivate: false });
  });

  it("does not stamp the flag on a public group's event that only gains a group", async () => {
    const seen = capturePatch();
    render(<EventComposer open onClose={() => {}} editEvent={eventIn([10], false) as never} />, {
      wrapper,
    });
    addCoGroup("Beta"); // Alfa stays
    save();
    await waitFor(() => expect(seen.body).not.toBeNull());
    expect(seen.body).toEqual({ groupIds: [10, 20] });
  });
});

/**
 * ÅBEN TILMELDING — OSO-785. Offered only where it can work (a public event
 * its groups allow), with an optional group sign-ups also join — a request
 * where that group approves its members.
 */
describe("EventComposer — open sign-up", () => {
  const publicSwitch = () => {
    openAdvanced();
    return screen.getByRole("switch", { name: "Offentlig begivenhed" });
  };
  const signupSwitch = () => {
    openAdvanced();
    return screen.queryByRole("switch", { name: "Åben tilmelding" });
  };

  function fill() {
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Åbent hus" },
    });
    setStart("2030-01-01T18:00");
  }

  it("is offered once the event is public, and saves with its group", async () => {
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });
    fill();
    expect(signupSwitch()).toBeNull();

    fireEvent.click(publicSwitch());
    fireEvent.click(signupSwitch()!);
    expect(
      screen.getByText(
        "Alle, der kan se begivenheden, kan tilmelde sig, også uden at være medlem. Har de ikke en Theta-konto, oprettes der en til dem, når de bekræfter tilmeldingen på mail.",
      ),
    ).toBeDefined();

    // One hosting group: a box, not a picker — and Beta approves its members.
    fireEvent.click(screen.getByRole("checkbox", { name: "Tilmeldte bliver også medlem af Beta" }));
    expect(
      screen.getByText("Gruppen godkender sine medlemmer, så det bliver en anmodning om medlemskab."),
    ).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({
      groupIds: [20],
      isPublic: true,
      isPrivate: false,
      openSignup: true,
      signupGroupId: 20,
    });
  });

  it("goes with the publicity: turned off, the event is saved without it", async () => {
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });
    fill();
    fireEvent.click(publicSwitch());
    fireEvent.click(signupSwitch()!);
    fireEvent.click(publicSwitch());
    expect(signupSwitch()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ isPublic: false, openSignup: false, signupGroupId: null });
  });

  it("states the publicity when a public group's event opens sign-up", async () => {
    // Visible to all through its public group, but never flagged `isPublic` —
    // the server would answer `{openSignup: true}` alone with a 422.
    let patched: Record<string, unknown> | null = null;
    server.use(
      http.patch("*/api/v1/events/:id", async ({ request }) => {
        patched = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { id: 7 }, meta: { requestId: "r" } });
      }),
    );
    const legacy = {
      id: 7,
      title: "Sommerfest",
      description: null,
      faq: [],
      location: null,
      locationUrl: null,
      startsAt: "2030-03-01T17:00:00.000Z",
      endsAt: null,
      capacity: null,
      isPrivate: false,
      isPublic: false,
      coverUrl: null,
      groups: [{ id: 10, slug: "alfa", name: "Alfa" }],
    };
    render(<EventComposer open onClose={() => {}} editEvent={legacy as never} />, { wrapper });
    fireEvent.click(signupSwitch()!);
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));
    await waitFor(() => expect(patched).not.toBeNull());
    expect(patched).toEqual({ isPublic: true, isPrivate: false, openSignup: true });
  });

  it("is not offered in a public group that has public posts and events turned off", () => {
    myGroupsQuery.current = {
      data: [{ id: 40, slug: "delta", name: "Delta", privacyLevel: "public_group", allowPublicPosts: false }],
      isPending: false,
      isLoading: false,
      isLoadingError: false,
    };
    render(<EventComposer open onClose={() => {}} defaultGroupId={40 as never} />, { wrapper });
    expect(publicSwitch()).toHaveAttribute("aria-checked", "true");
    expect(signupSwitch()).toBeNull();
  });

  it("picks among several hosting groups", async () => {
    render(<EventComposer open onClose={() => {}} />, { wrapper });
    chooseArranger("Alfa");
    addCoGroup("Beta");
    fill();
    fireEvent.click(signupSwitch()!);
    fireEvent.change(screen.getByLabelText("Tilmeldte bliver også medlem af"), {
      target: { value: "10" },
    });
    // Alfa is public and admits anybody: no request to speak of.
    expect(screen.queryByText(/anmodning om medlemskab/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ openSignup: true, signupGroupId: 10 });
  });

  // OSO-1082: the sign-up page's link, where the switch is.
  const saved = (openSignup: boolean) => ({
    id: 7,
    title: "Sommerfest",
    description: null,
    faq: [],
    location: null,
    locationUrl: null,
    startsAt: "2030-03-01T17:00:00.000Z",
    endsAt: null,
    capacity: null,
    isPrivate: false,
    isPublic: true,
    openSignup,
    signupGroup: null,
    coverUrl: null,
    groups: [{ id: 10, slug: "alfa", name: "Alfa" }],
  });
  const signupLink = () => screen.queryByRole("link", { name: /^Link til tilmeldingssiden:/ });

  it("shows a saved event's sign-up page link, to copy", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      render(<EventComposer open onClose={() => {}} editEvent={saved(true) as never} />, { wrapper });
      const url = `${window.location.origin}/begivenheder/7/tilmeld`;
      expect(signupLink()?.textContent).toBe(`Link til tilmeldingssiden: ${url}`);
      expect(signupLink()?.getAttribute("href")).toBe(url);

      fireEvent.click(screen.getByRole("button", { name: "Kopier link" }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(url));
      expect(await screen.findByRole("button", { name: "Kopieret" })).toBeDefined();

      // Turned off in the form: no link to a page that is about to close.
      fireEvent.click(signupSwitch()!);
      expect(signupLink()).toBeNull();
    } finally {
      Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    }
  });

  it("promises the link after the save when sign-up is turned on in an edit", () => {
    render(<EventComposer open onClose={() => {}} editEvent={saved(false) as never} />, { wrapper });
    fireEvent.click(signupSwitch()!);
    expect(screen.getByText("Når du har gemt, finder du linket til tilmeldingssiden på begivenhedens side.")).toBeDefined();
    expect(signupLink()).toBeNull();
  });

  it("has no link for a new event", () => {
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });
    fireEvent.click(publicSwitch());
    fireEvent.click(signupSwitch()!);
    expect(signupLink()).toBeNull();
    expect(screen.queryByText(/Linket til tilmeldingssiden/)).toBeNull();
  });
});

describe("EventComposer — one part of an event, edited in place (`section`)", () => {
  const event = {
    id: 7,
    title: "Generalforsamling",
    description: null,
    faq: [],
    location: null,
    locationUrl: null,
    startsAt: "2030-03-01T17:00:00.000Z",
    endsAt: null,
    capacity: null,
    isPrivate: true,
    coverUrl: null,
    groups: [{ id: 20, slug: "beta", name: "Beta" }],
    editors: [],
    can: { manageEditors: false },
  };
  let patched: Record<string, unknown> | null;
  beforeEach(() => {
    patched = null;
    server.use(
      http.patch("*/api/v1/events/:id", async ({ request }) => {
        patched = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { ...event, ...patched }, meta: { requestId: "r" } });
      }),
    );
  });

  it("info: the card's own fields, and a save that names only what changed", async () => {
    const onClose = vi.fn();
    render(<EventComposer open section="info" editEvent={event as never} onClose={onClose} />, { wrapper });

    // Which groups hold it is the organisers' call (OSO-1228): a co-editor has no group search.
    expect(editGroups()).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Årsmøde" } });
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(patched).toEqual({ title: "Årsmøde" });
  });

  const organiser = { ...event, can: { manageEditors: true } };
  function pickGroup(name: string) {
    const search = editGroups()!;
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: name } });
    fireEvent.click(within(screen.getByRole("listbox", { name: "Forslag" })).getByRole("option", { name: new RegExp(`^${name}`) }));
  }

  it("info: an organiser's groups in ONE search, the Arrangør first, and a save of only them", async () => {
    const onClose = vi.fn();
    render(<EventComposer open section="info" editEvent={organiser as never} onClose={onClose} />, { wrapper });

    // No Arrangør select and no second search for the co-organizing groups.
    expect(screen.queryByRole("combobox", { name: "Find en gruppe" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Beta" })).toBeNull();
    // Beta is chosen, so only Alfa is offered.
    const search = editGroups()!;
    fireEvent.focus(search);
    const suggestions = within(screen.getByRole("listbox", { name: "Forslag" }));
    expect(suggestions.getAllByRole("option")).toEqual([suggestions.getByRole("option", { name: /^Alfa/ })]);
    fireEvent.click(screen.getByRole("radio", { name: "Beta" }));
    pickGroup("Alfa");
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(patched).toEqual({ groupIds: [20, 10], hostGroupId: 20 });
  });

  it("info: a save does not put back groups changed under the open form", async () => {
    const onClose = vi.fn();
    const { rerender } = render(<EventComposer open section="info" editEvent={organiser as never} onClose={onClose} />, { wrapper });
    // Somebody else added Alfa meanwhile; the page refetched.
    const moved = { ...organiser, groups: [{ id: 20, slug: "beta", name: "Beta" }, { id: 10, slug: "alfa", name: "Alfa" }] };
    rerender(<EventComposer open section="info" editEvent={moved as never} onClose={onClose} />);
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Årsmøde" } });
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(patched).toEqual({ title: "Årsmøde" });
  });

  it("info: an event's group the organiser cannot pick keeps its chip, and its place", async () => {
    const onClose = vi.fn();
    const elsewhere = { ...organiser, groups: [{ id: 20, slug: "beta", name: "Beta" }, { id: 99, slug: "gamma", name: "Gamma" }] };
    render(<EventComposer open section="info" editEvent={elsewhere as never} onClose={onClose} />, { wrapper });

    expect(within(editGroups()!.parentElement!).getByText("Gamma")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Fjern Gamma" })).toBeNull();
    pickGroup("Alfa");
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(patched).toMatchObject({ groupIds: [20, 99, 10] });
  });

  it("info: past the Arrangør only groups the organiser administers, and a group event keeps one", async () => {
    myGroupsQuery.current = {
      data: [...LOADED_GROUPS, { id: 30, slug: "gamma", name: "Gamma", privacyLevel: "public_group", requiresApproval: false, allowPublicPosts: true, viewerMembership: { status: "active", role: "member" } }],
      isPending: false,
      isLoading: false,
      isLoadingError: false,
    };
    render(<EventComposer open section="info" editEvent={organiser as never} onClose={vi.fn()} />, { wrapper });

    fireEvent.focus(editGroups()!);
    const gamma = within(screen.getByRole("listbox", { name: "Forslag" })).getByRole("option", { name: /^Gamma/ });
    expect(gamma).toHaveAttribute("aria-disabled", "true");
    expect(gamma).toHaveTextContent("Kun grupper, du er admin af.");

    fireEvent.click(screen.getByRole("button", { name: "Fjern Beta" }));
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));
    expect(await screen.findByText("Vælg en gruppe som arrangør.")).toBeDefined();
    expect(patched).toBeNull();
  });

  it("cover: saves the cropped picture at once, scoped to a group the event is in", async () => {
    render(<EventComposer open section="cover" editEvent={event as never} onClose={vi.fn()} />, { wrapper });

    expect(screen.getByRole("button", { name: "Skift coverbillede" })).toBeDefined();
    pickCover();
    fireEvent.click(screen.getByRole("button", { name: "beskaer" }));

    await waitFor(() => expect(patched).not.toBeNull());
    expect(uploads[0]).toMatchObject({ scopeType: "cover", scopeId: 20 });
    expect(patched).toEqual({ coverUploadId: uploads[0]!.id });
  });

  it("cover: a title changed since the page loaded is not put back", async () => {
    const { rerender } = render(<EventComposer open section="cover" editEvent={event as never} onClose={vi.fn()} />, { wrapper });
    // The "info" card saved a new title; the event the page holds now says so.
    rerender(<EventComposer open section="cover" editEvent={{ ...event, title: "Årsmøde" } as never} onClose={vi.fn()} />);

    pickCover();
    fireEvent.click(screen.getByRole("button", { name: "beskaer" }));

    await waitFor(() => expect(patched).not.toBeNull());
    expect(Object.keys(patched!)).toEqual(["coverUploadId"]);
  });
});

/**
 * OSO-995 — "One should be able to add more groups as senders, but not as a
 * necessary step." OSO-1488 made the sender the Arrangør: one group, chosen
 * for the author where it can be, and more groups under Avanceret.
 */
describe("EventComposer — who organizes a new event", () => {
  function fillAndSave() {
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Fest" },
    });
    setStart("2030-01-01T18:00");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
  }

  it("starts on the group page's own group, shown as the author until they say otherwise", async () => {
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });

    expect(arrangerName()).toBe("Beta");
    expect((screen.getByRole("radio", { name: "Mig" }) as HTMLInputElement).checked).toBe(true);
    // Avanceret starts closed on a new event.
    expect(screen.getByRole("button", { name: "Avanceret" })).toHaveAttribute("aria-expanded", "false");

    fillAndSave();
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ groupIds: [20], hostGroupId: null });
  });

  it("stands the group as organizer when an admin says so", async () => {
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });
    fireEvent.click(screen.getByRole("radio", { name: "Beta" }));
    fillAndSave();
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ groupIds: [20], hostGroupId: 20 });
  });

  it("adds co-organizing groups under Avanceret, from the groups the author administers", async () => {
    myGroupsQuery.current = {
      data: [...LOADED_GROUPS, { id: 30, slug: "gamma", name: "Gamma", privacyLevel: "private_group", allowPublicPosts: false, memberCount: 3, viewerMembership: { status: "active", role: "member" } }],
      isPending: false,
      isLoading: false,
      isLoadingError: false,
    };
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });

    openAdvanced();
    const search = screen.getByRole("combobox", { name: "Find en gruppe" });
    fireEvent.focus(search);
    // Not Beta, the Arrangør; not Gamma, where the author is no admin.
    // The picture's initials ("Al") are hidden from a screen reader; the name is the row's.
    const offered = within(screen.getByRole("listbox", { name: "Forslag" })).getAllByRole("option");
    expect(offered).toHaveLength(1);
    expect(within(screen.getByRole("listbox")).getByRole("option", { name: "Alfa" })).toBe(offered[0]);
    expect(screen.getByText("Kun grupper, du er admin af.")).toBeDefined();
    addCoGroup("Alfa");

    fillAndSave();
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ groupIds: [20, 10] });
  });

  it("keeps the co-organizers when the Arrangør changes, and the group as organizer only where the author is admin", () => {
    myGroupsQuery.current = {
      data: [...LOADED_GROUPS, { id: 30, slug: "gamma", name: "Gamma", privacyLevel: "private_group", allowPublicPosts: false, viewerMembership: { status: "active", role: "member" } }],
      isPending: false,
      isLoading: false,
      isLoadingError: false,
    };
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });
    fireEvent.click(screen.getByRole("radio", { name: "Beta" }));
    addCoGroup("Alfa");

    chooseArranger("Gamma");
    expect(screen.queryByRole("radio", { name: "Mig" })).toBeNull();
    expect(screen.getByText("Kun admins kan lade gruppen stå som arrangør.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Fjern Alfa" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Fjern Beta" })).toBeNull();
  });

  it("uses a member's only group without asking", async () => {
    myGroupsQuery.current = {
      data: [LOADED_GROUPS[0]],
      isPending: false,
      isLoading: false,
      isLoadingError: false,
    };
    render(<EventComposer open onClose={() => {}} />, { wrapper });

    expect(arrangerName()).toBe("Alfa");
    // An untouched form is still untouched: the author chose nothing.
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
    expect(screen.queryByText("Kassér begivenheden?")).toBeNull();

    fillAndSave();
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ groupIds: [10] });
  });

  it("keeps the only group as Arrangør when a refetch brings a second one", async () => {
    myGroupsQuery.current = {
      data: [LOADED_GROUPS[0]],
      isPending: false,
      isLoading: false,
      isLoadingError: false,
    };
    const { rerender } = render(<EventComposer open onClose={() => {}} />, { wrapper });
    expect(arrangerName()).toBe("Alfa");

    // A group joined in another tab lands with the next refetch.
    myGroupsQuery.current = {
      data: LOADED_GROUPS,
      isPending: false,
      isLoading: false,
      isLoadingError: false,
    };
    rerender(<EventComposer open onClose={() => {}} />);

    expect(arrangerName()).toBe("Alfa");
    fillAndSave();
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ groupIds: [10] });
  });

  it("draws the page placeholder as the page's title and nothing of the form", () => {
    render(<EventComposerPagePlaceholder />, { wrapper });

    expect(screen.getByRole("heading", { name: "Opret begivenhed" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("asks a member of several groups for one, in a search (OSO-1714)", async () => {
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });

    // Required, and marked so like Navn and Dato.
    const field = screen.getByLabelText("Arrangør *");
    routerReplace.mockClear();
    fillAndSave();
    // No group yet, and `POST /events` needs one: said under the field, not
    // by a greyed-out button, and nothing is sent.
    expect(screen.getByText("Vælg en gruppe som arrangør.")).toBeDefined();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    expect(created).toBeNull();

    chooseArranger("Beta");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ groupIds: [20] });
    // And then to the new event, not back where the composer was opened:
    // closing too would be the page's `router.back()`, which wins.
    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/begivenheder/5"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("names an empty name instead of greying out the button", () => {
    render(<EventComposer open onClose={() => {}} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    expect(screen.getByText("Skriv et navn.")).toBeDefined();
    expect(screen.getByText("Vælg hvornår begivenheden starter.")).toBeDefined();
    expect(document.activeElement?.id).toBe("event-title");
    expect(created).toBeNull();
  });
});

/**
 * OSO-996 — "Inputting the same date twice is tiresome", and a start typed as
 * 2016 that landed the event under "Tidligere" with nothing said. The end is
 * a time on the start's day unless the author says it ends on another day.
 */
describe("EventComposer — the end and the start", () => {
  const startInput = () => document.querySelector<HTMLInputElement>("#event-start")!;
  /** A start typed into Dato and Fra, with focus and blur around it. */
  function typeStart(...values: string[]) {
    fireEvent.focus(startInput());
    for (const value of values) setStart(value);
    fireEvent.blur(startInput());
  }
  const endInput = () => document.querySelector<HTMLInputElement>("#event-end")!;
  const PAST = "Starttidspunktet ligger i fortiden.";
  const BEFORE = "Slut ligger før start.";
  const HINT = "Over midnat? Vælg «Slutter en anden dag».";
  const createButton = () => screen.getByRole("button", { name: "Opret begivenhed" });
  /** Focus, the values the field passes through, blur — as a person types. */
  function type(input: HTMLInputElement, ...values: string[]) {
    fireEvent.focus(input);
    for (const value of values) fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  }
  const iso = (local: string) => new Date(local).toISOString();
  const eventAt = (startsAt: string, endsAt: string | null) => ({
    id: 7,
    title: "Generalforsamling",
    description: null,
    faq: [],
    location: null,
    locationUrl: null,
    startsAt: iso(startsAt),
    endsAt: endsAt && iso(endsAt),
    capacity: null,
    isPrivate: true,
    coverUrl: null,
    groups: [{ id: 20, slug: "beta", name: "Beta" }],
    can: { manageEditors: false },
  });
  function renderNew() {
    render(<EventComposer open onClose={() => {}} defaultGroupId={10 as never} />, { wrapper });
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), {
      target: { value: "Fest" },
    });
  }

  it("takes the end as a time on the start's day, and moves it with the start's date", async () => {
    renderNew();
    expect(endInput().type).toBe("time");

    typeStart("2030-01-10T18:00");
    type(endInput(), "21:30");
    typeStart("2030-01-17T18:00");

    fireEvent.click(createButton());
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ endsAt: iso("2030-01-17T21:30") });
  });

  it("leaves no end as no end", async () => {
    renderNew();
    typeStart("2030-01-10T18:00");

    fireEvent.click(createButton());
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ endsAt: null });
  });

  it("switches to a full end for an event on another day, and back", async () => {
    renderNew();
    typeStart("2030-01-10T22:00");
    type(endInput(), "23:30");

    fireEvent.click(screen.getByRole("button", { name: "Slutter en anden dag" }));
    expect(endInput().type).toBe("datetime-local");
    expect(endInput().value).toBe("2030-01-10T23:30");
    type(endInput(), "2030-01-11T02:00");

    fireEvent.click(screen.getByRole("button", { name: "Samme dag" }));
    expect(endInput().type).toBe("time");
    expect(endInput().value).toBe("02:00");

    // The round trip gives the other-day end back.
    fireEvent.click(screen.getByRole("button", { name: "Slutter en anden dag" }));
    expect(endInput().value).toBe("2030-01-11T02:00");
    fireEvent.click(createButton());
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ endsAt: iso("2030-01-11T02:00") });
  });

  it("keeps the time across a switch made before there is a start", () => {
    renderNew();
    type(endInput(), "21:30");
    fireEvent.click(screen.getByRole("button", { name: "Slutter en anden dag" }));
    fireEvent.click(screen.getByRole("button", { name: "Samme dag" }));
    expect(endInput().value).toBe("21:30");
  });

  it("opens an edit on the mode its stored end is in", () => {
    const { unmount } = render(
      <EventComposer
        open
        onClose={() => {}}
        editEvent={eventAt("2030-01-10T22:00", "2030-01-11T02:00") as never}
      />,
      { wrapper },
    );
    expect(endInput().type).toBe("datetime-local");
    expect(endInput().value).toBe("2030-01-11T02:00");
    expect(screen.getByRole("button", { name: "Samme dag" })).toBeInTheDocument();
    unmount();

    render(
      <EventComposer
        open
        onClose={() => {}}
        editEvent={eventAt("2030-01-10T18:00", "2030-01-10T21:30") as never}
      />,
      { wrapper },
    );
    expect(endInput().type).toBe("time");
    expect(endInput().value).toBe("21:30");
    // Switching the mode alone saves the same end, so it is not an edit.
    fireEvent.click(screen.getByRole("button", { name: "Slutter en anden dag" }));
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
    expect(screen.queryByText("Kassér dine ændringer?")).toBeNull();
  });

  it("stops a save on an end before the start, says so and points at Slut", async () => {
    renderNew();
    typeStart("2030-01-10T18:00");

    fireEvent.focus(endInput());
    fireEvent.change(endInput(), { target: { value: "17:00" } });
    expect(screen.queryByText(BEFORE, { exact: false })).toBeNull(); // still being typed
    expect(createButton()).toBeEnabled();

    // Saved straight from the field: refused, and said even though it is focused.
    fireEvent.click(createButton());
    await new Promise((r) => setTimeout(r, 50));
    expect(created).toBeNull();
    expect(screen.getByText(`${BEFORE} ${HINT}`)).toBeInTheDocument();
    expect(document.activeElement).toBe(endInput());

    // On another day the same rule holds, without the hint.
    fireEvent.click(screen.getByRole("button", { name: "Slutter en anden dag" }));
    fireEvent.blur(endInput());
    expect(screen.getByText(BEFORE)).toBeInTheDocument();

    // An end AT the start is a zero-length event, and allowed.
    type(endInput(), "2030-01-10T18:00");
    expect(screen.queryByText(BEFORE, { exact: false })).toBeNull();
    fireEvent.click(createButton());
    await waitFor(() => expect(created).not.toBeNull());
  });

  it("does not hold the cards that do not show the dates", async () => {
    // An old event may end before it starts; its description must stay editable.
    let patched: Record<string, unknown> | null = null;
    server.use(
      http.patch("*/api/v1/events/:id", async ({ request }) => {
        patched = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { ...backwards, ...patched }, meta: { requestId: "r" } });
      }),
    );
    const backwards = eventAt("2030-01-10T18:00", "2030-01-10T17:00");
    const { unmount } = render(
      <EventComposer open section="details" editEvent={backwards as never} onClose={() => {}} />,
      { wrapper },
    );
    fireEvent.change(screen.getByLabelText("Fortæl mere om begivenheden..."), {
      target: { value: "Mere" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));
    await waitFor(() => expect(patched).toEqual({ description: "Mere" }));
    unmount();

    patched = null;
    render(<EventComposer open section="info" editEvent={backwards as never} onClose={() => {}} />, {
      wrapper,
    });
    expect(screen.getByText(`${BEFORE} ${HINT}`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(patched).toBeNull();
  });

  it("warns once a new event's past start is finished", () => {
    renderNew();

    typeStart("2030-01-10T18:00");
    expect(screen.queryByText(PAST)).toBeNull();

    fireEvent.focus(startInput());
    setStart("2016-12-11T18:00");
    expect(screen.queryByText(PAST)).toBeNull(); // still being typed
    fireEvent.blur(startInput());
    expect(screen.getByText(PAST)).toBeInTheDocument();
  });

  it("stops a save once per past start, typed straight into Opret", async () => {
    renderNew();
    const start = startInput();
    fireEvent.focus(start);
    setStart("2016-12-11T18:00");

    fireEvent.click(createButton());
    await new Promise((r) => setTimeout(r, 50));
    expect(created).toBeNull();
    expect(screen.getByText(PAST)).toBeInTheDocument();
    expect(document.activeElement).toBe(start);

    // A fresh typo is a different value, and stops again.
    setStart("2015-12-11T18:00");
    fireEvent.click(createButton());
    await new Promise((r) => setTimeout(r, 50));
    expect(created).toBeNull();

    // The same value again is the author's answer.
    fireEvent.click(createButton());
    await waitFor(() => expect(created).not.toBeNull());
  });

  it("treats a draft's start like a typed one", () => {
    // The bot's propose_event link: a start, no end.
    render(
      <EventComposer open onClose={() => {}} draft={{ title: "Fest", startsAt: "2016-12-11T18:00" }} />,
      { wrapper },
    );

    expect(screen.getByText(PAST)).toBeInTheDocument();
    expect(endInput().type).toBe("time");
    expect(endInput().value).toBe("");
  });

  it("says nothing about an event being edited after it started", () => {
    render(
      <EventComposer open onClose={() => {}} editEvent={eventAt("2016-12-11T18:00", null) as never} />,
      { wrapper },
    );

    typeStart("2016-12-12T18:00");
    expect(screen.queryByText(PAST)).toBeNull();
  });
});

/**
 * OSO-1227 — an event's FAQ, edited with the description: entries are added,
 * moved and removed in the form and saved with it, the answer as the editor's
 * markdown.
 */
describe("EventComposer — the FAQ", () => {
  const editing = {
    id: 7,
    title: "Generalforsamling",
    description: null,
    faq: [
      { question: "Hvem?", answer: "Alle", answerHtml: "<p>Alle</p>", answerBlocks: [] },
      { question: "Hvor?", answer: "Huset", answerHtml: "<p>Huset</p>", answerBlocks: [] },
    ],
    location: null,
    locationUrl: null,
    startsAt: "2030-01-10T17:00:00.000Z",
    endsAt: null,
    capacity: null,
    isPrivate: true,
    coverUrl: null,
    groups: [{ id: 20, slug: "beta", name: "Beta" }],
  };
  let patched: Record<string, unknown> | null = null;
  beforeEach(() => {
    patched = null;
    server.use(
      http.patch("*/api/v1/events/:id", async ({ request }) => {
        patched = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { ...editing, ...patched }, meta: { requestId: "r" } });
      }),
    );
  });

  it("creates an event with its questions, the answer as markdown, and drops a blank entry", async () => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Fest" } });
    setStart("2030-01-01T18:00");
    chooseArranger("Beta");

    // Folded to a link under the description until it is used (OSO-1488).
    fireEvent.click(screen.getByRole("button", { name: "+ Spørgsmål og svar (FAQ)" }));
    // Named so nobody takes it for a question form (OSO-1488).
    expect(screen.getByRole("group", { name: "Spørgsmål og svar (FAQ)" })).toBeDefined();
    fireEvent.change(screen.getByRole("textbox", { name: "Spørgsmål 1" }), { target: { value: " Mad? " } });
    fireEvent.change(screen.getByRole("textbox", { name: "Svar på spørgsmål 1" }), { target: { value: "Ja, fed" } });
    fireEvent.click(screen.getByRole("button", { name: "+ Tilføj spørgsmål" }));
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await waitFor(() => expect(created).not.toBeNull());
    expect(created!.faq).toEqual([{ question: "Mad?", answer: "Ja, **fed**" }]);
  });

  it("is a link in the whole form until used: it adds the first question and focuses it", () => {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    expect(screen.queryByRole("group", { name: "Spørgsmål og svar (FAQ)" })).toBeNull();
    expect(screen.queryByRole("button", { name: "+ Tilføj spørgsmål" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "+ Spørgsmål og svar (FAQ)" }));
    expect(screen.getByRole("textbox", { name: "Spørgsmål 1" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "+ Spørgsmål og svar (FAQ)" })).toBeNull();
    expect(screen.getByRole("button", { name: "+ Tilføj spørgsmål" })).toBeDefined();
  });

  it("opens as the editor on an edit that has questions", () => {
    render(<EventComposer open editEvent={editing as never} onClose={vi.fn()} />, { wrapper });
    expect(screen.getByRole("group", { name: "Spørgsmål og svar (FAQ)" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "+ Spørgsmål og svar (FAQ)" })).toBeNull();
  });

  it("moves and removes entries in the Detaljer card, and saves the list whole", async () => {
    render(<EventComposer open section="details" editEvent={editing as never} onClose={() => {}} />, { wrapper });
    // The first can only go down, the last only up.
    expect(screen.getByRole("button", { name: "Flyt spørgsmål 1 op" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Flyt spørgsmål 2 ned" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Flyt spørgsmål 2 op" }));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Spørgsmål 1" }).value).toBe("Hvor?");
    fireEvent.click(screen.getByRole("button", { name: "Fjern spørgsmål 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));

    await waitFor(() => expect(patched).toEqual({ faq: [{ question: "Hvor?", answer: "Huset" }] }));
  });

  // M1 + M2 of the review: an answer is written like the description, and
  // opens with its mentions as chips, named from its own rendering.
  it("edits an answer in the description's mode, with its mentions named", () => {
    render(<EventComposer open section="details" editEvent={editing as never} onClose={() => {}} />, { wrapper });
    const answer = screen.getByRole("textbox", { name: "Svar på spørgsmål 1" });
    expect(answer).toHaveAttribute("data-kind", "description");
    expect(answer).toHaveAttribute("data-mention-source", "<p>Alle</p>");
  });

  it("is no edit while untouched: Annullér asks nothing", () => {
    render(<EventComposer open section="details" editEvent={editing as never} onClose={() => {}} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
    expect(screen.queryByText("Kassér dine ændringer?")).toBeNull();
  });

  it("greys out the add button at the server's cap", () => {
    const full = { ...editing, faq: Array.from({ length: 20 }, (_, i) => ({ ...editing.faq[0]!, question: `Q${i}` })) };
    render(<EventComposer open section="details" editEvent={full as never} onClose={() => {}} />, { wrapper });
    expect(screen.getByRole("button", { name: "+ Tilføj spørgsmål" })).toBeDisabled();
  });
});


describe("EventComposer — the pin (OSO-1345)", () => {
  const GROUP_POINT = { lat: 56.1527, lng: 10.2039 };
  const baseEvent = {
    id: 7,
    title: "Generalforsamling",
    description: null,
    faq: [],
    location: null,
    locationUrl: null,
    startsAt: "2030-03-01T17:00:00.000Z",
    endsAt: null,
    capacity: null,
    isPrivate: true,
    coverUrl: null,
    groups: [{ id: 20, slug: "beta", name: "Beta" }],
    point: null,
    address: null,
  };

  function pinnedGroups() {
    myGroupsQuery.current = {
      data: [{ ...LOADED_GROUPS[0]!, point: GROUP_POINT }],
      isPending: false,
      isLoading: false,
      isLoadingError: false,
    };
  }
  function fillNew() {
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Fest" } });
    setStart("2030-01-01T18:00");
  }
  function patchServer() {
    const box: { body: Record<string, unknown> | null } = { body: null };
    server.use(
      http.patch("*/api/v1/events/:id", async ({ request }) => {
        box.body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { id: 7, ...box.body }, meta: { requestId: "r" } });
      }),
    );
    return box;
  }

  it("starts a new event in a pinned group with the group's point and no address", async () => {
    pinnedGroups();
    render(<EventComposer open onClose={() => {}} />, { wrapper });
    expect(screen.getByTestId("pin-picker").dataset.value).toBe("56.1527,10.2039");
    fillNew();
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ point: GROUP_POINT });
    expect(created!.address ?? null).toBeNull();
  });

  it("is not dirty because of the prefill", () => {
    pinnedGroups();
    const onClose = vi.fn();
    render(<EventComposer open onClose={onClose} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Annullér" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sends the picked point and address, and the address survives a drag", async () => {
    render(<EventComposer open onClose={() => {}} defaultGroupId={10 as never} />, { wrapper });
    expect(screen.getByTestId("pin-picker").dataset.value).toBe("");
    fillNew();
    fireEvent.click(screen.getByRole("button", { name: "vaelg adresse" }));
    fireEvent.click(screen.getByRole("button", { name: "traek nalen" }));
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ point: { lat: 55.8, lng: 12.6 }, address: "Thoravej 29" });
  });

  it("never prefills an edit from the group", () => {
    pinnedGroups();
    render(<EventComposer open onClose={() => {}} editEvent={{ ...baseEvent, groups: [{ id: 10, slug: "alfa", name: "Alfa" }] } as never} />, { wrapper });
    expect(screen.getByTestId("pin-picker").dataset.value).toBe("");
  });

  it("an unrelated edit does not re-send the point or address", async () => {
    const box = patchServer();
    const ev = { ...baseEvent, point: { lat: 55.7, lng: 12.5 }, address: "Thoravej 29" };
    render(<EventComposer open onClose={() => {}} editEvent={ev as never} />, { wrapper });
    expect(screen.getByTestId("pin-picker").dataset.value).toBe("55.7,12.5");
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Nyt navn" } });
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));
    await waitFor(() => expect(box.body).not.toBeNull());
    expect(box.body).toEqual({ title: "Nyt navn" });
  });

  it("dragging the pin of a saved event keeps its address and sends the new point only", async () => {
    const box = patchServer();
    const ev = { ...baseEvent, point: { lat: 55.7, lng: 12.5 }, address: "Thoravej 29" };
    render(<EventComposer open onClose={() => {}} editEvent={ev as never} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "traek nalen" }));
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));
    await waitFor(() => expect(box.body).not.toBeNull());
    expect(box.body).toEqual({ point: { lat: 55.8, lng: 12.6 } });
  });

  it("removing the pin clears the point and the address", async () => {
    const box = patchServer();
    const ev = { ...baseEvent, point: { lat: 55.7, lng: 12.5 }, address: "Thoravej 29" };
    render(<EventComposer open onClose={() => {}} editEvent={ev as never} />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "fjern nalen" }));
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));
    await waitFor(() => expect(box.body).not.toBeNull());
    expect(box.body).toEqual({ point: null, address: null });
  });

  const refuse = () =>
    server.use(
      http.post("*/api/v1/events", () =>
        HttpResponse.json(
          {
            error: {
              code: "pinOutsideDenmark",
              message: "Nålen skal sidde i Danmark.",
              fields: [{ path: "point", code: "outsideDenmark", message: "Nålen skal sidde i Danmark." }],
            },
            meta: { requestId: "r" },
          },
          { status: 422 },
        ),
      ),
    );

  it("shows a pin refusal once, under the picker, and moving the pin clears it", async () => {
    refuse();
    render(<EventComposer open onClose={() => {}} defaultGroupId={10 as never} />, { wrapper });
    fillNew();
    fireEvent.click(screen.getByRole("button", { name: "vaelg adresse" }));
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThan(0));
    expect(screen.getAllByText("Nålen skal sidde i Danmark.")).toHaveLength(1);
    expect(screen.getByTestId("pin-picker").textContent).toContain("Nålen skal sidde i Danmark.");
    fireEvent.click(screen.getByRole("button", { name: "traek nalen" }));
    expect(screen.queryByText("Nålen skal sidde i Danmark.")).toBeNull();
  });

  it("forgets a pin refusal when the composer is reopened", async () => {
    refuse();
    const { rerender } = render(<EventComposer open onClose={() => {}} defaultGroupId={10 as never} />, { wrapper });
    fillNew();
    fireEvent.click(screen.getByRole("button", { name: "vaelg adresse" }));
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await screen.findByText("Nålen skal sidde i Danmark.");
    rerender(<EventComposer open={false} onClose={() => {}} defaultGroupId={10 as never} />);
    rerender(<EventComposer open onClose={() => {}} defaultGroupId={10 as never} />);
    expect(screen.queryByText("Nålen skal sidde i Danmark.")).toBeNull();
  });

  describe("following the group choice", () => {
    const B_POINT = { lat: 55.0, lng: 11.0 };
    function twoPinned() {
      myGroupsQuery.current = {
        data: [
          { ...LOADED_GROUPS[0]!, point: GROUP_POINT },
          { ...LOADED_GROUPS[1]!, point: B_POINT },
        ],
        isPending: false,
        isLoading: false,
        isLoadingError: false,
      };
    }
    const value = () => screen.getByTestId("pin-picker").dataset.value;

    it("moves an untouched pin to the single selected group, and drops it for several", () => {
      twoPinned();
      render(<EventComposer open onClose={() => {}} defaultGroupId={10 as never} />, { wrapper });
      expect(value()).toBe("56.1527,10.2039");
      chooseArranger("Beta");
      expect(value()).toBe("55,11");
      addCoGroup("Alfa");
      expect(value()).toBe("");
      fireEvent.click(screen.getByRole("button", { name: "Fjern Alfa" }));
      expect(value()).toBe("55,11");
      expect(screen.queryByText("Kassér dine ændringer?")).toBeNull();
    });

    it("keeps a pin the author chose", () => {
      twoPinned();
      render(<EventComposer open onClose={() => {}} defaultGroupId={10 as never} />, { wrapper });
      fireEvent.click(screen.getByRole("button", { name: "traek nalen" }));
      chooseArranger("Beta");
      expect(value()).toBe("55.8,12.6");
    });
  });

  it("leaves a restored draft's empty pin empty", () => {
    pinnedGroups();
    const first = render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Fest" } });
    fireEvent.click(screen.getByRole("button", { name: "fjern nalen" }));
    first.unmount();
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    expect(screen.getByPlaceholderText("Hvad hedder begivenheden?")).toHaveValue("Fest");
    expect(screen.getByTestId("pin-picker").dataset.value).toBe("");
  });

});

/** OSO-1488: the whole form as Om, Tid, Sted and Avanceret. */
describe("EventComposer — the form's parts", () => {
  const LINK = "+ Tilføj link (fx billetside eller videomøde)";

  it("keeps the place's link behind a button, and opens it on the field", () => {
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });
    expect(screen.queryByLabelText("Link til sted (valgfrit)")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: LINK }));
    expect(document.activeElement).toBe(screen.getByLabelText("Link til sted (valgfrit)"));
  });

  it("shows an edit's link without asking", () => {
    const event = {
      id: 7,
      title: "Fest",
      startsAt: "2030-03-01T17:00:00.000Z",
      locationUrl: "https://billet.dk/fest",
      can: { manageEditors: false },
      groups: [{ id: 20, slug: "beta", name: "Beta" }],
    };
    render(<EventComposer open section="info" onClose={() => {}} editEvent={event as never} />, { wrapper });
    expect(screen.getByLabelText("Link til sted (valgfrit)")).toHaveValue("https://billet.dk/fest");
    expect(screen.queryByRole("button", { name: LINK })).toBeNull();
  });

  it("asks for a cover in one row, and shows the picture once there is one", () => {
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });
    const add = screen.getByRole("button", { name: "Tilføj coverbillede" });
    expect(add).toHaveAccessibleDescription("Vises øverst på begivenheden og i feedet.");
    pickCover();
    fireEvent.click(screen.getByRole("button", { name: "beskaer" }));
    expect(screen.queryByRole("button", { name: "Tilføj coverbillede" })).toBeNull();
    expect(screen.getByRole("button", { name: "Skift coverbillede" }).querySelector("img")).toHaveAttribute("src", "blob:preview");
  });

  it("holds a date without a time until both are there, and points at Fra", () => {
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Fest" } });
    fireEvent.change(screen.getByLabelText("Dato *"), { target: { value: "2030-01-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    expect(screen.getByText("Vælg hvornår begivenheden starter.")).toBeDefined();
    expect(screen.getByLabelText("Dato *")).toHaveValue("2030-01-01");
    expect(document.activeElement).toBe(screen.getByLabelText("Fra *"));
    expect(created).toBeNull();
  });

  it("opens Avanceret when a save is refused on a field inside it", async () => {
    server.use(
      http.post("*/api/v1/events", () =>
        HttpResponse.json(
          {
            error: {
              code: "validationFailed",
              message: "Antallet er for stort.",
              fields: [{ path: "capacity", code: "tooBig", message: "Antallet er for stort." }],
            },
            meta: { requestId: "r" },
          },
          { status: 422 },
        ),
      ),
    );
    render(<EventComposer open onClose={() => {}} defaultGroupId={20 as never} />, { wrapper });
    openAdvanced();
    fireEvent.change(screen.getByLabelText("Maks. antal deltagere (valgfrit)"), { target: { value: "99999" } });
    fireEvent.click(screen.getByRole("button", { name: "Avanceret" }));
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Fest" } });
    setStart("2030-01-01T18:00");
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));

    await screen.findByText("Antallet er for stort.");
    expect(screen.getByRole("button", { name: "Avanceret" })).toHaveAttribute("aria-expanded", "true");
  });
});

describe("EventComposer — a series (OSO-1283)", () => {
  function fillNew() {
    render(<EventComposer open onClose={vi.fn()} />, { wrapper });
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Tumling" } });
    setStart("2030-01-01T17:00");
    chooseArranger("Beta");
    fireEvent.change(screen.getByLabelText("Gentag"), { target: { value: "weekly" } });
  }

  it("sends the repeat and its end date with a new event", async () => {
    fillNew();
    fireEvent.change(screen.getByLabelText("Indtil"), { target: { value: "2030-03-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({ repeat: { every: "weekly", until: "2030-03-01" } });
  });

  it("asks for an end date at most a year ahead before sending anything", async () => {
    fillNew();
    fireEvent.change(screen.getByLabelText("Indtil"), { target: { value: "2031-06-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    expect(await screen.findByText("Vælg en slutdato efter første dato og højst et år frem.")).toBeInTheDocument();
    expect(created).toBeNull();
  });

  it("asks for an end date that leaves two dates, and says when the series stops at 52 (review round 1)", async () => {
    fillNew();
    fireEvent.change(screen.getByLabelText("Indtil"), { target: { value: "2030-01-07" } });
    fireEvent.click(screen.getByRole("button", { name: "Opret begivenhed" }));
    expect(await screen.findByText("Vælg en slutdato, så serien får mindst to datoer.")).toBeInTheDocument();
    expect(created).toBeNull();
    // 1 Jan 2030 to 1 Jan 2031 is 53 Tuesdays.
    fireEvent.change(screen.getByLabelText("Indtil"), { target: { value: "2031-01-01" } });
    expect(screen.getByText("Serien stopper ved 52 datoer.")).toBeInTheDocument();
  });

  it("asks Kun denne / Alle kommende before saving an edit of a date in a series", async () => {
    let url = "";
    server.use(
      http.patch("*/api/v1/events/:id", async ({ request }) => {
        url = request.url;
        const body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ data: { id: 7, ...body }, meta: { requestId: "r" } });
      }),
    );
    const event = {
      id: 7,
      title: "Tumling",
      description: null,
      faq: [],
      location: null,
      locationUrl: null,
      startsAt: "2030-03-01T17:00:00.000Z",
      endsAt: null,
      capacity: null,
      isPrivate: true,
      coverUrl: null,
      groups: [{ id: 20, slug: "beta", name: "Beta" }],
      series: { id: 7, repeat: "weekly", lastStartsAt: "2030-04-01T17:00:00.000Z", laterCount: 4 },
    };
    render(<EventComposer open onClose={vi.fn()} editEvent={event as never} />, { wrapper });
    fireEvent.change(screen.getByPlaceholderText("Hvad hedder begivenheden?"), { target: { value: "Tumling kl. 18" } });
    fireEvent.click(screen.getByRole("button", { name: "Gem ændringer" }));
    expect(url).toBe("");
    fireEvent.click(await screen.findByRole("button", { name: "Alle kommende" }));
    await waitFor(() => expect(url).toContain("scope=following"));
  });
});
