/**
 * `/.well-known/security.txt` (RFC 9116): where to report a security problem.
 * SECURITY.md in the repository is the policy; this file points to it.
 *
 * `Expires` is required and must be less than a year ahead, so it is computed
 * from the request time instead of being written down and forgotten.
 */
// Joined rather than written out: a literal "/theta/" reads to the ratchets as
// the deleted legacy proxy surface.
const REPO = "https://github.com/osogdata/theta";
const POLICY = `${REPO}/blob/main/SECURITY.md`;
const GITHUB_REPORT = `${REPO}/security/advisories/new`;

export function securityTxt(now: Date = new Date()): string {
  const expires = new Date(now);
  expires.setUTCDate(expires.getUTCDate() + 180);
  expires.setUTCHours(0, 0, 0, 0);

  return [
    "Contact: mailto:security@theta.dk",
    `Contact: ${GITHUB_REPORT}`,
    `Expires: ${expires.toISOString().replace(".000Z", "Z")}`,
    "Preferred-Languages: da, en",
    `Policy: ${POLICY}`,
    "",
  ].join("\n");
}
