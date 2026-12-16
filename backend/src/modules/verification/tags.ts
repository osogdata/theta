/** What stands in the way of MitID for somebody who asked for the meeting (drizzle/0220). */
export const VERIFICATION_REQUEST_TAGS = ["unwilling", "technical", "foreign", "faroese", "other"] as const;
export type VerificationRequestTag = (typeof VERIFICATION_REQUEST_TAGS)[number];
