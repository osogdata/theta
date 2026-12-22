import { ContactsScreen } from "../src/contacts/ContactsScreen";

/**
 * Kontakter (OSO-2341, spec R10): the list as a sheet over the tabs
 * (app/_layout.tsx), as the post composer is. Opened by your own profile's
 * row, `/kontakter` and a notification of several requests rolled into one
 * (src/shell/routes.ts); one request opens the asker's profile.
 */
export default function Kontakter() {
  return <ContactsScreen />;
}
