import { config } from "../../config.ts";
import { guardedDispatcher, readCapped } from "../link-previews/fetch.ts";

/**
 * REQUESTS TO A CONNECTED APP OR A VERIFICATION PROVIDER: its webhook, its
 * OIDC discovery document, its keys, its token endpoint.
 *
 * Those addresses are typed into the registry by an admin, and a discovery
 * document names further ones, so they get the rules every other outbound
 * request to an address Theta did not choose gets (`link-previews/fetch.ts`):
 * the socket only opens to a public address, and only so much of the answer
 * is read.
 *
 * OUTSIDE PRODUCTION THE ADDRESS GUARD IS OFF, so an app or a provider running
 * on the same machine (a dev box, a test's server on 127.0.0.1) can be reached.
 */
export function outboundInit(): { dispatcher?: NonNullable<RequestInit["dispatcher"]> } {
  return config().isProduction ? { dispatcher: guardedDispatcher } : {};
}

/** Far past any real webhook answer, discovery document or key set. */
export const MAX_ANSWER_BYTES = 256 * 1024;

/** The answer as text, at most `MAX_ANSWER_BYTES` of it: a longer one is cut, so it no longer parses. */
export function readAnswer(res: Response): Promise<string> {
  return readCapped(res, MAX_ANSWER_BYTES);
}

/** The answer as JSON. Throws when it is not JSON, or was too long to be read whole. */
export async function readJsonAnswer(res: Response): Promise<unknown> {
  return JSON.parse(await readAnswer(res)) as unknown;
}
