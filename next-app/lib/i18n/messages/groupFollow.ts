import { defineMessages } from "../core";

/**
 * FØLG (OSO-1524): the "⋯" menu's Følg gruppen, the card's "Du følger", the
 * side menu's Følger section and the feed card's small "Følger".
 */
export default defineMessages({
  da: {
    follow: "Følg gruppen",
    unfollow: "Stop med at følge",
    /** After the privacy level and the member count: "Offentlig · 10 medlemmer · Du følger". */
    youFollow: "Du følger",
    /** The side menu's section, and the mark on a feed card from a followed group. */
    following: "Følger",
    /** A feed card's group tab, read out with its mark. */
    followingGroup: (group: string) => `${group}, følger`,
    followFailed: "Det lykkedes ikke. Prøv igen.",
  },
  en: {
    follow: "Follow group",
    unfollow: "Unfollow",
    youFollow: "You follow",
    following: "Following",
    followingGroup: (group) => `${group}, following`,
    followFailed: "That didn't work. Please try again.",
  },
  kl: {
    follow: "Eqimattaq malinnaaffigiuk",
    unfollow: "Malinnaajunnaarit",
    youFollow: "Malinnaavutit",
    following: "Malinnaaffigisatit",
    followingGroup: (group) => `${group}, malinnaaffigisat`,
    followFailed: "Iluatsinngilaq. Misileeqqigit.",
  },
});
