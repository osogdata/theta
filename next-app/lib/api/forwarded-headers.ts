/**
 * THE VISITOR'S HEADERS A SERVER-SIDE CALL TO THE BACKEND PASSES ON.
 *
 * When this server reads the API on a visitor's behalf (`thetaServerApi()` for
 * pages, `resolveLegacyId()` for middleware), the request leaves from this
 * process, not from the visitor. Two things about the visitor must travel with
 * it, and they are the only two:
 *
 *   cookie           whose session it is. Without it the read is anonymous and
 *                    the row-level rules answer for a stranger (spec §5.4).
 *   x-forwarded-for  where they are. The backend's rate limits and
 *                    `request.ip` read this chain, trusting the hops its
 *                    `TRUST_PROXY` names. Without it every page read arrives
 *                    from this server's own address, and all visitors share one
 *                    rate-limit bucket per server.
 *
 * The chain is passed on UNCHANGED. The browser's own `/api/v1` calls reach
 * the backend with the chain the edge wrote and no hop of ours in it, whether
 * the edge routes them straight to the backend or through the rewrite in
 * `next.config.ts`, which forwards the header as it came. This server is one of
 * the backend's trusted hops, so it walks past us to the same entry the edge
 * wrote, and the page read and the browser call end with the same
 * `request.ip`. Appending our own address here would be the one wrong move: it
 * would add a trusted entry the browser path does not have.
 */
const FORWARDED = ["cookie", "x-forwarded-for"] as const;

export type ForwardedHeaders = Partial<Record<(typeof FORWARDED)[number], string>>;

/** Take the headers above from the visitor's incoming request. */
export function pickForwardedHeaders(incoming: Headers): ForwardedHeaders {
  const picked: ForwardedHeaders = {};
  for (const name of FORWARDED) {
    const value = incoming.get(name);
    if (value) picked[name] = value;
  }
  return picked;
}

/** Set them on an outgoing request to the backend. */
export function applyForwardedHeaders(request: Request, forwarded: ForwardedHeaders): void {
  for (const [name, value] of Object.entries(forwarded)) {
    if (value) request.headers.set(name, value);
  }
}
