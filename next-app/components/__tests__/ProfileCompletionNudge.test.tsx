import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { UserProfile } from "@theta/api-client";
import {
  ProfileCompletionNudge,
  profileGaps,
  shouldNudge,
} from "../ProfileCompletionNudge";

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [k: string]: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const currentUser = vi.fn<() => { id: number } | null>(() => ({ id: 7 }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: currentUser() }),
}));

const user = vi.fn<(id: number) => Promise<UserProfile>>();
vi.mock("@/lib/api/theta", () => ({
  thetaApi: { user: (id: number) => user(id) },
}));

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 7,
    name: "Ida",
    firstName: "Ida",
    lastName: null,
    avatar: {
      small: "/api/v1/media/letter-avatars/I/48.png",
      medium: "/api/v1/media/letter-avatars/I/96.png",
      large: "/api/v1/media/letter-avatars/I/256.png",
    },
    coverUrl: null,
    bioText: null,
    baseLocation: null,
    createdAt: "2024-03-01T00:00:00.000Z",
    mitIdVerifiedAt: null,
    postCount: 0,
    commentCount: 0,
    groups: [],
    hasMoreGroups: false,
    groupCount: 0,
    membershipInGroup: null,
    affiliation: null,
    can: { edit: true, message: false, block: false, unblock: false },
    ...overrides,
  } as UserProfile;
}

const PHOTO = {
  small: "/api/v1/media/91/thumb",
  medium: "/api/v1/media/91/medium",
  large: "/api/v1/media/91/large",
};

async function renderNudge(profile: UserProfile = makeProfile()) {
  user.mockResolvedValue(profile);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <ProfileCompletionNudge />
    </QueryClientProvider>,
  );
  // The card only appears once the profile query resolves.
  await screen.findByText("Gør din profil færdig").catch(() => null);
  return view;
}

beforeEach(() => {
  localStorage.clear();
  currentUser.mockReturnValue({ id: 7 });
  user.mockReset();
});

describe("profileGaps", () => {
  it("wants both stored halves of the name (OSO-430)", () => {
    expect(
      profileGaps({ id: 7, firstName: "Ida", lastName: null, avatarUrl: PHOTO.large, bioText: "x" }),
    ).toEqual(["name"]);
    expect(
      profileGaps({ id: 7, firstName: null, lastName: "Bruun", avatarUrl: PHOTO.large, bioText: "x" }),
    ).toEqual(["name"]);
    // A double first name is simply the content of one half — never a gap.
    expect(
      profileGaps({
        id: 7,
        firstName: "Anne Kathrine",
        lastName: "Bruun",
        avatarUrl: PHOTO.large,
        bioText: "x",
      }),
    ).toEqual([]);
  });

  it("does not read the rendered label at all — a blank half is the gap", () => {
    expect(
      profileGaps({
        id: 7,
        firstName: "   ",
        lastName: "",
        avatarUrl: PHOTO.large,
        bioText: "x",
      }),
    ).toEqual(["name"]);
  });

  it("treats a letter avatar — in either spelling — as no picture", () => {
    expect(
      profileGaps({
        id: 7,
        firstName: "Ida",
        lastName: "Bruun",
        avatarUrl: "/api/v1/media/letter-avatars/I/256.png",
        bioText: "x",
      }),
    ).toEqual(["avatar"]);
    expect(
      profileGaps({
        id: 7,
        firstName: "Ida",
        lastName: "Bruun",
        avatarUrl: "/images/letter_avatar/i/256.png",
        bioText: "x",
      }),
    ).toEqual(["avatar"]);
    expect(
      profileGaps({
        id: 7,
        firstName: "Ida",
        lastName: "Bruun",
        avatarUrl: PHOTO.large,
        bioText: "x",
      }),
    ).toEqual([]);
  });

  it("counts a blank bio as a gap", () => {
    expect(
      profileGaps({
        id: 7,
        firstName: "Ida",
        lastName: "Bruun",
        avatarUrl: PHOTO.large,
        bioText: "   ",
      }),
    ).toEqual(["bio"]);
  });
});

describe("shouldNudge", () => {
  it("does not interrupt for a missing bio alone", () => {
    expect(shouldNudge(["bio"])).toBe(false);
  });

  it("asks when the name or the picture is missing", () => {
    expect(shouldNudge(["name", "bio"])).toBe(true);
    expect(shouldNudge(["avatar"])).toBe(true);
  });
});

describe("ProfileCompletionNudge", () => {
  it("shows the profile card, its ask and the MitID box, and links into the profile editor", async () => {
    await renderNudge();

    expect(screen.getByText("Gør din profil færdig")).toBeInTheDocument();
    // The welcome post's profile card: no picture and no bio, so both are asked for.
    expect(screen.getByText("Tilføj et billede og fortæl lidt om dig selv")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Rediger profil" })).toHaveAttribute("href", "/profil/7?rediger=1");
    // Not verified: the MitID box, in the banner's place.
    // It opens the choice itself, the verification sheet.
    expect(screen.getByRole("button", { name: /Bekræft, at du er dig, med MitID/ })).toBeInTheDocument();
  });

  it("stays for MitID once the name and the picture are there", async () => {
    await renderNudge(
      makeProfile({ name: "Ida Bruun", firstName: "Ida", lastName: "Bruun", avatar: PHOTO, bioText: null }),
    );
    expect(screen.getByText("Gør din profil færdig")).toBeInTheDocument();
    expect(screen.getByText("Fortæl lidt om dig selv")).toBeInTheDocument();
  });

  it("disappears on its own once the name, the picture and MitID are there", async () => {
    await renderNudge(
      makeProfile({
        name: "Ida Bruun",
        firstName: "Ida",
        lastName: "Bruun",
        avatar: PHOTO,
        bioText: null,
        mitIdVerifiedAt: "2026-11-01T00:00:00.000Z",
      }),
    );
    expect(screen.queryByText("Gør din profil færdig")).not.toBeInTheDocument();
  });

  it("stays dismissed across mounts", async () => {
    const { unmount } = await renderNudge();
    fireEvent.click(screen.getByRole("button", { name: "Skjul påmindelsen om profilen" }));
    expect(screen.queryByText("Gør din profil færdig")).not.toBeInTheDocument();

    unmount();
    await renderNudge();
    expect(screen.queryByText("Gør din profil færdig")).not.toBeInTheDocument();
  });

  /**
   * A browser with site data blocked raises `SecurityError` from the
   * `localStorage` ACCESSOR — on the read as well as the write. The read runs
   * in an effect, i.e. during commit, so an uncaught throw does not merely
   * lose the dismissal: it reaches the route's error boundary and blanks the
   * whole feed.
   */
  it("still renders when localStorage is unavailable", async () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    try {
      await renderNudge();
      expect(screen.getByText("Gør din profil færdig")).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("still dismisses when localStorage refuses the write", async () => {
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    try {
      await renderNudge();
      fireEvent.click(screen.getByRole("button", { name: "Skjul påmindelsen om profilen" }));
      expect(screen.queryByText("Gør din profil færdig")).not.toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("shows nothing to a signed-out visitor", async () => {
    currentUser.mockReturnValue(null);
    await renderNudge();
    expect(screen.queryByText("Gør din profil færdig")).not.toBeInTheDocument();
    expect(user).not.toHaveBeenCalled();
  });
});
