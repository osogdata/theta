import type { TabKey } from "../../tabs";
import { defineMessages } from "../core";

/** The dock. */
export default defineMessages({
  da: {
    tab: (key: TabKey): string => ({ feed: "Feed", grupper: "Grupper", begivenheder: "Begivenheder", beskeder: "Beskeder", notifikationer: "Notifikationer", profil: "Profil" })[key],
    tabUnread: (label: string, count: number) => `${label}, ${count} ulæste`,
    tabOffline: (label: string) => `${label}, offline`,
  },
  en: {
    tab: (key) => ({ feed: "Feed", grupper: "Groups", begivenheder: "Events", beskeder: "Messages", notifikationer: "Notifications", profil: "Profile" })[key],
    tabUnread: (label, count) => `${label}, ${count} unread`,
    tabOffline: (label) => `${label}, offline`,
  },
  kl: {
    tab: (key) => ({ feed: "Saqqaa", grupper: "Eqimattat", begivenheder: "Pisussat", beskeder: "Oqariartuutit", notifikationer: "Nalunaarutit", profil: "Profili" })[key],
    tabUnread: (label, count) => `${label}, ${count === 1 ? "atuarneqanngitsoq 1" : `atuarneqanngitsut ${count}`}`,
    tabOffline: (label) => `${label}, attaveqanngilaq`,
  },
});
