/**
 * KONTAKTER IS FOR PEOPLE WHO CAN BE ONE (spec R6; the backend's
 * routes/v1/contacts.ts). An organisation's account, and somebody verified
 * only by an organisation's vouch (verified, with no method of their own),
 * neither send nor receive a request: their own profile shows no Kontakter,
 * and sharing it promises nobody "Tilføj som kontakt". Read from `Me`, by the
 * web and the app alike. Before `Me` has loaded, yes: the few it is no for
 * see the section go, rather than everybody seeing it arrive.
 */
export function takesPartInContacts(
  me:
    | {
        organisation?: unknown;
        verification?: { isVerified: boolean; method: string | null };
        vouchedBy?: readonly unknown[];
      }
    | null
    | undefined,
): boolean {
  if (!me) return true;
  if (me.organisation) return false;
  const vouchedOnly = me.verification?.isVerified === true && me.verification.method == null && (me.vouchedBy?.length ?? 0) > 0;
  return !vouchedOnly;
}
