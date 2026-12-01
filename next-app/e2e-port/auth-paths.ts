import { join } from "node:path";

/**
 * Split out from `helpers.ts` so `global-setup.ts` can import the credentials
 * and the state paths without pulling in `@playwright/test`'s `expect`, which
 * is not available in the global-setup context.
 */
export const AUTH_DIR = join(__dirname, ".auth");
export const AUTH_STATE = join(AUTH_DIR, "state.json");
export const AUTH_ME = join(AUTH_DIR, "me.json");

export const TEST_EMAIL = process.env.PORT_E2E_EMAIL ?? "porttest@theta.dk";
// No default: the stage password must never be in the tree. Set PORT_E2E_PASSWORD.
export const TEST_PASSWORD = process.env.PORT_E2E_PASSWORD ?? "";
export const CLIENT_ID = "theta-web/0.8.0";
