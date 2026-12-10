import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThetaError } from "@theta/api-client";

/**
 * Where a name change's mail lands (backend drizzle/0197). Nothing happens on
 * load (a mail scanner opens every link); the press undoes, and the page says
 * the name is back and every device signed out.
 */

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("@/lib/hooks/useTitle", () => ({ useTitle: () => {} }));
const undoNameChange = vi.fn();
vi.mock("@/lib/api/session", () => ({
  undoNameChange: (...a: unknown[]) => undoNameChange(...a),
}));

import NameUndoPage from "../page";
import { NameUndo } from "../NameUndo";

const TOKEN = "k1.abc";
const render = (ui: React.ReactElement) =>
  rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
const BUTTON = "Fortryd ændringen";

beforeEach(() => {
  undoNameChange.mockReset();
});

describe("/navn/fortryd/[token]", () => {
  it("hands the token to the page", async () => {
    const el = await NameUndoPage({ params: Promise.resolve({ token: TOKEN }) });
    expect(el.props).toEqual({ token: TOKEN });
  });

  it("undoes NOTHING on load; the press puts the name back and says every device is signed out", async () => {
    undoNameChange.mockResolvedValue({ firstName: "Bo", lastName: "Hansen", verifiedNameOff: false });
    render(<NameUndo token={TOKEN} />);
    expect(screen.getByRole("heading", { name: "Fortryd navneskift" })).toBeDefined();
    expect(undoNameChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: BUTTON }));
    expect(await screen.findByRole("heading", { name: "Dit navn er sat tilbage" })).toBeDefined();
    expect(undoNameChange).toHaveBeenCalledWith(TOKEN, expect.anything());
    expect(screen.getByText("Dit navn er nu Bo Hansen.")).toBeDefined();
    expect(screen.getByText("Du er logget ud på alle enheder for en sikkerheds skyld.")).toBeDefined();
    expect(screen.queryByText(/MitID/)).toBeNull();
    expect(screen.getByRole("link", { name: "Log ind" }).getAttribute("href")).toBe("/login");
  });

  it("after undoing a turned-off confirmed name, says MitID turns the blue check on again", async () => {
    undoNameChange.mockResolvedValue({ firstName: "Von", lastName: "Testesen", verifiedNameOff: true });
    render(<NameUndo token={TOKEN} />);
    fireEvent.click(screen.getByRole("button", { name: BUTTON }));
    expect(await screen.findByText(/kan slås til igen med MitID under Indstillinger › Verificering/)).toBeDefined();
  });

  it("says a used or expired link is, and offers no button", async () => {
    undoNameChange.mockRejectedValue(new ThetaError({ code: "gone", status: 410, message: "Linket er brugt eller udløbet." }));
    render(<NameUndo token={TOKEN} />);
    fireEvent.click(screen.getByRole("button", { name: BUTTON }));
    expect((await screen.findByRole("alert")).textContent).toBe("Linket er brugt eller udløbet.");
    expect(screen.queryByRole("button", { name: BUTTON })).toBeNull();
  });
});
