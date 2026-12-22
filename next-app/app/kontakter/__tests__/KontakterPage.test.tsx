import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";

/**
 * `/kontakter` (R7): the address the contact notifications and old links
 * carry, now your own profile's Kontakter section. Signed in, the server
 * redirects there with the hash; otherwise the client says "Log ind" (back
 * here, so on to the profile) or redirects once its own `/me` knows you.
 */

const me = vi.fn();
vi.mock("@/lib/api/theta-server", () => ({ thetaServerApi: async () => ({ me }) }));

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  unstable_rethrow: () => {},
  useRouter: () => ({ replace, push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/kontakter",
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
const client = vi.hoisted(() => ({ me: null as { id: number } | null, signedIn: undefined as boolean | undefined }));
vi.mock("@/lib/hooks/useCurrentUser", () => ({ useMe: () => ({ data: client.me }) }));
vi.mock("@/lib/hooks/useSignedIn", () => ({ useSignedIn: () => client.signedIn }));

import KontakterPage from "../page";

afterEach(() => {
  cleanup();
  me.mockReset();
  replace.mockReset();
  client.me = null;
  client.signedIn = undefined;
});

describe("/kontakter", () => {
  it("signed in, redirects to your own profile's Kontakter section", async () => {
    me.mockResolvedValue({ unchanged: false, data: { id: 179 } });
    await expect(KontakterPage()).rejects.toThrow("REDIRECT /profil/179#kontakter");
  });

  it("signed out, offers Log ind back to /kontakter, which then goes on to the profile", async () => {
    me.mockResolvedValue({ unchanged: false, data: null });
    client.signedIn = false;
    render((await KontakterPage()) as ReactElement);
    expect(screen.getByRole("link", { name: "Log ind" }).getAttribute("href")).toBe("/login/log-ind?redirect=%2Fkontakter");
    expect(replace).not.toHaveBeenCalled();
  });

  it("a server read that failed: the client redirects with the hash once it knows you", async () => {
    me.mockRejectedValue(new Error("backend blinked"));
    client.me = { id: 179 };
    client.signedIn = true;
    render((await KontakterPage()) as ReactElement);
    expect(replace).toHaveBeenCalledWith("/profil/179#kontakter");
    expect(screen.queryByRole("link", { name: "Log ind" })).toBeNull();
  });
});
