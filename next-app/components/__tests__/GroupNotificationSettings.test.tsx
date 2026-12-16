import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  accountDefaults,
  deriveSummary,
  draftFrom,
  GroupNotificationSettings,
  INHERIT_EVERYTHING,
  resolveDraft,
  withSwitch,
  type AccountDefaults,
  type GroupOverrideDraft,
} from "../GroupNotificationSettings";
import type {
  GroupNotificationOverride,
  NotificationPreferences,
} from "@/lib/api/notification-preferences";

/**
 * Four switches and the daily e-mail. "Lydløs" and "Kun når det angår mig" are
 * readings of the switches, and a row muted before the switches existed is
 * drawn — and rewritten — as what it delivers.
 */

/**
 * The shipped inherited positions: posts off, events off (a new event is
 * opt-in on both instant channels — OSO-391), digest off (opt-in, drizzle/0191).
 */
const DEFAULTS: AccountDefaults = {
  posts: false,
  comments: false,
  events: false,
  digest: false,
};

function prefs(over: Partial<NotificationPreferences> = {}): NotificationPreferences {
  return {
    pushActivity: true,
    pushReactions: true,
    pushMentions: true,
    pushGroups: true,
    pushEvents: true,
    pushModeration: true,
    pushMessages: true,
    pushPosts: false,
    emailActivity: true,
    emailReactions: false,
    emailMentions: true,
    emailGroups: true,
    emailEvents: true,
    emailModeration: true,
    emailMessages: true,
    emailPosts: false,
    inAppPosts: false,
    dailyDigest: true,
    digestHour: 8,
    quietHoursStart: null,
    quietHoursEnd: null,
    timezone: "Europe/Copenhagen",
    groupOverrides: [],
    can: { update: true },
    ...over,
  } as NotificationPreferences;
}

describe("the account-wide defaults a tri-state inherits", () => {
  it("reads a category as ON when ANY channel is on", () => {
    // A tri-state says whether you hear about the thing at all, so the union
    // is the honest reading — and it is the same one the server resolves with.
    expect(accountDefaults(prefs({ emailPosts: true })).posts).toBe(true);
    expect(accountDefaults(prefs({ pushPosts: true })).posts).toBe(true);
    // OSO-1298: the bell alone is hearing about it too.
    expect(accountDefaults(prefs({ inAppPosts: true })).posts).toBe(true);
    expect(accountDefaults(prefs()).posts).toBe(false);
  });

  it("falls back to the shipped positions before the document loads", () => {
    expect(accountDefaults(undefined)).toEqual(DEFAULTS);
  });

  it("does not read the account-wide events switch for nye begivenheder", () => {
    // `eventCreated` is opt-in on both instant channels whatever that switch
    // says (OSO-391), so inheriting it would draw a toggle that is ON while
    // nothing arrives. This tri-state IS the explicit yes.
    expect(accountDefaults(prefs({ pushEvents: true, emailEvents: true })).events)
      .toBe(false);
  });
});

describe("reading the switches as one word", () => {
  it("calls an untouched group 'Kun når det angår mig'", () => {
    expect(deriveSummary(INHERIT_EVERYTHING, DEFAULTS)).toBe("mig");
  });

  it("calls all four off 'Lydløs', whatever the e-mail says", () => {
    const off = { ...INHERIT_EVERYTHING, aboutMeOverride: false, digestOverride: true };
    expect(deriveSummary(off, DEFAULTS)).toBe("lydloes");
  });

  it("calls any group-wide switch on 'Tilpasset'", () => {
    expect(deriveSummary({ ...INHERIT_EVERYTHING, eventsOverride: true }, DEFAULTS)).toBe("tilpasset");
    expect(deriveSummary(INHERIT_EVERYTHING, accountDefaults(prefs({ pushPosts: true })))).toBe("tilpasset");
  });

  it("reads an old muted row as everything off and out of the e-mail", () => {
    const old = { ...INHERIT_EVERYTHING, muted: true, postsOverride: true };
    expect(resolveDraft(old, DEFAULTS)).toEqual({
      posts: false, comments: false, events: false, digest: false, aboutMe: false,
    });
    expect(deriveSummary(old, DEFAULTS)).toBe("lydloes");
  });
});

