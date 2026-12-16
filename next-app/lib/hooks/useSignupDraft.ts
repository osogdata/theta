import { useDraft } from "./useDraft";

interface Fields {
  firstName: string;
  lastName: string;
  email: string;
}

/**
 * THE NAME AND ADDRESS TYPED INTO A FORM THAT MAKES AN ACCOUNT, KEPT (OSO-1923).
 * The line under every such form links the terms and the privacy policy, in
 * the same tab, and the page's back chip returns to the form: what was typed
 * has to be there when they do. One set for every such form (Opret konto, a
 * personal invitation, an event's sign-up, Opret fællesskab), as it is the
 * same person's name.
 *
 * In sessionStorage, not localStorage: these are often typed on a library's
 * or a relative's computer, and the next person to open the form must not
 * find them. Never the password. `forget` once the form has done its work.
 *
 * `account` (an account's own name and address) turns the saving off; `guess`
 * is what the fields hold when nothing was typed yet.
 */
export function useSignupDraft({ account, guess }: { account?: Fields; guess?: Partial<Fields> } = {}) {
  const start = account ?? guess;
  const scope = (field: keyof Fields) => (account ? null : `signup:${field}`);
  const firstName = useDraft(scope("firstName"), { session: true, initial: start?.firstName });
  const lastName = useDraft(scope("lastName"), { session: true, initial: start?.lastName });
  const email = useDraft(scope("email"), { session: true, initial: start?.email });
  const forget = () => {
    firstName.forget();
    lastName.forget();
    email.forget();
  };
  return { firstName, lastName, email, forget };
}
