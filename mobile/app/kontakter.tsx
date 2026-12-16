import { ContactsScreen } from "../src/contacts/ContactsScreen";

/**
 * Kontakter (OSO-2341, spec R10): the list as a sheet over the tabs
 * (app/_layout.tsx), as the post composer is. Opened by your own profile's
 * row, a contact request's notification and `/kontakter` (src/shell/routes.ts).
 */
export default function Kontakter() {
  return <ContactsScreen />;
}