describe("what a switch writes", () => {
  it("writes an explicit answer for the group-wide switches", () => {
    expect(withSwitch(INHERIT_EVERYTHING, "postsOverride", true).postsOverride).toBe(true);
    expect(withSwitch(INHERIT_EVERYTHING, "digestOverride", false).digestOverride).toBe(false);
  });

  it("writes only 'no' for Når det angår mig, and null for on", () => {
    const off = withSwitch(INHERIT_EVERYTHING, "aboutMeOverride", false);
    expect(off.aboutMeOverride).toBe(false);
    expect(withSwitch(off, "aboutMeOverride", true).aboutMeOverride).toBeNull();
  });

  it("rewrites an old muted row so only the touched switch changes", () => {
    const old = { ...INHERIT_EVERYTHING, muted: true, emailOverride: false };
    expect(withSwitch(old, "eventsOverride", true)).toEqual({
      muted: false,
      postsOverride: false,
      commentsOverride: false,
      eventsOverride: true,
      digestOverride: false,
      aboutMeOverride: false,
      pushOverride: null,
      emailOverride: false,
    });
  });
});

describe("the switch body", () => {
  const override = (
    over: Partial<GroupNotificationOverride> = {},
  ): GroupNotificationOverride =>
    ({
      groupId: 1,
      group: { id: 1, slug: "g", name: "G" },
      muted: false,
      pushOverride: null,
      emailOverride: null,
      postsOverride: null,
      commentsOverride: null,
      eventsOverride: null,
      digestOverride: null,
      aboutMeOverride: null,
      can: { update: true, remove: true },
      ...over,
    }) as GroupNotificationOverride;

  function renderBody(
    draft: GroupOverrideDraft,
    extra: { onReset?: () => void } = {},
  ) {
    const onChange = vi.fn();
    render(
      <GroupNotificationSettings
        draft={draft}
        defaults={DEFAULTS}
        onChange={onChange}
        onReset={extra.onReset}
      />,
    );
    return onChange;
  }

  const checked = (name: string) =>
    screen.getByRole("switch", { name }).getAttribute("aria-checked");

  it("draws the four switches and the e-mail in their resolved positions", () => {
    renderBody(INHERIT_EVERYTHING);
    expect(screen.getByRole("group", { name: "Hvornår vil du have Theta-notifikationer?" })).toBeInTheDocument();
    expect(checked("Ved alle nye opslag")).toBe("false");
    expect(checked("Ved alle nye kommentarer")).toBe("false");
    expect(checked("Ved alle nye begivenheder")).toBe("false");
    expect(checked("Når det angår mig")).toBe("true");
    expect(screen.getByRole("group", { name: "Skal gruppen med i den daglige email?" })).toBeInTheDocument();
    expect(checked("Ja, inkludér nyheder fra gruppen i min daglige email")).toBe("false");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("sends the whole row when a switch is touched", () => {
    const onChange = renderBody({ ...INHERIT_EVERYTHING, emailOverride: false });
    fireEvent.click(screen.getByRole("switch", { name: "Ved alle nye kommentarer" }));
    expect(onChange).toHaveBeenCalledWith({
      ...INHERIT_EVERYTHING,
      commentsOverride: true,
      emailOverride: false,
    });
  });

  it("says in words that a group with all four off is muted", () => {
    renderBody({ ...INHERIT_EVERYTHING, aboutMeOverride: false });
    expect(screen.getByRole("status").textContent).toBe(
      "Gruppen er lydløs. Du får ingen notifikationer herfra.",
    );
    // The daily e-mail is its own question and stays on.
    expect(checked("Ja, inkludér nyheder fra gruppen i min daglige email")).toBe("false");
  });

  it("offers a reset only where the surface passes one", () => {
    renderBody(INHERIT_EVERYTHING);
    expect(screen.queryByRole("button", { name: "Nulstil" })).toBeNull();
  });

  it("reads a stored override into a draft, nulls and all", () => {
    expect(
      draftFrom(
        override({ postsOverride: false, aboutMeOverride: false, emailOverride: true }),
      ),
    ).toEqual({
      ...INHERIT_EVERYTHING,
      postsOverride: false,
      aboutMeOverride: false,
      // Carried through untouched: no control in the shared body draws it, and
      // dropping it would clear it on the next tap (the PUT is a whole-row
      // upsert).
      emailOverride: true,
    });
    expect(draftFrom(undefined)).toEqual(INHERIT_EVERYTHING);
  });
});
