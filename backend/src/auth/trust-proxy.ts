/**
 * Which hops may speak for the client — the trust boundary behind `request.ip`.
 *
 * `request.ip` is not an observation. It is the result of BELIEVING an
 * `X-Forwarded-For` header, and every entry in that header was written by
 * whoever was closer to the client than the hop that wrote the next one. So the
 * only question that matters is how many of those entries our own
 * infrastructure put there; everything to the left of that is a string an
 * anonymous caller typed.
 *
 * `trustProxy: true` answers "all of them", which makes `request.ip` the
 * LEFTMOST entry — the one the client controls completely. That is not a
 * cosmetic mistake:
 *
 *   - D19's per-ORIGIN auth bucket keys on `request.ip`. It exists for the one
 *     pattern a per-account counter cannot see — one client, a few guesses
 *     each against a hundred thousand accounts — and a client-controlled key
 *     means a fresh bucket per request. MEASURED before this file existed: 70
 *     sign-ins from one client with 70 different `X-Forwarded-For` values
 *     produced ZERO 429s; the same loop with a fixed header produced ten.
 *   - `sessions.ip_address` — the column a member reads on the "my logins"
 *     screen to decide whether to revoke a device — becomes whatever the
 *     device's own request claimed.
 *
 * What the deployment actually sends, verified rather than assumed. The chain
 * is client → Caddy (:443) → Next.js (:3100) → this service (:4200), and both
 * intermediaries run on the same host:
 *
 *   Caddy    `reverse_proxy` PRESERVES an incoming `X-Forwarded-For` and
 *            APPENDS the address it observed. A spoofed value therefore
 *            survives, to the LEFT of the real one.
 *   Next.js  the `/api/v1/:path*` rewrite proxies through `http-proxy` with
 *            no `xfwd`, and `base-server.ts` only fills the header in when it
 *            is ABSENT (`req.headers['x-forwarded-for'] ??= …`). So Next
 *            forwards the chain unchanged and adds no hop of its own.
 *
 * That is the reason this is an ALLOWLIST OF ADDRESSES and not a hop count: a
 * count has to know whether Next appends (it does not, today, in this version)
 * and silently reports the wrong address the day that changes. An allowlist
 * asks the question that is actually stable — "is the hop that handed me this
 * entry one of ours?" — and is right for both shapes: with the loopback
 * default, proxy-addr walks in from the socket (127.0.0.1, ours), skips any
 * further loopback entries, and stops at the first address no trusted hop
 * wrote. That is the address CADDY OBSERVED, which is the real client, and it
 * is exactly what the honest case was already getting.
 *
 * The default is therefore `loopback`, which is correct for this deployment
 * and safe for a bare one (nothing to trust but ourselves). `TRUST_PROXY`
 * takes an explicit list — `10.0.0.0/8, 172.18.0.1` — for the day the edge
 * moves to another host or a CDN is put in front. There is deliberately NO way
 * to spell a hop count: Fastify 5.12 stopped honouring a numeric `trustProxy`
 * (it cannot validate the immediate peer, so it now fails closed and trusts
 * NOTHING), and a `hops:<n>` setting would silently turn every `request.ip`
 * into the proxy's address. It is refused at boot below. Nor is there a way to
 * spell "trust everything": that value has no correct deployment, and the
 * error below says so rather than letting it be set by accident — including
 * for `TRUST_PROXY=1`, which every other switch in this service reads as
 * "true".
 */

/** What Fastify accepts, narrowed to the forms this service supports. */
export type TrustProxyOption = false | string[];

const NOTHING = new Set(["", "none", "off", "false", "no", "0"]);
/**
 * `1` IS ON THIS LIST ON PURPOSE. Every other boolean in src/config.ts is
 * `booleanish`, where "1" means true — so `TRUST_PROXY=1` is overwhelmingly
 * likely to mean "yes, trust the proxy" and not "trust exactly one hop".
 */
const EVERYTHING = new Set(["true", "yes", "on", "all", "*", "any", "1"]);

export function parseTrustProxy(raw: string): TrustProxyOption {
  const value = raw.trim().toLowerCase();

  if (NOTHING.has(value)) return false;

  if (EVERYTHING.has(value)) {
    throw new Error(
      `TRUST_PROXY=${JSON.stringify(raw)} would trust every X-Forwarded-For entry, ` +
        "which makes request.ip client-controlled and defeats the per-origin auth " +
        "rate limits (D19). Name the hops instead: 'loopback' (this deployment: " +
        "Caddy and Next.js both run on this host), a comma-separated list of " +
        "addresses or CIDRs.",
    );
  }

  if (/^hops:\d+$/.test(value)) {
    throw new Error(
      `TRUST_PROXY=${JSON.stringify(raw)}: a hop count is no longer supported. ` +
        "Fastify ignores a numeric trustProxy (it cannot validate the immediate " +
        "peer), so request.ip would always be the proxy's address. Name the " +
        "proxy's addresses or CIDRs instead, e.g. '10.0.0.0/8'.",
    );
  }

  const hops = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (hops.length === 0) return false;
  return hops;
}

/**
 * Observed, or merely claimed — the question `request.ip` cannot answer alone.
 *
 * `request.ip` above is the address the trust boundary yields. It comes from
 * one of two places, and the difference is the whole of what the code can
 * know:
 *
 *   OBSERVED  the peer of the socket this process accepted. Nobody can write
 *             it; it is what our own kernel saw.
 *   CLAIMED   an `X-Forwarded-For` entry, believed because the hop that handed
 *             it over is on the allowlist. It is a string SOME client wrote,
 *             and whether that client was ours depends on a property of the
 *             DEPLOYMENT, not of this process (see the residual note in
 *             src/auth/rate-limit.ts).
 *
 * In this deployment every real request is CLAIMED — Caddy appends the address
 * it observed and Next passes the chain through — so this is not a rare case
 * to be refused, it is the normal one to be handled honestly. What consumes it
 * is `src/auth/rate-limit.ts`, which gives all claimed addresses a SHARED
 * ceiling in addition to their own, so that rotating the header buys buckets
 * but not budget. That ceiling lives in a store with no capacity policy and
 * therefore no eviction, which is the part that makes it a ceiling: a counter
 * the rotation can flush is worth exactly as much as no counter at all.
 */
export type AddressProvenance = "observed" | "claimed";

/** IPv4-mapped IPv6 (`::ffff:127.0.0.1`) and case are not a difference. */
function normaliseAddress(value: string | null | undefined): string | null {
  if (!value) return null;
  const lower = value.trim().toLowerCase();
  return lower.startsWith("::ffff:") ? lower.slice(7) : lower;
}

/**
 * Did `request.ip` come off the socket, or out of a header?
 *
 * Compares the resolved address with the socket's peer. proxy-addr has already
 * applied the allowlist by the time this runs, so a difference means exactly
 * one thing: a hop WE trust handed us an entry it did not itself observe.
 *
 * Fails towards `claimed` when there is no socket to compare against — an
 * unknown provenance is not an observation.
 */
export function addressProvenance(request: {
  ip: string;
  socket?: { remoteAddress?: string | null | undefined } | null | undefined;
}): AddressProvenance {
  const peer = normaliseAddress(request.socket?.remoteAddress);
  if (peer == null) return "claimed";
  return normaliseAddress(request.ip) === peer ? "observed" : "claimed";
}
